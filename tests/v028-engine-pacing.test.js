'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { RoomServer } = require('../src/server/roomServer');
const { describeSettlement, describeSettlementWinners } = require('../src/games/poker/client/logic');
const { ACTION_TYPES, CLIENT_MSG, ERROR_CODES, PHASES, SERVER_MSG } = require('../src/shared/protocol');

const { BET, CALL, CHECK, FOLD, RAISE } = ACTION_TYPES;
const HEADS_UP_DECK = ['As', 'Td', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c'];

function startEngine(stacks, deck, nicknames = []) {
  const engine = new PokerEngine({ bigBlind: 20, maxSeats: stacks.length, allowCoach: false }, {
    deckFactory: () => stackedDeck(deck)
  });
  stacks.forEach((stack, seat) => engine.addPlayer(seat, { stack, nickname: nicknames[seat] }));
  assert.equal(engine.startHand().ok, true);
  return engine;
}

function act(engine, seat, actionType, targetStreetBet) {
  const result = engine.applyAction(seat, {
    handId: engine.handId,
    actionId: `action-${engine.logSeq}`,
    actionType,
    targetStreetBet
  });
  assert.equal(result.ok, true, result.message);
}

test('v0.28 collected pot refreshes at street close and counts the final paid pot', () => {
  const engine = startEngine([500, 500, 500], [
    'As', 'Td', 'Kc', 'Kd', 'Qh', 'Qs', '2h', '7c', '9s', 'Jd', '3c'
  ]);
  const expectPot = (phase, pot, collectedPot) => {
    const view = engine.getSeatView(null);
    assert.deepEqual([view.phase, view.pot, view.collectedPot], [phase, pot, collectedPot]);
  };
  expectPot(PHASES.PREFLOP, 30, 0);
  act(engine, 0, RAISE, 60);
  expectPot(PHASES.PREFLOP, 90, 0);
  act(engine, 1, FOLD);
  expectPot(PHASES.PREFLOP, 90, 0);
  act(engine, 2, CALL);
  expectPot(PHASES.FLOP, 130, 130);
  act(engine, 2, BET, 40);
  expectPot(PHASES.FLOP, 170, 130);
  act(engine, 0, CALL);
  expectPot(PHASES.TURN, 210, 210);
  act(engine, 2, CHECK);
  act(engine, 0, CHECK);
  act(engine, 2, BET, 20);
  expectPot(PHASES.RIVER, 230, 210);
  act(engine, 0, CALL);
  expectPot(PHASES.HAND_OVER, 250, 250);
});

test('v0.28 showdown keeps the high card and exact payout for each pot', () => {
  const engine = startEngine([200, 350, 350], [
    'As', 'Td', // Seat 1 wins the side pot with ace high.
    'Kc', 'Qd', // Seat 2 has king high.
    '2s', '7d', // Seat 0 wins the main pot with two pair.
    '2h', '7c', '9s', 'Jd', '3c'
  ], ['张三', '李四', '王五']);
  act(engine, 0, RAISE, 200);
  act(engine, 1, RAISE, 350);
  act(engine, 2, CALL);

  const view = engine.getSeatView(null);
  assert.equal(view.phase, PHASES.HAND_OVER);
  assert.deepEqual(view.settlement.pots, [
    {
      amount: 600, eligibleSeats: [0, 1, 2], winners: [0], potIndex: 0,
      potType: 'main', potLabel: '主池', payouts: { 0: 600 }, winningHandName: '两对'
    },
    {
      amount: 300, eligibleSeats: [1, 2], winners: [1], potIndex: 1,
      potType: 'side', potLabel: '边池', payouts: { 1: 300 }, winningHandName: '高牌 A'
    }
  ]);
  const summary = describeSettlement(view);
  assert.match(summary.pots[0], /张三 组成两对，赢得主池 \+600/);
  assert.match(summary.pots[1], /李四 凭高牌 A 赢得边池 \+300/);
  const winners = describeSettlementWinners(view);
  assert.deepEqual(winners.map(({ potEntries }) => potEntries), [
    [{ potLabel: '主池', potType: 'main', amount: 600, handName: '两对', isHighCard: false }],
    [{ potLabel: '边池', potType: 'side', amount: 300, handName: '高牌 A', isHighCard: true }]
  ]);
  assert.deepEqual(view.seats[0].revealedHandStrength, { category: 2, handName: '两对', detail: '两对 7/2' });
  assert.deepEqual(view.seats[1].revealedHandStrength, { category: 0, handName: '高牌', detail: '高牌 A' });

  const legacyView = {
    ...view,
    settlement: {
      ...view.settlement,
      pots: view.settlement.pots.map(({ amount, eligibleSeats, winners }) => ({ amount, eligibleSeats, winners }))
    }
  };
  assert.deepEqual(describeSettlement(legacyView).pots, summary.pots);
});

test('v0.28 fold keeps hand strength private until cards are shown preflop or postflop', () => {
  for (const postflop of [false, true]) {
    const engine = startEngine([500, 500], HEADS_UP_DECK);
    assert.equal(engine.getSeatView(0).seats[0].revealedHandStrength, null);
    if (postflop) {
      act(engine, 0, CALL);
      act(engine, 1, CHECK);
      act(engine, 1, BET, 20);
    }
    act(engine, 0, FOLD);

    const ownView = engine.getSeatView(0);
    const hidden = engine.getSeatView(1).seats[0];
    assert.equal(ownView.collectedPot, ownView.pot);
    assert.equal(hidden.holeCards, null);
    assert.equal(hidden.revealedHandStrength, null);
    assert.equal(ownView.seats[0].revealedHandStrength.detail, '高牌 A');
    assert.equal(ownView.seats[1].revealedHandStrength, null);
    assert.equal(engine.showCards(0, engine.handId).ok, true);
    assert.equal(engine.showCards(1, engine.handId).ok, true);
    const revealed = engine.getSeatView(null).seats;
    assert.deepEqual(revealed[0].holeCards, ['As', 'Td']);
    assert.deepEqual(revealed[0].revealedHandStrength, ownView.seats[0].revealedHandStrength);
    assert.deepEqual(revealed[1].revealedHandStrength, { category: 1, handName: '一对', detail: '一对 K' });
  }
});

test('an already folded player can reveal during the all-in runout', () => {
  const engine = new PokerEngine({ bigBlind: 20, maxSeats: 3, allowCoach: false }, {
    deckFactory: () => stackedDeck(['As', 'Td', 'Kc', 'Kd', 'Qh', 'Qs', '2h', '7c', '9s', 'Jd', '3c']),
    steppedAllInRunout: true
  });
  for (let seat = 0; seat < 3; seat++) engine.addPlayer(seat, { stack: 500 });
  assert.equal(engine.startHand().ok, true);
  act(engine, 0, FOLD);
  assert.equal(engine.showCards(0, engine.handId).ok, false);
  act(engine, 1, RAISE, 500);
  act(engine, 2, CALL);
  const before = engine.getSeatView(null);
  assert.equal(before.allInRunout, true);
  assert.equal(before.seats[0].canShowCards, true);
  assert.equal(before.seats[0].holeCards, null);
  assert.deepEqual(before.seats[1].holeCards, ['As', 'Td']);
  assert.equal(before.seats[1].canShowCards, false);
  assert.equal(engine.showCards(0, engine.handId + 1).code, ERROR_CODES.STALE_HAND);
  assert.deepEqual(engine.showCards(1, engine.handId), { ok: true, alreadyShown: true });
  assert.equal(engine.showCards(0, engine.handId).ok, true);
  const after = engine.getSeatView(null);
  assert.deepEqual(after.seats[0].holeCards, ['Qh', 'Qs']);
  assert.equal(after.seats[0].canShowCards, false);
  assert.deepEqual(after.allInEquities, before.allInEquities);
  while (engine.allInRunout) engine.advanceRunoutStep();
  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.deepEqual(engine.getSeatView(null).seats[0].holeCards, ['Qh', 'Qs']);
  assert.equal(engine.settlement.payouts[0], undefined);
});

function connect(room, joinFields) {
  const socket = new EventEmitter();
  const messages = [];
  socket.readyState = WebSocket.OPEN;
  socket.send = (message) => messages.push(JSON.parse(message));
  room._onConnection(socket);
  const send = (type, fields) => socket.emit('message', JSON.stringify({ type, ...fields }));
  send(CLIENT_MSG.JOIN, { roomCode: room.roomCode, ...joinFields });
  const latest = (type) => messages.findLast((message) => message.type === type);
  return {
    send,
    state: () => latest(SERVER_MSG.STATE).view,
    latest,
    disconnect() {
      socket.readyState = WebSocket.CLOSED;
      socket.emit('close');
    }
  };
}

test('v0.28 room broadcasts cooldown, rejects early start and automatically deals exactly at expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const room = new RoomServer({ maxSeats: 2, allowCoach: false, aiDelayMs: 0, handOverCooldownMs: 1200 });
  t.after(() => room.stop());
  const host = connect(room, { hostKey: room.hostKey });
  const friend = connect(room, { nickname: '好友' });
  const spectator = connect(room, { chooseSeat: true });

  host.send(CLIENT_MSG.START_HAND);
  assert.equal(host.state().nextHandAllowedAt, null);
  host.send(CLIENT_MSG.ACTION, { handId: 1, actionId: 'fold', actionType: FOLD });
  for (const client of [host, friend, spectator]) {
    assert.equal(client.state().phase, PHASES.HAND_OVER);
    assert.equal(client.state().nextHandAllowedAt, 11200);
  }
  t.mock.timers.tick(1199);
  host.send(CLIENT_MSG.SHOW_CARDS, { handId: 1 });
  assert.equal(friend.state().nextHandAllowedAt, 11200);
  host.send(CLIENT_MSG.START_HAND);
  assert.equal(host.latest(SERVER_MSG.ERROR).code, ERROR_CODES.CANNOT_START);
  assert.match(host.latest(SERVER_MSG.ERROR).message, /本局刚结束/);
  assert.equal(host.state().handId, 1);

  t.mock.timers.tick(1);
  assert.equal(spectator.state().nextHandAllowedAt, null);
  assert.equal(host.state().handId, 2);
  assert.equal(host.state().phase, PHASES.PREFLOP);
  assert.equal(friend.state().nextHandAllowedAt, null);
});

test('v0.28 room defaults to 4500 ms at showdown and 3000 ms after a fold', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const room = new RoomServer({ maxSeats: 2, allowCoach: false, deckFactory: () => stackedDeck(HEADS_UP_DECK) });
  t.after(() => room.stop());
  assert.equal(room.aiDelayMs, 1000);
  const host = connect(room, { hostKey: room.hostKey });
  const friend = connect(room, { nickname: '好友' });
  host.send(CLIENT_MSG.START_HAND);
  host.send(CLIENT_MSG.ACTION, { handId: 1, actionId: 'fold', actionType: FOLD });
  assert.equal(host.state().nextHandAllowedAt, 13000);
  t.mock.timers.tick(3000);
  friend.send(CLIENT_MSG.ACTION, { handId: 2, actionId: 'call', actionType: CALL });
  host.send(CLIENT_MSG.ACTION, { handId: 2, actionId: 'bb-check', actionType: CHECK });
  for (let street = 0; street < 3; street += 1) {
    host.send(CLIENT_MSG.ACTION, { handId: 2, actionId: `host-check-${street}`, actionType: CHECK });
    friend.send(CLIENT_MSG.ACTION, { handId: 2, actionId: `friend-check-${street}`, actionType: CHECK });
  }
  assert.equal(host.state().settlement?.reason, 'showdown');
  assert.equal(host.state().nextHandAllowedAt, 17500);
  await room.stop();
  assert.equal(room.handOverTimer, null);
  assert.equal(room.nextHandAllowedAt, 0);
  t.mock.timers.tick(4500);
  assert.equal(host.state().nextHandAllowedAt, 17500);
});


test('room settlement settings are host-controlled and apply only to later hands', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const room = new RoomServer({ maxSeats: 2, allowCoach: false, aiDelayMs: 0 });
  t.after(() => room.stop());
  const host = connect(room, { hostKey: room.hostKey });
  const guest = connect(room, { nickname: '好友' });
  const message = CLIENT_MSG.SET_SETTLEMENT_TIMES;
  const times = { foldMs: 1500, showdownMs: 11000 };
  assert.deepEqual(host.state().settlementTimes, { foldMs: 3000, showdownMs: 4500 });
  guest.send(message, times);
  assert.equal(guest.latest(SERVER_MSG.ERROR).code, ERROR_CODES.NOT_HOST);
  host.send(message, { foldMs: '1500', showdownMs: 11000 });
  assert.equal(host.latest(SERVER_MSG.ERROR).code, ERROR_CODES.BAD_MESSAGE);
  host.send(message, { foldMs: 500, showdownMs: 30500 });
  assert.equal(host.latest(SERVER_MSG.ERROR).code, ERROR_CODES.BAD_MESSAGE);
  host.send(message, { foldMs: 1400, showdownMs: 11000 });
  assert.equal(host.latest(SERVER_MSG.ERROR).code, ERROR_CODES.BAD_MESSAGE);
  assert.deepEqual(host.state().settlementTimes, { foldMs: 3000, showdownMs: 4500 });

  host.send(CLIENT_MSG.START_HAND);
  host.send(CLIENT_MSG.ACTION, { handId: 1, actionId: 'fold1', actionType: FOLD });
  assert.equal(host.state().nextHandRemainingMs, 3000);
  host.send(message, times);
  assert.deepEqual(guest.state().settlementTimes, times);
  assert.equal(guest.state().nextHandRemainingMs, 3000);
  t.mock.timers.tick(3000);
  assert.equal(guest.state().handId, 2);
  guest.send(CLIENT_MSG.ACTION, { handId: 2, actionId: 'fold2', actionType: FOLD });
  assert.equal(guest.state().nextHandRemainingMs, 1500);
  assert.deepEqual(room.exportSnapshot().settlementTimes, times);
});

test('pausing a settlement preserves its countdown across restoration and resumes once', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const room = new RoomServer({ maxSeats: 2, allowCoach: false, aiDelayMs: 0 });
  t.after(() => room.stop());
  const host = connect(room, { hostKey: room.hostKey });
  const guest = connect(room, { nickname: '好友' });
  host.send(CLIENT_MSG.SET_SETTLEMENT_TIMES, { foldMs: 3500, showdownMs: 4500 });
  host.send(CLIENT_MSG.START_HAND);
  host.send(CLIENT_MSG.ACTION, { handId: 1, actionId: 'fold', actionType: FOLD });
  t.mock.timers.tick(1000);
  host.send(CLIENT_MSG.SET_PAUSED, { paused: true });
  assert.equal(guest.state().nextHandRemainingMs, 2500);
  assert.equal(guest.state().nextHandAllowedAt, null);
  t.mock.timers.tick(10000);
  const snapshot = room.exportSnapshot();
  assert.equal(snapshot.pausedHandOverMs, 2500);
  assert.equal(room.engine.handId, 1);

  const restored = new RoomServer({ snapshot });
  t.after(() => restored.stop());
  const nextHost = connect(restored, { hostKey: restored.hostKey });
  const friend = connect(restored, { playerToken: snapshot.players.find(p => !p.isHost).playerToken });
  assert.equal(friend.state().nextHandRemainingMs, 2500);
  nextHost.send(CLIENT_MSG.SET_PAUSED, { paused: false });
  assert.equal(friend.state().nextHandAllowedAt, 23500);
  assert.deepEqual(friend.state().settlementTimes, { foldMs: 3500, showdownMs: 4500 });
  t.mock.timers.tick(2499);
  assert.equal(friend.state().handId, 1);
  t.mock.timers.tick(1);
  assert.equal(friend.state().handId, 2);
  t.mock.timers.tick(5000);
  assert.equal(friend.state().handId, 2);
});


test('auto deal waits for the second player to reconnect after settlement expires', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const room = new RoomServer({ maxSeats: 2, allowCoach: false });
  t.after(() => room.stop());
  const host = connect(room, { hostKey: room.hostKey });
  const guest = connect(room, { nickname: '好友' });
  const { playerToken } = guest.latest(SERVER_MSG.WELCOME);
  host.send(CLIENT_MSG.START_HAND);
  host.send(CLIENT_MSG.ACTION, { handId: 1, actionId: 'fold1', actionType: FOLD });
  guest.disconnect();
  t.mock.timers.tick(3000);
  assert.equal(host.state().nextHandRemainingMs, 0);
  assert.equal(room.handOverTimer, null);
  assert.equal(host.state().handId, 1);
  const rejoined = connect(room, { playerToken });
  t.mock.timers.tick(1);
  assert.equal(host.state().handId, 2);
  assert.equal(rejoined.state().handId, 2);
  assert.equal(rejoined.state().seats[0].holeCards, null);
});
