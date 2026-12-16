'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { AI_PERSONAS, chooseAiAction, resolveAiPersona } = require('../src/games/poker/engine/ai');
const { createDeck } = require('../src/games/poker/engine/deck');
const { ACTION_TYPES, CLIENT_MSG, SERVER_MSG, PHASES, computeBetPreview, computePotOdds } = require('../src/shared/protocol');

const EXPECTED_PERSONAS = ['tag', 'lag', 'nit', 'balanced'];

function seededRng(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

async function startRoom(t, options = {}) {
  const room = new RoomServer({ host: '127.0.0.1', port: 0, ...options });
  t.after(() => room.stop());
  return { room, info: await room.start() };
}

async function connect(info) {
  const socket = new WebSocket(info.localUrl);
  const messages = [];
  let cursor = 0;
  socket.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await once(socket, 'open');
  return {
    messages,
    send(type, fields = {}) {
      socket.send(JSON.stringify({ type, ...fields }));
    },
    async receive(type, matches = () => true) {
      const signal = AbortSignal.timeout(3000);
      for (;;) {
        while (cursor < messages.length) {
          const message = messages[cursor++];
          assert.notEqual(message.type, SERVER_MSG.ERROR, JSON.stringify(message));
          if (message.type === type && matches(message)) return message;
        }
        await once(socket, 'message', { signal });
      }
    }
  };
}

async function join(client, info, fields = {}) {
  client.send(CLIENT_MSG.JOIN, { roomCode: info.roomCode, ...fields });
  return client.receive(SERVER_MSG.WELCOME);
}

test('PING receives an immediate sender-only PONG before joining and after taking a seat', async (t) => {
  assert.equal(CLIENT_MSG.PING, 'ping');
  assert.equal(SERVER_MSG.PONG, 'pong');
  const { info } = await startRoom(t);
  const host = await connect(info);
  const friend = await connect(info);

  const started = Date.now();
  const beforeJoining = started - 1000;
  host.send(CLIENT_MSG.PING, { ts: beforeJoining });
  const beforeSeat = await host.receive(SERVER_MSG.PONG);
  assert.equal(beforeSeat.ts, beforeJoining);
  assert.ok(beforeSeat.serverTs >= started && beforeSeat.serverTs <= Date.now());
  assert.equal((await join(host, info, { hostKey: info.hostKey })).seatIndex, 0);
  assert.equal((await join(friend, info, { seatIndex: 1 })).seatIndex, 1);

  const afterJoining = Date.now() - 500;
  host.send(CLIENT_MSG.PING, { ts: String(afterJoining) });
  const afterSeat = await host.receive(SERVER_MSG.PONG);
  assert.equal(afterSeat.ts, afterJoining);
  assert.ok(afterSeat.serverTs >= beforeSeat.serverTs && afterSeat.serverTs <= Date.now());

  const beforePing = Date.now();
  friend.send(CLIENT_MSG.PING);
  const { ts, serverTs } = await friend.receive(SERVER_MSG.PONG);
  assert.ok(Number.isInteger(ts) && ts >= beforePing && ts <= Date.now(), `invalid server timestamp ${ts}`);
  assert.equal(ts, serverTs);
  assert.deepEqual(friend.messages.filter((message) => message.type === SERVER_MSG.PONG).map((message) => message.ts), [ts]);
  assert.deepEqual(host.messages.filter((message) => message.type === SERVER_MSG.PONG).map((message) => message.ts), [beforeJoining, afterJoining]);
});

test('persona resolution preserves valid IDs and randomizes missing or invalid IDs among four styles', () => {
  assert.deepEqual(Object.keys(AI_PERSONAS), EXPECTED_PERSONAS);
  for (const persona of EXPECTED_PERSONAS) {
    assert.equal(resolveAiPersona(persona, () => assert.fail('valid persona consumed RNG')), persona);
  }
  for (const invalid of [undefined, null, 'calling_station', 'maniac', 'loose_passive', 'constructor']) {
    const rng = seededRng(513);
    assert.deepEqual(Array.from({ length: 4 }, () => resolveAiPersona(invalid, rng)), ['lag', 'balanced', 'tag', 'nit']);
  }
});

test('initial and manually added AIs gain private personas that survive room snapshots', async (t) => {
  const { room, info } = await startRoom(t, { maxSeats: 7, aiCount: 4, aiRng: seededRng(513) });
  const expectedInitial = ['lag', 'balanced', 'tag', 'nit'];
  assert.deepEqual(room.engine.seats.slice(1, 5).map((seat) => seat.aiPersona), expectedInitial);

  const host = await connect(info);
  await join(host, info, { hostKey: info.hostKey });
  host.send(CLIENT_MSG.ADD_AI, { seatIndex: 5 });
  await host.receive(SERVER_MSG.STATE, ({ view }) => view.seats[5]?.isAI);
  host.send(CLIENT_MSG.ADD_AI, { seatIndex: 6, aiPersona: 'nit' });
  const { view } = await host.receive(SERVER_MSG.STATE, (message) => message.view.seats[6]?.isAI);
  const expected = [...expectedInitial, 'lag', 'nit'];
  assert.deepEqual(room.engine.seats.slice(1).map((seat) => seat.aiPersona), expected);
  assert.equal(Object.hasOwn(room.engine.seats[0], 'aiPersona'), false);
  assert.ok(view.seats.every((seat) => !Object.hasOwn(seat, 'aiPersona')));
  assert.ok(room.engine.getSeatView(5).seats.every((seat) => !Object.hasOwn(seat, 'aiPersona')));

  const snapshot = JSON.parse(JSON.stringify(room.exportSnapshot()));
  assert.deepEqual(snapshot.players.filter((player) => player.isAI).map((player) => player.aiPersona), expected);
  const restored = new RoomServer({ snapshot, aiRng: () => 0.99 });
  assert.deepEqual(restored.engine.seats.slice(1).map((seat) => seat.aiPersona), expected);
  assert.deepEqual(restored.exportSnapshot().players.filter((player) => player.isAI).map((player) => player.aiPersona), expected);

  // Snapshots with missing or retired personas get valid IDs on import.
  delete snapshot.engine.seats[1].aiPersona;
  delete snapshot.players.find((player) => player.seatIndex === 1).aiPersona;
  snapshot.engine.seats[3].aiPersona = 'maniac';
  snapshot.players.find((player) => player.seatIndex === 3).aiPersona = 'maniac';
  const restoredLegacy = new RoomServer({ snapshot, aiRng: () => 0.99 });
  const migrated = ['balanced', 'balanced', 'balanced', 'nit', 'lag', 'nit'];
  assert.deepEqual(restoredLegacy.engine.seats.slice(1).map((seat) => seat.aiPersona), migrated);
  assert.deepEqual(restoredLegacy.exportSnapshot().players.filter((player) => player.isAI).map((player) => player.aiPersona), migrated);

  const explicit = new RoomServer({ aiCount: 1, aiPersona: 'nit', aiRng: () => 0.99 });
  assert.equal(explicit.engine.seats[1].aiPersona, 'nit');
});

function decisionView(holeCards, board, { pot = 100, callAmount = 0, canRaise = false } = {}) {
  return {
    viewerSeat: 0,
    buttonSeat: 0,
    phase: [PHASES.PREFLOP, null, null, PHASES.FLOP, PHASES.TURN, PHASES.RIVER][board.length],
    pot,
    currentBet: callAmount,
    board,
    config: { smallBlind: 10, bigBlind: 20, startingStack: 2000, maxSeats: 2 },
    seats: [
      { seatIndex: 0, holeCards, folded: false, hasCards: true },
      { seatIndex: 1, holeCards: null, folded: false, hasCards: true }
    ],
    legalActions: {
      canCheck: callAmount === 0,
      canFold: callAmount > 0,
      canCall: callAmount > 0,
      canBet: callAmount === 0,
      canRaise,
      callAmount,
      minTargetStreetBet: Math.max(20, 2 * callAmount),
      maxTargetStreetBet: 1900,
      myStreetBet: 0,
      myStack: 1900,
      betUnit: 10,
      potOdds: computePotOdds(pot, callAmount)
    }
  };
}

function sampleActions(views, aiPersona, difficulty = 'standard') {
  const rng = seededRng(1792);
  const counts = Object.fromEntries(Object.values(ACTION_TYPES).map((type) => [type, 0]));
  for (const view of views) {
    const { actionType, targetStreetBet } = chooseAiAction(view, { aiPersona, difficulty, rng });
    const { legalActions } = view;
    assert.equal(legalActions[`can${actionType[0].toUpperCase()}${actionType.slice(1)}`], true);
    if (actionType === ACTION_TYPES.BET || actionType === ACTION_TYPES.RAISE) {
      assert.equal(computeBetPreview(legalActions, targetStreetBet).valid, true);
    } else {
      assert.equal(targetStreetBet, undefined);
    }
    counts[actionType] += 1;
  }
  return counts;
}

test('seeded deals distinguish tight-passive, tight-aggressive, loose-aggressive and balanced decisions', () => {
  const rng = seededRng(1049);
  const deals = Array.from({ length: 600 }, () => {
    const deck = createDeck();
    return Array.from({ length: 5 }, () => deck.splice(Math.floor(rng() * deck.length), 1)[0]);
  });
  const preflop = deals.map((deal) => decisionView(deal.slice(0, 2), [], { pot: 30, callAmount: 20, canRaise: true }));
  const flop = deals.map((deal) => decisionView(deal.slice(0, 2), deal.slice(2)));
  const opening = Object.fromEntries(EXPECTED_PERSONAS.map((persona) => [persona, sampleActions(preflop, persona)]));
  const postflop = Object.fromEntries(EXPECTED_PERSONAS.map((persona) => [persona, sampleActions(flop, persona)]));
  const counts = JSON.stringify({ opening, postflop });
  assert.ok(opening.nit.fold - opening.tag.fold >= 30, counts);
  assert.ok(opening.tag.fold - opening.balanced.fold >= 30, counts);
  assert.ok(opening.balanced.fold - opening.lag.fold >= 30, counts);
  assert.ok(opening.lag.raise - Math.max(opening.tag.raise, opening.balanced.raise) >= 15, counts);
  assert.ok(postflop.lag.bet - postflop.tag.bet >= 30, counts);
  assert.ok(postflop.tag.bet - postflop.balanced.bet >= 30, counts);
  assert.ok(postflop.balanced.bet - postflop.nit.bet >= 30, counts);
});

test('a fixed flush draw mixes legal actions and LAG semi-bluffs more often', () => {
  const view = decisionView(['8h', '5h'], ['As', 'Kh', '2h']);
  const views = Array(160).fill(view);
  const counts = sampleActions(views, 'lag');
  const tag = sampleActions(views, 'tag');
  assert.ok(counts.bet > 0 && counts.check > 0, JSON.stringify(counts));
  assert.ok(counts.bet - tag.bet >= 15, JSON.stringify({ lag: counts, tag }));
  assert.deepEqual(sampleActions(views, 'lag'), counts);
});

test('a short all-in raise can target the exact stack limit between betting units', () => {
  const view = decisionView(['Ah', 'As'], [], { pot: 130, callAmount: 40, canRaise: true });
  view.currentBet = 60;
  Object.assign(view.legalActions, { myStreetBet: 20, myStack: 65, minTargetStreetBet: 85, maxTargetStreetBet: 85 });
  const rng = seededRng(251);
  let raises = 0;
  for (let i = 0; i < 80; i += 1) {
    const decision = chooseAiAction(view, { difficulty: 'standard', aiPersona: 'lag', rng });
    if (decision.actionType !== ACTION_TYPES.RAISE) continue;
    raises += 1;
    assert.equal(decision.targetStreetBet, 85);
    const preview = computeBetPreview(view.legalActions, decision.targetStreetBet);
    assert.equal(preview.valid, true);
    assert.equal(preview.isAllIn, true);
    assert.equal(preview.additionalChips, 65);
  }
  assert.ok(raises > 0);
});

test('advanced folds more often when a call has clear negative EV and value-bets more often', () => {
  const lose = decisionView(['7c', '2d'], ['As', 'Kd', '9c'], { pot: 120, callAmount: 60, canRaise: true });
  const win = decisionView(['Jh', '9h'], ['Jc', '7d', '2s', '3d']);
  const beginner = sampleActions(Array(80).fill(lose), 'balanced', 'beginner');
  const advanced = sampleActions(Array(80).fill(lose), 'balanced', 'advanced');
  assert.ok(beginner.call - advanced.call >= 12 && advanced.fold >= 72, JSON.stringify({ beginner, advanced }));

  const beginnerValue = sampleActions(Array(80).fill(win), 'balanced', 'beginner');
  const advancedValue = sampleActions(Array(80).fill(win), 'balanced', 'advanced');
  assert.ok(advancedValue.bet - beginnerValue.bet >= 12, JSON.stringify({ beginnerValue, advancedValue }));
});
