'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { RoomServer } = require('../src/server/roomServer');

const config = { smallBlind: 10, bigBlind: 20, startingStack: 100, allowCoach: false };
const disabledCoach = { available: false, disabledByHost: true };
const headsUpDeck = () => stackedDeck(['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c']);
const threeSeatDeck = () => stackedDeck(['Kc', 'Kd', 'Qc', 'Qd', 'As', 'Ad', '2h', '7c', '9s', 'Jd', '3c']);

function assertBuyIn(seat, { stack, totalBuyIn, rebuyCount, netProfit, needsRebuy }) {
  assert.equal(seat.stack, stack, 'stack');
  assert.equal(seat.totalBuyIn, totalBuyIn, 'total buy-in');
  assert.equal(seat.rebuyCount, rebuyCount, 'rebuy count');
  assert.equal(seat.netProfit, netProfit, 'net profit');
  assert.equal(seat.needsRebuy, needsRebuy, 'needs rebuy');
}

function act(engine, seat, actionType, targetStreetBet) {
  const result = engine.applyAction(seat, {
    handId: engine.handId,
    actionId: `hand-${engine.handId}-seat-${seat}-${actionType}`,
    actionType,
    targetStreetBet
  });
  assert.equal(result.ok, true, JSON.stringify(result));
}

test('a busted human sits out until a valid rebuy between hands', () => {
  const engine = new PokerEngine({ ...config, maxSeats: 3 }, { deckFactory: threeSeatDeck });
  engine.addPlayer(0, { nickname: 'Host', isHost: true });
  engine.addPlayer(1, { nickname: 'Friend' });
  engine.addPlayer(2, { nickname: 'Other friend' });

  assert.equal(engine.startHand().ok, true);
  assert.deepEqual(engine.getSeatView(0).coach, disabledCoach);
  act(engine, 0, 'raise', 100);
  act(engine, 1, 'call');
  assert.equal(engine.rebuyPlayer(1, 60).code, 'CANNOT_REBUY');
  act(engine, 2, 'fold');

  const busted = { stack: 0, totalBuyIn: 100, rebuyCount: 0, netProfit: -100, needsRebuy: true };
  assert.equal(engine.phase, 'hand_over');
  assertBuyIn(engine.getSeatView(1).seats[1], busted);

  assert.equal(engine.startHand().ok, true);
  const view = engine.getSeatView(1);
  assert.deepEqual(view.seats.filter((seat) => seat.inHand).map((seat) => seat.seatIndex), [0, 2]);
  assert.equal(view.seats[1].holeCards, null);
  assert.equal(view.seats[1].totalCommitted, 0);
  assert.equal(view.legalActions, null);
  assert.equal(engine.rebuyPlayer(1, 60).code, 'CANNOT_REBUY');
  act(engine, view.actingSeat, 'fold');

  for (const amount of [19, 60.5, '60', 101]) {
    assert.equal(engine.rebuyPlayer(1, amount).code, 'BAD_AMOUNT');
    assertBuyIn(engine.getSeatView(1).seats[1], busted);
  }
  assert.equal(engine.rebuyPlayer(1, 60).ok, true);
  assertBuyIn(engine.getSeatView(1).seats[1], {
    stack: 60, totalBuyIn: 160, rebuyCount: 1, netProfit: -100, needsRebuy: false
  });
  assert.equal(engine.rebuyPlayer(1, 60).code, 'CANNOT_REBUY');
  assert.equal(engine.startHand().ok, true);
  assert.equal(engine.getSeatView(1).seats[1].holeCards.length, 2);
});

test('a busted AI automatically buys in for the next hand', () => {
  const engine = new PokerEngine({ ...config, maxSeats: 2 }, { deckFactory: headsUpDeck });
  engine.addPlayer(0, { nickname: 'Host', isHost: true });
  engine.addPlayer(1, { nickname: 'AI', isAI: true });

  assert.equal(engine.startHand().ok, true);
  act(engine, 0, 'raise', 100);
  act(engine, 1, 'call');
  assert.equal(engine.phase, 'hand_over');
  assertBuyIn(engine.getSeatView(0).seats[1], {
    stack: 0, totalBuyIn: 100, rebuyCount: 0, netProfit: -100, needsRebuy: false
  });

  assert.equal(engine.startHand().ok, true);
  const ai = engine.getSeatView(1).seats[1];
  assert.equal(ai.holeCards.length, 2);
  assert.equal(ai.stack + ai.totalCommitted, 100);
  assertBuyIn(ai, {
    stack: 90, totalBuyIn: 200, rebuyCount: 1, netProfit: -110, needsRebuy: false
  });
});


test('plain room codes stay distinct from LAN and token invites', () => {
  const { isRoomCodeOnly } = require('../src/shared/protocol');
  const { parseInvite } = require('../src/server/network');
  assert.equal(isRoomCodeOnly('  ab12cd  '), true);
  for (const input of ['ABC', 'ABCDEFGHIJKLM', '192.168.1.5:37890/AB12CD', 'AB12CD#token']) {
    assert.equal(isRoomCodeOnly(input), false, input);
  }
  assert.deepEqual(parseInvite('wss://example.com:443/ab12cd#token'), {
    host: 'example.com', port: 443, roomCode: 'AB12CD', playerToken: 'token'
  });
});

async function waitUntil(read, label) {
  const deadline = Date.now() + 3000;
  do {
    const match = read();
    if (match) return match;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${label}`);
}

test('host can disable coach advice in direct room play', { timeout: 5000 }, async (t) => {
  const room = new RoomServer({ ...config, maxSeats: 2, port: 0, host: '127.0.0.1', deckFactory: headsUpDeck });
  const { localUrl, roomCode, hostKey } = await room.start();
  t.after(() => room.stop());

  async function connect(join) {
    const ws = new WebSocket(localUrl);
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString('utf8'))));
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'join', roomCode, ...join }));
    return { ws, messages };
  }

  const host = await connect({ clientUid: 'host-id', nickname: 'Host', hostKey });
  const guest = await connect({ clientUid: 'friend-id', nickname: 'Friend' });
  for (const client of [host, guest]) {
    const welcome = await waitUntil(() => client.messages.find((msg) => msg.type === 'welcome'), 'welcome');
    assert.equal(welcome.allowCoach, false);
  }

  host.ws.send(JSON.stringify({ type: 'start_hand' }));
  for (const client of [host, guest]) {
    const first = await waitUntil(
      () => client.messages.find((msg) => msg.type === 'state' && msg.view.phase === 'preflop'),
      'preflop state'
    );
    assert.deepEqual(first.view.coach, disabledCoach);
  }
});
