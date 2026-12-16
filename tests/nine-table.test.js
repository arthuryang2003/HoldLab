'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { RoomServer } = require('../src/server/roomServer');
const { ACTION_TYPES, PHASES, MAX_SEATS } = require('../src/shared/protocol');

function finishHand(engine, foldSeat = null) {
  for (let actions = 0; actions < 40 && engine.phase !== PHASES.HAND_OVER; actions += 1) {
    const seatIndex = engine.actingSeat;
    const legal = engine.computeLegalActions(seatIndex);
    const actionType = seatIndex === foldSeat ? ACTION_TYPES.FOLD
      : legal.canCheck ? ACTION_TYPES.CHECK : ACTION_TYPES.CALL;
    const result = engine.applyAction(seatIndex, { handId: engine.handId, actionType });
    assert.equal(result.ok, true, result.message);
  }
  assert.equal(engine.phase, PHASES.HAND_OVER);
}

test('nine players deal, take turns and settle using private cards from the best five', () => {
  const board = ['As', 'Kd', '9c', '7h', '2s'];
  // The first hand deals to seats 1 through 8, then the dealer at seat 0.
  const hands = [
    ['6c', '5d'], ['Ts', '8h'], ['Tc', '4s'], ['Js', '8s'], ['6d', '3h'],
    ['5s', 'Td'], ['4c', '3d'], ['Qc', 'Jh'], ['6h', '5h']
  ];
  const engine = new PokerEngine({ maxSeats: 9, bigBlind: 20, startingStack: 200, allowCoach: false }, {
    deckFactory: () => stackedDeck([...hands.flat(), ...board])
  });
  for (let seat = 0; seat < 9; seat += 1) engine.addPlayer(seat, { nickname: `玩家${seat}` });
  assert.equal(engine.startHand().ok, true);
  for (let seat = 0; seat < 9; seat += 1) {
    const view = engine.getSeatView(seat);
    assert.deepEqual(view.seats[seat].holeCards, hands[(seat + 8) % 9]);
    assert.equal(view.seats.filter((player) => player.holeCards !== null).length, 1);
    assert.equal(view.pot, 30);
  }

  finishHand(engine, 7);
  const view = engine.getSeatView(0);
  assert.deepEqual(view.board, board);
  assert.deepEqual(view.settlement.payouts, { 8: 160 });
  assert.equal(view.settlement.pots[0].winningHandName, '高牌 · 底牌 Q/J');
  assert.deepEqual(view.seats[8].revealedHandStrength, {
    category: 0, handName: '高牌', detail: '高牌 · 底牌 Q/J'
  });
  assert.deepEqual(view.settlement.showdown.find((player) => player.seatIndex === 8).bestFive,
    ['As', 'Kd', 'Qc', 'Jh', '9c']);
  assert.equal(view.settlement.showdown.length, 8);
  assert.equal(view.seats[7].holeCards, null);
  assert.equal(view.seats[7].revealedHandStrength, null);
  assert.equal(view.seats.reduce((total, player) => total + player.stack, 0), 1800);
  const reveal = view.actionLog.find((entry) => entry.text.startsWith('玩家8 亮牌 '));
  assert.equal(reveal.text, '玩家8 亮牌 Q♣ J♥');
});

test('high-card board plays are identified and tied best hands still split the pot', () => {
  const board = ['As', 'Kd', 'Qc', '9h', '7s'];
  const engine = new PokerEngine({ bigBlind: 20, allowCoach: false }, {
    deckFactory: () => stackedDeck(['6h', '4c', '5h', '2c', ...board])
  });
  engine.addPlayer(0);
  engine.addPlayer(1);
  assert.equal(engine.startHand().ok, true);
  finishHand(engine);
  const view = engine.getSeatView(0);
  assert.deepEqual(view.settlement.payouts, { 0: 20, 1: 20 });
  assert.equal(view.settlement.pots[0].winningHandName, '高牌 · 公共牌');
  assert.equal(view.seats[0].revealedHandStrength.detail, '高牌 · 公共牌');
  assert.deepEqual(view.settlement.showdown.map((player) => player.bestFive), [board, board]);
});

test('practice room reserves a human seat and lets AI occupy all other seats', () => {
  const room = new RoomServer({ maxSeats: 2, aiCount: MAX_SEATS });
  assert.equal(room.config.maxSeats, 9);
  assert.equal(room.players.size, 8);
  assert.equal(room.engine.seats[0], null);
  assert.ok(room.engine.seats.slice(1).every((player) => player.isAI));
});
