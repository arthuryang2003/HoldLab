'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createDeck, stackedDeck, isValidCard } = require('../src/games/poker/engine/deck');
const { CATEGORY, evaluateFive, evaluateHand, compareScores } = require('../src/games/poker/engine/evaluator');
const { PokerEngine } = require('../src/games/poker/engine/game');
const protocol = require('../src/shared/protocol');

const { PHASES, ACTION_TYPES, ERROR_CODES } = protocol;

function createHeadsUpEngine(topCardsOrFactory, config = {}) {
  const deckFactory =
    typeof topCardsOrFactory === 'function'
      ? topCardsOrFactory
      : () => stackedDeck(topCardsOrFactory);

  const engine = new PokerEngine(
    {
      smallBlind: 10,
      bigBlind: 20,
      startingStack: 2000,
      maxSeats: 2,
      ...config
    },
    { deckFactory }
  );
  engine.addPlayer(0, { nickname: '房主', isHost: true });
  engine.addPlayer(1, { nickname: '好友', isHost: false });
  return engine;
}

function totalChips(engine) {
  return engine.seats.reduce((sum, p) => sum + (p ? p.stack : 0), 0);
}

// ---------------------------------------------------------------------------
// 1. Deck & Hand Evaluator
// ---------------------------------------------------------------------------

test('deck: createDeck and stackedDeck produce valid 52-card decks', () => {
  const full = createDeck();
  assert.equal(full.length, 52);
  assert.equal(new Set(full).size, 52);
  assert.ok(full.every(isValidCard));

  const top = ['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c'];
  const stacked = stackedDeck(top);
  assert.equal(stacked.length, 52);
  assert.equal(new Set(stacked).size, 52);
  assert.deepEqual(stacked.slice(0, top.length), top);

  assert.throws(() => stackedDeck(['As', 'As']), /重复牌/);
  assert.throws(() => stackedDeck(['1s']), /无效牌面/);
});

test('evaluator: all 10 hand categories including wheel straight and royal flush', () => {
  const cases = [
    {
      label: 'high card',
      cards: ['As', 'Kd', '9c', '7h', '2s'],
      category: CATEGORY.HIGH_CARD,
      handName: '高牌'
    },
    {
      label: 'one pair',
      cards: ['As', 'Ad', 'Kc', '7h', '2s'],
      category: CATEGORY.ONE_PAIR,
      handName: '一对'
    },
    {
      label: 'two pair',
      cards: ['As', 'Ad', 'Kc', 'Kh', '2s'],
      category: CATEGORY.TWO_PAIR,
      handName: '两对'
    },
    {
      label: 'three of a kind',
      cards: ['Qs', 'Qd', 'Qc', '9h', '2s'],
      category: CATEGORY.TRIPS,
      handName: '三条'
    },
    {
      label: 'wheel straight A2345',
      cards: ['As', '2d', '3c', '4h', '5s'],
      category: CATEGORY.STRAIGHT,
      handName: '顺子'
    },
    {
      label: 'six-high straight',
      cards: ['6s', '5d', '4c', '3h', '2s'],
      category: CATEGORY.STRAIGHT,
      handName: '顺子'
    },
    {
      label: 'flush',
      cards: ['As', 'Js', '8s', '5s', '2s'],
      category: CATEGORY.FLUSH,
      handName: '同花'
    },
    {
      label: 'full house',
      cards: ['Ks', 'Kd', 'Kc', '4h', '4s'],
      category: CATEGORY.FULL_HOUSE,
      handName: '葫芦'
    },
    {
      label: 'four of a kind',
      cards: ['9s', '9d', '9c', '9h', 'As'],
      category: CATEGORY.QUADS,
      handName: '四条'
    },
    {
      label: 'straight flush (wheel)',
      cards: ['Ah', '2h', '3h', '4h', '5h'],
      category: CATEGORY.STRAIGHT_FLUSH,
      handName: '同花顺'
    },
    {
      label: 'royal flush',
      cards: ['Ts', 'Js', 'Qs', 'Ks', 'As'],
      category: CATEGORY.STRAIGHT_FLUSH,
      handName: '皇家同花顺'
    }
  ];

  const evaluated = cases.map((c) => {
    const res = evaluateFive(c.cards);
    assert.equal(res.category, c.category, `${c.label} category`);
    assert.equal(res.handName, c.handName, `${c.label} handName`);
    return { ...c, res };
  });

  // Strict ascending order across all 11 hands
  for (let i = 0; i < evaluated.length - 1; i++) {
    assert.ok(
      compareScores(evaluated[i].res.score, evaluated[i + 1].res.score) < 0,
      `expected ${evaluated[i].label} < ${evaluated[i + 1].label}`
    );
  }

  // Wheel straight puts Ace last in bestFive display order and scores high card as 5
  const wheel = evaluateFive(['As', '2d', '3c', '4h', '5s']);
  assert.deepEqual(wheel.score, [CATEGORY.STRAIGHT, 5]);
  assert.equal(wheel.bestFive[0][0], '5');
  assert.equal(wheel.bestFive[4][0], 'A');
});

test('evaluator: kicker comparisons and 7-card best five selection', () => {
  // High card kicker
  const hc1 = evaluateFive(['As', 'Kd', 'Jc', '8h', '3s']);
  const hc2 = evaluateFive(['Ah', 'Kc', 'Jd', '8s', '2c']);
  assert.ok(compareScores(hc1.score, hc2.score) > 0);

  // One pair kicker
  const p1 = evaluateFive(['As', 'Ad', 'Kc', 'Qh', '5s']);
  const p2 = evaluateFive(['Ah', 'Ac', 'Kd', 'Qs', '4c']);
  assert.ok(compareScores(p1.score, p2.score) > 0);

  // Two pair: higher second pair wins, then kicker
  const tp1 = evaluateFive(['As', 'Ad', 'Qc', 'Qh', '2s']);
  const tp2 = evaluateFive(['Ah', 'Ac', 'Jd', 'Js', 'Kc']);
  assert.ok(compareScores(tp1.score, tp2.score) > 0);
  const tp3 = evaluateFive(['Ah', 'Ac', 'Qd', 'Qs', '9c']);
  assert.ok(compareScores(tp3.score, tp1.score) > 0);

  // Full house: higher trips wins regardless of pair
  const fh1 = evaluateFive(['Qs', 'Qd', 'Qc', '2h', '2s']);
  const fh2 = evaluateFive(['Js', 'Jd', 'Jc', 'Ah', 'As']);
  assert.ok(compareScores(fh1.score, fh2.score) > 0);

  // Quads kicker
  const q1 = evaluateFive(['8s', '8d', '8c', '8h', 'As']);
  const q2 = evaluateFive(['8s', '8d', '8c', '8h', 'Ks']);
  assert.ok(compareScores(q1.score, q2.score) > 0);

  // Identical ranks of different suits tie
  const tie1 = evaluateFive(['As', 'Kd', 'Qc', 'Jh', '9s']);
  const tie2 = evaluateFive(['Ah', 'Kc', 'Qd', 'Js', '9c']);
  assert.equal(compareScores(tie1.score, tie2.score), 0);

  // 7-card selection picks flush over straight/trips
  const seven = evaluateHand(['Ah', 'Kh', 'Qh', 'Jh', '2c', '2d', '3h']);
  assert.equal(seven.category, CATEGORY.FLUSH);
  assert.equal(seven.bestFive.length, 5);
  assert.ok(seven.bestFive.every((c) => c[1] === 'h'));

  assert.throws(() => evaluateHand(['As', 'Ks', 'Qs', 'Js']), /至少需要 5 张牌/);
});

// ---------------------------------------------------------------------------
// 2. Heads-up blinds, positions, action order & seat view isolation
// ---------------------------------------------------------------------------

test('heads-up: button is SB, acts first preflop and second postflop', () => {
  const engine = createHeadsUpEngine([
    'As', 'Kd', // seat 0 (BTN/SB)
    'Qh', 'Jc', // seat 1 (BB)
    '2c', '7d', '9h', // flop
    '4s', // turn
    '6c' // river
  ]);

  assert.equal(engine.phase, PHASES.WAITING);
  const start = engine.startHand();
  assert.equal(start.ok, true);

  assert.equal(engine.handId, 1);
  assert.equal(engine.phase, PHASES.PREFLOP);
  assert.equal(engine.buttonSeat, 0);
  assert.equal(engine.sbSeat, 0);
  assert.equal(engine.bbSeat, 1);
  assert.equal(engine.actingSeat, 0); // BTN/SB acts first preflop
  assert.equal(engine.potTotal(), 30);
  assert.equal(engine.seats[0].stack, 1990);
  assert.equal(engine.seats[0].streetBet, 10);
  assert.equal(engine.seats[1].stack, 1980);
  assert.equal(engine.seats[1].streetBet, 20);

  // Seat views isolate private hole cards and legalActions
  const v0 = engine.getSeatView(0);
  const v1 = engine.getSeatView(1);
  assert.deepEqual(v0.seats[0].holeCards, ['As', 'Kd']);
  assert.equal(v0.seats[1].holeCards, null);
  assert.ok(v0.legalActions);
  assert.equal(v0.legalActions.callAmount, 10);

  assert.deepEqual(v1.seats[1].holeCards, ['Qh', 'Jc']);
  assert.equal(v1.seats[0].holeCards, null);
  assert.equal(v1.legalActions, null);

  // Preflop: BTN calls 10, BB checks -> Flop
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 'a1', actionType: ACTION_TYPES.CALL }).ok, true);
  assert.equal(engine.actingSeat, 1);
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 'a2', actionType: ACTION_TYPES.CHECK }).ok, true);

  // Postflop: BB (non-button, seat 1) acts first on flop, turn, river
  assert.equal(engine.phase, PHASES.FLOP);
  assert.deepEqual(engine.board, ['2c', '7d', '9h']);
  assert.equal(engine.actingSeat, 1);

  assert.equal(engine.applyAction(1, { handId: 1, actionId: 'a3', actionType: ACTION_TYPES.CHECK }).ok, true);
  assert.equal(engine.actingSeat, 0);
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 'a4', actionType: ACTION_TYPES.CHECK }).ok, true);

  assert.equal(engine.phase, PHASES.TURN);
  assert.equal(engine.actingSeat, 1);
});

// ---------------------------------------------------------------------------
// 3. Fixed-deck fold settlement & button rotation
// ---------------------------------------------------------------------------

test('fixed deck: fold settlement, chip conservation, no reveal, button rotation', () => {
  const engine = createHeadsUpEngine((handId) => {
    if (handId === 1) {
      return stackedDeck(['As', 'Ad', '7c', '2d', 'Kc', 'Qh', 'Js', '3d', '9c']);
    }
    return stackedDeck(['Kh', 'Ks', 'Qc', 'Qd', '4h', '5d', '8s', 'Tc', '2s']);
  });

  const initialTotal = totalChips(engine);
  assert.equal(initialTotal, 4000);

  engine.startHand();
  assert.equal(engine.buttonSeat, 0);

  // BTN raises to 60 (adds 50), BB folds -> BTN wins pot (uncalled 40 refunded, pot = 40)
  assert.equal(
    engine.applyAction(0, { handId: 1, actionId: 'f1', actionType: ACTION_TYPES.RAISE, targetStreetBet: 60 }).ok,
    true
  );
  assert.equal(engine.potTotal(), 80);
  assert.equal(
    engine.applyAction(1, { handId: 1, actionId: 'f2', actionType: ACTION_TYPES.FOLD }).ok,
    true
  );

  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.equal(engine.actingSeat, null);
  assert.equal(engine.settlement.reason, 'fold');
  assert.deepEqual(engine.settlement.pots, [{
    amount: 40, eligibleSeats: [0], winners: [0], potIndex: 0, potType: 'main', potLabel: '底池',
    payouts: { 0: 40 }, winningHandName: null
  }]);
  assert.deepEqual(engine.settlement.payouts, { 0: 40 });
  assert.deepEqual(engine.settlement.netChange, { 0: 20, 1: -20 });
  assert.deepEqual(engine.settlement.showdown, []);
  assert.equal(engine.seats[0].stack, 2020);
  assert.equal(engine.seats[1].stack, 1980);
  assert.equal(totalChips(engine), initialTotal);

  // Opponent hole cards stay hidden after a fold
  const v0 = engine.getSeatView(0);
  const v1 = engine.getSeatView(1);
  assert.equal(v0.seats[1].holeCards, null);
  assert.equal(v1.seats[0].holeCards, null);

  // Next hand rotates button to seat 1 (who posts SB and acts first preflop)
  assert.equal(engine.startHand().ok, true);
  assert.equal(engine.handId, 2);
  assert.equal(engine.buttonSeat, 1);
  assert.equal(engine.sbSeat, 1);
  assert.equal(engine.bbSeat, 0);
  assert.equal(engine.actingSeat, 1);
  assert.equal(engine.seats[1].stack, 1970);
  assert.equal(engine.seats[0].stack, 2000);
});

// ---------------------------------------------------------------------------
// 4. Fixed-deck full 4-street showdown
// ---------------------------------------------------------------------------

test('fixed deck: full four streets to showdown verifies hand rank, winner, pot and stacks', () => {
  // Seat 0 (BTN): As Ks -> makes Broadway straight (A-K-Q-J-T)
  // Seat 1 (BB):  Qh Qd -> makes three of a kind (Q-Q-Q)
  const engine = createHeadsUpEngine([
    'As', 'Ks',
    'Qh', 'Qd',
    'Qc', 'Jd', 'Ts', // flop: seat 1 has set of Qs, seat 0 already has Broadway straight!
    '4c', // turn
    '2h' // river
  ]);

  const initialTotal = totalChips(engine);
  engine.startHand();

  // Preflop: BTN raises to 60, BB calls -> pot 120
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 'p1', actionType: ACTION_TYPES.RAISE, targetStreetBet: 60 }).ok, true);
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 'p2', actionType: ACTION_TYPES.CALL }).ok, true);
  assert.equal(engine.phase, PHASES.FLOP);
  assert.deepEqual(engine.board, ['Qc', 'Jd', 'Ts']);
  assert.equal(engine.potTotal(), 120);

  // Flop: BB bets 80, BTN calls -> pot 280
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 'fl1', actionType: ACTION_TYPES.BET, targetStreetBet: 80 }).ok, true);
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 'fl2', actionType: ACTION_TYPES.CALL }).ok, true);
  assert.equal(engine.phase, PHASES.TURN);
  assert.deepEqual(engine.board, ['Qc', 'Jd', 'Ts', '4c']);
  assert.equal(engine.potTotal(), 280);

  // Turn: BB checks, BTN bets 100, BB calls -> pot 480
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 't1', actionType: ACTION_TYPES.CHECK }).ok, true);
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 't2', actionType: ACTION_TYPES.BET, targetStreetBet: 100 }).ok, true);
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 't3', actionType: ACTION_TYPES.CALL }).ok, true);
  assert.equal(engine.phase, PHASES.RIVER);
  assert.deepEqual(engine.board, ['Qc', 'Jd', 'Ts', '4c', '2h']);
  assert.equal(engine.potTotal(), 480);

  // River: BB checks, BTN bets 160, BB calls -> pot 800, showdown
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 'r1', actionType: ACTION_TYPES.CHECK }).ok, true);
  assert.equal(engine.applyAction(0, { handId: 1, actionId: 'r2', actionType: ACTION_TYPES.BET, targetStreetBet: 160 }).ok, true);
  assert.equal(engine.applyAction(1, { handId: 1, actionId: 'r3', actionType: ACTION_TYPES.CALL }).ok, true);

  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.equal(engine.settlement.reason, 'showdown');
  assert.deepEqual(engine.settlement.pots, [{
    amount: 800, eligibleSeats: [0, 1], winners: [0], potIndex: 0, potType: 'main', potLabel: '底池',
    payouts: { 0: 800 }, winningHandName: '顺子'
  }]);
  assert.deepEqual(engine.settlement.payouts, { 0: 800 });
  assert.deepEqual(engine.settlement.netChange, { 0: 400, 1: -400 });

  const bySeat = Object.fromEntries(engine.settlement.showdown.map((s) => [s.seatIndex, s]));
  assert.equal(engine.settlement.showdown.length, 2);
  const expectedShowdown = [
    { seatIndex: 0, holeCards: ['As', 'Ks'], handName: '顺子', bestFive: ['As', 'Ks', 'Qc', 'Jd', 'Ts'] },
    { seatIndex: 1, holeCards: ['Qh', 'Qd'], handName: '三条', bestFive: ['Qh', 'Qd', 'Qc', 'Jd', 'Ts'] }
  ];
  for (const expected of expectedShowdown) {
    const result = bySeat[expected.seatIndex];
    assert.equal(result.bestFive.length, 5);
    assert.deepEqual({ ...result, bestFive: [...result.bestFive].sort() }, {
      ...expected,
      bestFive: [...expected.bestFive].sort()
    });
    assert.notStrictEqual(result.holeCards, engine.seats[expected.seatIndex].holeCards);
  }

  assert.equal(engine.seats[0].stack, 2400);
  assert.equal(engine.seats[1].stack, 1600);
  assert.equal(totalChips(engine), initialTotal);

  // Both players can see each other's hole cards after showdown
  const v0 = engine.getSeatView(0);
  const v1 = engine.getSeatView(1);
  assert.deepEqual(v0.seats[1].holeCards, ['Qh', 'Qd']);
  assert.deepEqual(v1.seats[0].holeCards, ['As', 'Ks']);
  assert.deepEqual(v0.settlement.showdown, engine.settlement.showdown);
  assert.deepEqual(v1.settlement.showdown, engine.settlement.showdown);
  assert.notStrictEqual(v0.settlement.showdown[0].bestFive, engine.settlement.showdown[0].bestFive);
});

// ---------------------------------------------------------------------------
// 5. Split pot (even & odd chip distribution)
// ---------------------------------------------------------------------------

test('split pot: identical best five splits even pot equally', () => {
  // Board plays a royal flush on the table -> exact tie
  const engine = createHeadsUpEngine([
    '2c', '3d',
    '4c', '5d',
    'Ts', 'Js', 'Qs',
    'Ks',
    'As'
  ]);

  engine.startHand();
  // Preflop: BTN calls 10, BB checks (pot 40)
  engine.applyAction(0, { handId: 1, actionId: 's1', actionType: ACTION_TYPES.CALL });
  engine.applyAction(1, { handId: 1, actionId: 's2', actionType: ACTION_TYPES.CHECK });
  // Flop, Turn, River: check-check each street
  engine.applyAction(1, { handId: 1, actionId: 's3', actionType: ACTION_TYPES.CHECK });
  engine.applyAction(0, { handId: 1, actionId: 's4', actionType: ACTION_TYPES.CHECK });
  engine.applyAction(1, { handId: 1, actionId: 's5', actionType: ACTION_TYPES.CHECK });
  engine.applyAction(0, { handId: 1, actionId: 's6', actionType: ACTION_TYPES.CHECK });
  engine.applyAction(1, { handId: 1, actionId: 's7', actionType: ACTION_TYPES.CHECK });
  engine.applyAction(0, { handId: 1, actionId: 's8', actionType: ACTION_TYPES.CHECK });

  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.equal(engine.settlement.reason, 'showdown');
  assert.equal(engine.settlement.pots[0].amount, 40);
  assert.deepEqual(engine.settlement.pots[0].winners, [1, 0]); // oddChipOrder: left of button (seat 1) first
  assert.deepEqual(engine.settlement.payouts, { 0: 20, 1: 20 });
  assert.deepEqual(engine.settlement.netChange, { 0: 0, 1: 0 });
  assert.equal(engine.seats[0].stack, 2000);
  assert.equal(engine.seats[1].stack, 2000);
  assert.equal(totalChips(engine), 4000);
});

test('split pot: odd chip goes to first seat left of button', () => {
  // 3-seat hand with SB=5, BB=10 where SB folds preflop leaves a 25-chip odd pot for showdown.
  const oddEngine = new PokerEngine(
    { smallBlind: 5, bigBlind: 10, startingStack: 1000, maxSeats: 3 },
    {
      deckFactory: () =>
        stackedDeck([
          '2c', '3d', // seat 1 (SB)
          '4c', '5d', // seat 2 (BB)
          '6c', '7d', // seat 0 (BTN)
          'Ts', 'Js', 'Qs',
          'Ks',
          'As'
        ])
    }
  );
  oddEngine.addPlayer(0, { nickname: 'P0', isHost: true });
  oddEngine.addPlayer(1, { nickname: 'P1' });
  oddEngine.addPlayer(2, { nickname: 'P2' });

  oddEngine.startHand(); // BTN=0, SB=1(5), BB=2(10), acting=0
  oddEngine.applyAction(0, { handId: 1, actionId: 'o1', actionType: ACTION_TYPES.CALL }); // 10
  oddEngine.applyAction(1, { handId: 1, actionId: 'o2', actionType: ACTION_TYPES.FOLD }); // dead 5
  oddEngine.applyAction(2, { handId: 1, actionId: 'o3', actionType: ACTION_TYPES.CHECK }); // pot = 25
  // Check down flop, turn, river (seat 2 acts first postflop)
  for (let i = 0; i < 3; i++) {
    oddEngine.applyAction(2, { handId: 1, actionId: `oc-${i}-a`, actionType: ACTION_TYPES.CHECK });
    oddEngine.applyAction(0, { handId: 1, actionId: `oc-${i}-b`, actionType: ACTION_TYPES.CHECK });
  }

  assert.equal(oddEngine.phase, PHASES.HAND_OVER);
  assert.equal(oddEngine.settlement.pots[0].amount, 25);
  // Left of button (seat 0) is seat 2 before seat 0 -> seat 2 gets odd chip (13 vs 12)
  assert.deepEqual(oddEngine.settlement.pots[0].winners, [2, 0]);
  assert.deepEqual(oddEngine.settlement.pots[0].payouts, { 2: 13, 0: 12 });
  assert.deepEqual(oddEngine.settlement.payouts, { 2: 13, 0: 12 });
  assert.equal(totalChips(oddEngine), 3000);
});

// ---------------------------------------------------------------------------
// 6. All-in auto run-out & showdown (equal stacks and unequal stacks)
// ---------------------------------------------------------------------------

test('all-in: preflop all-in and call automatically runs out all 5 board cards to showdown', () => {
  const engine = createHeadsUpEngine([
    'As', 'Ad', // seat 0 (BTN)
    'Kh', 'Kc', // seat 1 (BB)
    '2h', '7c', '9s', // flop
    'Jd', // turn
    '3c' // river
  ]);

  engine.startHand();

  // BTN shoves all-in to 2000
  assert.equal(
    engine.applyAction(0, { handId: 1, actionId: 'ai1', actionType: ACTION_TYPES.RAISE, targetStreetBet: 2000 }).ok,
    true
  );
  assert.equal(engine.seats[0].allIn, true);
  assert.equal(engine.seats[0].stack, 0);
  assert.equal(engine.actingSeat, 1);

  // BB calls all-in -> automatically deals flop, turn, river and settles
  assert.equal(
    engine.applyAction(1, { handId: 1, actionId: 'ai2', actionType: ACTION_TYPES.CALL }).ok,
    true
  );

  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.deepEqual(engine.board, ['2h', '7c', '9s', 'Jd', '3c']);
  assert.equal(engine.settlement.reason, 'showdown');
  assert.deepEqual(engine.settlement.pots, [{
    amount: 4000, eligibleSeats: [0, 1], winners: [0], potIndex: 0, potType: 'main', potLabel: '底池',
    payouts: { 0: 4000 }, winningHandName: '一对'
  }]);
  assert.deepEqual(engine.settlement.payouts, { 0: 4000 });
  assert.equal(engine.seats[0].stack, 4000);
  assert.equal(engine.seats[1].stack, 0);
  assert.equal(totalChips(engine), 4000);
});

test('all-in: deeper stack shoves, short stack calls -> excess refunded and run-out settles', () => {
  const engine = createHeadsUpEngine([
    'As', 'Ad', // seat 0 (BTN, 2000)
    'Kh', 'Kc', // seat 1 (BB, 500)
    'Ks', '7c', '9s', // flop gives seat 1 trips Ks!
    'Jd',
    '3c'
  ]);
  engine.seats[1].stack = 500;
  const initialTotal = totalChips(engine);
  assert.equal(initialTotal, 2500);

  engine.startHand();
  assert.equal(
    engine.applyAction(0, { handId: 1, actionId: 'u1', actionType: ACTION_TYPES.RAISE, targetStreetBet: 2000 }).ok,
    true
  );
  assert.equal(
    engine.applyAction(1, { handId: 1, actionId: 'u2', actionType: ACTION_TYPES.CALL }).ok,
    true
  );

  assert.equal(engine.phase, PHASES.HAND_OVER);
  assert.equal(engine.board.length, 5);
  assert.equal(engine.settlement.reason, 'showdown');
  // Effective all-in is 500 each -> pot 1000, seat 0 gets 1500 uncalled excess back
  assert.deepEqual(engine.settlement.pots, [{
    amount: 1000, eligibleSeats: [0, 1], winners: [1], potIndex: 0, potType: 'main', potLabel: '底池',
    payouts: { 1: 1000 }, winningHandName: '三条'
  }]);
  assert.deepEqual(engine.settlement.payouts, { 1: 1000 });
  assert.equal(engine.seats[0].stack, 1500);
  assert.equal(engine.seats[1].stack, 1000);
  assert.equal(totalChips(engine), initialTotal);
});

// ---------------------------------------------------------------------------
// 7. Cross-module acceptance hand example & validation/idempotency
// ---------------------------------------------------------------------------

test('cross-module acceptance example: 10/20 blinds, 2000 stacks, BTN raise 40, BB re-raise to 80', () => {
  const engine = createHeadsUpEngine(
    ['Ah', 'Kd', '8s', '7s', '2c', '9d', 'Th', '4s', '6c'],
    { smallBlind: 10, bigBlind: 20, startingStack: 2000 }
  );

  engine.startHand();

  // BTN (seat 0, SB 10) raises to 40 (adds 30 -> stack 1960, pot 60)
  const r1 = engine.applyAction(0, {
    handId: 1,
    actionId: 'btn-raise-40',
    actionType: ACTION_TYPES.RAISE,
    targetStreetBet: 40
  });
  assert.equal(r1.ok, true);

  const bbViewBefore = engine.getSeatView(1);
  assert.equal(bbViewBefore.pot, 60);
  assert.equal(bbViewBefore.actingSeat, 1);
  assert.equal(bbViewBefore.seats[1].streetBet, 20);
  assert.equal(bbViewBefore.seats[1].stack, 1980);
  assert.equal(bbViewBefore.legalActions.myStreetBet, 20);
  assert.equal(bbViewBefore.legalActions.callAmount, 20);
  assert.equal(bbViewBefore.legalActions.canRaise, true);
  assert.equal(bbViewBefore.legalActions.minTargetStreetBet, 60);
  assert.equal(bbViewBefore.legalActions.maxTargetStreetBet, 2000);

  // Protocol preview matches UI expectation: "加注到 80", "再投入 60"
  const preview = protocol.computeBetPreview(bbViewBefore.legalActions, 80);
  assert.equal(preview.valid, true);
  assert.equal(preview.additionalChips, 60);
  assert.equal(preview.buttonText, '加注到 80');
  assert.equal(preview.detailText, '再投入 60');

  // BB (seat 1, already committed 20) re-raises to 80 -> deducts 60 more, pot=120, BB stack=1920
  const r2 = engine.applyAction(1, {
    handId: 1,
    actionId: 'bb-raise-80',
    actionType: ACTION_TYPES.RAISE,
    targetStreetBet: 80
  });
  assert.equal(r2.ok, true);

  assert.equal(engine.potTotal(), 120);
  assert.equal(engine.currentBet, 80);
  assert.equal(engine.seats[1].streetBet, 80);
  assert.equal(engine.seats[1].totalCommitted, 80);
  assert.equal(engine.seats[1].stack, 1920);
  assert.equal(engine.seats[0].stack, 1960);
  assert.equal(engine.actingSeat, 0);
  assert.equal(totalChips(engine) + engine.potTotal(), 4000);

  // Duplicate actionId (e.g. after reconnect) is idempotent: no double deduction
  const dup = engine.applyAction(1, {
    handId: 1,
    actionId: 'bb-raise-80',
    actionType: ACTION_TYPES.RAISE,
    targetStreetBet: 80
  });
  assert.deepEqual(dup, { ok: true, duplicate: true });
  assert.equal(engine.potTotal(), 120);
  assert.equal(engine.seats[1].stack, 1920);

  // Out-of-turn and invalid actions are rejected
  const notTurn = engine.applyAction(1, {
    handId: 1,
    actionId: 'bb-out-of-turn',
    actionType: ACTION_TYPES.CALL
  });
  assert.equal(notTurn.ok, false);
  assert.equal(notTurn.code, ERROR_CODES.NOT_YOUR_TURN);

  const illegalCheck = engine.applyAction(0, {
    handId: 1,
    actionId: 'btn-bad-check',
    actionType: ACTION_TYPES.CHECK
  });
  assert.equal(illegalCheck.ok, false);
  assert.equal(illegalCheck.code, ERROR_CODES.ILLEGAL_ACTION);

  const badAmount = engine.applyAction(0, {
    handId: 1,
    actionId: 'btn-bad-raise',
    actionType: ACTION_TYPES.RAISE,
    targetStreetBet: 100 // min raise is 80 + 40 = 120
  });
  assert.equal(badAmount.ok, false);
  assert.equal(badAmount.code, ERROR_CODES.BAD_AMOUNT);

  const staleHand = engine.applyAction(0, {
    handId: 99,
    actionId: 'btn-stale',
    actionType: ACTION_TYPES.CALL
  });
  assert.equal(staleHand.ok, false);
  assert.equal(staleHand.code, ERROR_CODES.STALE_HAND);
});

function createThreeSeatEngine(stacks) {
  const engine = new PokerEngine(
    { smallBlind: 10, bigBlind: 20, maxSeats: 3 },
    { deckFactory: createDeck }
  );
  stacks.forEach((stack, i) => {
    engine.addPlayer(i, { nickname: `P${i}` });
    engine.seats[i].stack = stack;
  });
  assert.equal(engine.startHand().ok, true);
  return engine;
}

function act(engine, seat, actionType, targetStreetBet) {
  return engine.applyAction(seat, { handId: engine.handId, actionType, targetStreetBet });
}

test('full preflop raises set the next minimum and label raises 2, 3 and 4 in the seat view', () => {
  const engine = createHeadsUpEngine(createDeck);
  const actionsBySeat = () => engine.getSeatView(0).seats.map((s) => [s.lastActionType, s.raiseLevel]);

  assert.deepEqual(actionsBySeat(), [[null, 0], [null, 0]]);
  assert.equal(engine.startHand().ok, true);
  assert.deepEqual(actionsBySeat(), [['blind', 0], ['blind', 0]]);

  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 60).ok, true);
  assert.equal(engine.minRaiseIncrement, 40);
  assert.equal(engine.fullRaiseCount, 1);
  assert.equal(engine.getSeatView(1).legalActions.minTargetStreetBet, 100);
  assert.deepEqual(actionsBySeat(), [['raise', 2], ['blind', 0]]);
  assert.equal(engine.seats[0].lastAction, '加注到 60');
  assert.equal(engine.actionLog.at(-1).text, '房主 加注到 60（再投入 50）');
  assert.equal(act(engine, 1, ACTION_TYPES.RAISE, 80).code, ERROR_CODES.BAD_AMOUNT);
  assert.deepEqual(actionsBySeat(), [['raise', 2], ['blind', 0]]);

  assert.equal(act(engine, 1, ACTION_TYPES.RAISE, 100).ok, true);
  assert.deepEqual(actionsBySeat(), [['raise', 2], ['raise', 3]]);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 160).ok, true);
  assert.deepEqual(actionsBySeat(), [['raise', 4], ['raise', 3]]);
  assert.equal(engine.minRaiseIncrement, 60);
  assert.equal(engine.fullRaiseCount, 3);
  assert.equal(engine.getSeatView(1).legalActions.minTargetStreetBet, 220);

  assert.equal(act(engine, 1, ACTION_TYPES.CALL).ok, true);
  assert.equal(engine.phase, PHASES.FLOP);
  assert.deepEqual(actionsBySeat(), [[null, 0], [null, 0]]);
  assert.equal(engine.streetRaiseCount, 0);
  assert.equal(act(engine, 1, ACTION_TYPES.CHECK).ok, true);
  assert.deepEqual(actionsBySeat(), [[null, 0], ['check', 0]]);
  assert.equal(engine.getSeatView(0).legalActions.minTargetStreetBet, 20);
  assert.equal(act(engine, 0, ACTION_TYPES.BET, 10).code, ERROR_CODES.BAD_AMOUNT);
  assert.equal(act(engine, 0, ACTION_TYPES.BET, 20).ok, true);
  assert.deepEqual(actionsBySeat(), [['bet', 0], ['check', 0]]);
  assert.equal(act(engine, 1, ACTION_TYPES.RAISE, 40).ok, true);
  assert.deepEqual(actionsBySeat(), [['bet', 0], ['raise', 2]]);
  assert.equal(act(engine, 0, ACTION_TYPES.FOLD).ok, true);
  assert.deepEqual(actionsBySeat(), [['fold', 0], ['raise', 2]]);
});

test('short all-in raise keeps the full raise size and leaves prior actors with call or fold', () => {
  const engine = createThreeSeatEngine([2000, 2000, 80]);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 60).ok, true);
  assert.equal(act(engine, 1, ACTION_TYPES.CALL).ok, true);
  const caller = engine.getSeatView(0).seats[1];
  assert.equal(caller.lastActionType, 'call');
  assert.equal(caller.raiseLevel, 0);

  assert.equal(act(engine, 2, ACTION_TYPES.RAISE, 80).ok, true);
  assert.equal(engine.seats[2].allIn, true);
  assert.equal(engine.currentBet, 80);
  assert.equal(engine.minRaiseIncrement, 40);
  assert.equal(engine.fullRaiseCount, 1);
  assert.equal(engine.actingSeat, 0);
  const { canRaise, canBet, canCheck, canCall, canFold, callAmount } = engine.getSeatView(0).legalActions;
  assert.deepEqual({ canRaise, canBet, canCheck, canCall, canFold, callAmount }, {
    canRaise: false, canBet: false, canCheck: false, canCall: true, canFold: true, callAmount: 20
  });
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 120).code, ERROR_CODES.ILLEGAL_ACTION);
  assert.equal(act(engine, 0, ACTION_TYPES.CALL).ok, true);
  assert.equal(engine.getSeatView(1).legalActions.canRaise, false);
});

test('short flop opening shove requires an unacted player to raise by at least the big blind', () => {
  const engine = createThreeSeatEngine([2000, 30, 2000]);
  assert.equal(act(engine, 0, ACTION_TYPES.CALL).ok, true);
  assert.equal(act(engine, 1, ACTION_TYPES.CALL).ok, true);
  assert.equal(act(engine, 2, ACTION_TYPES.CHECK).ok, true);
  assert.equal(engine.phase, PHASES.FLOP);

  assert.equal(act(engine, 1, ACTION_TYPES.BET, 10).ok, true);
  assert.equal(engine.seats[1].allIn, true);
  assert.equal(engine.currentBet, 10);
  assert.equal(engine.minRaiseIncrement, 20);
  assert.equal(engine.fullRaiseCount, 0);
  assert.equal(engine.getSeatView(2).legalActions.minTargetStreetBet, 30);
  assert.equal(act(engine, 2, ACTION_TYPES.RAISE, 20).code, ERROR_CODES.BAD_AMOUNT);
  assert.equal(act(engine, 2, ACTION_TYPES.RAISE, 30).ok, true);
  assert.equal(engine.minRaiseIncrement, 20);
  assert.equal(engine.fullRaiseCount, 1);
  assert.equal(engine.getSeatView(0).seats[2].raiseLevel, 2);
});

test('short all-in big blind keeps the first preflop raise based on the nominal blind', () => {
  const engine = createThreeSeatEngine([2000, 2000, 15]);
  assert.equal(engine.seats[2].allIn, true);
  assert.equal(engine.currentBet, 15);
  assert.equal(engine.getSeatView(0).legalActions.minTargetStreetBet, 40);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 35).code, ERROR_CODES.BAD_AMOUNT);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 40).ok, true);
  assert.equal(engine.minRaiseIncrement, 20);
  assert.equal(engine.fullRaiseCount, 1);
  assert.equal(engine.getSeatView(1).legalActions.minTargetStreetBet, 60);
});

test('short stack may shove below the first full raise target after a short big blind', () => {
  const engine = createThreeSeatEngine([35, 2000, 15]);
  const legal = engine.getSeatView(0).legalActions;
  assert.equal(legal.minTargetStreetBet, 35);
  assert.equal(legal.maxTargetStreetBet, 35);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 34).code, ERROR_CODES.BAD_AMOUNT);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 35).ok, true);
  assert.equal(engine.seats[0].allIn, true);
  assert.equal(engine.minRaiseIncrement, 20);
  assert.equal(engine.fullRaiseCount, 0);
});

test('quick pot ratios use the pot after calling and reserve the maximum for all-in', () => {
  const legal = { canRaise: true, callAmount: 20, minTargetStreetBet: 40, maxTargetStreetBet: 200 };
  const third = { id: 'third', label: '1/3 池', target: 40 };
  const half = { id: 'half', label: '半池', target: 50 };
  const allIn = (target) => ({ id: 'allin', label: '全下', target });

  // A player with no chips in this street faces 10/20 blinds.
  assert.deepEqual(protocol.computeQuickBetTargets(legal, 30, 20), [
    third, half, { id: 'pot', label: '满池', target: 70 }, allIn(200)
  ]);
  assert.deepEqual(protocol.computeQuickBetTargets({ ...legal, maxTargetStreetBet: 45 }, 30, 20), [
    third, allIn(45)
  ]);
  assert.deepEqual(protocol.computeQuickBetTargets({ ...legal, maxTargetStreetBet: 70 }, 30, 20), [
    third, half, allIn(70)
  ]);
  assert.deepEqual(protocol.computeQuickBetTargets({ ...legal, callAmount: 0, minTargetStreetBet: 21 }, 2, 20), [
    allIn(200)
  ]);
});

test('blind-multiple betting: 10/20 blinds reject non-multiples unless short-stack all-in', () => {
  const engine = createThreeSeatEngine([2000, 2000, 2000]);
  assert.equal(engine.getSeatView(0).legalActions.betUnit, 10);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 43).code, ERROR_CODES.BAD_AMOUNT);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 67).code, ERROR_CODES.BAD_AMOUNT);
  assert.equal(act(engine, 0, ACTION_TYPES.RAISE, 50).ok, true);
  assert.equal(act(engine, 1, ACTION_TYPES.RAISE, 80).ok, true);

  // Short-stack player with 43 chips remaining can shove all-in for 43 despite not being a multiple of 10
  const shortEngine = createThreeSeatEngine([43, 2000, 2000]);
  const shortLegal = shortEngine.getSeatView(0).legalActions;
  assert.equal(shortLegal.betUnit, 10);
  assert.equal(shortLegal.maxTargetStreetBet, 43);
  assert.equal(act(shortEngine, 0, ACTION_TYPES.RAISE, 43).ok, true);
  assert.equal(shortEngine.seats[0].allIn, true);
});

test('getSeatView exposes live myHandStrength preflop and postflop without leaking opponent cards', () => {
  // Seat 0 (SB/BTN) gets Ks Kh, Seat 1 (BB) gets Ah Qc, board Kc 7h Ad -> 8d -> 2c
  const deck = stackedDeck(['Ks', 'Kh', 'Ah', 'Qc', 'Kc', '7h', 'Ad', '8d', '2c']);
  const engine = new PokerEngine(
    { smallBlind: 10, bigBlind: 20, startingStack: 2000, maxSeats: 2 },
    { deckFactory: () => deck }
  );
  engine.addPlayer(0, { nickname: 'A', isHost: true });
  engine.addPlayer(1, { nickname: 'B' });
  assert.equal(engine.startHand().ok, true);

  const pre0 = engine.getSeatView(0);
  const pre1 = engine.getSeatView(1);
  assert.deepEqual(pre0.myHandStrength, { category: 1, handName: '一对', detail: '一对 K' });
  assert.deepEqual(pre1.myHandStrength, { category: 0, handName: '高牌', detail: '高牌 A' });
  assert.equal(pre0.seats[1].holeCards, null);

  assert.equal(act(engine, 0, ACTION_TYPES.CALL).ok, true);
  assert.equal(act(engine, 1, ACTION_TYPES.CHECK).ok, true);

  const flop0 = engine.getSeatView(0);
  const flop1 = engine.getSeatView(1);
  assert.equal(flop0.myHandStrength.handName, '三条');
  assert.equal(flop0.myHandStrength.detail, '三条 K');
  assert.equal(flop1.myHandStrength.handName, '一对');
  assert.equal(flop1.myHandStrength.detail, '一对 A');
});
