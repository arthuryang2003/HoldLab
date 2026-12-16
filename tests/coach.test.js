'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { analyzeSeatView } = require('../src/games/poker/engine/coach');
const { CAT, analyzeHandOdds, evaluateCategory } = require('../src/games/poker/engine/handOdds');
const preflopOddsTable = require('../src/games/poker/engine/preflopOddsTable.json');
const { PokerEngine } = require('../src/games/poker/engine/game');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { DEALER_AVATARS, computeQuickBetTargets } = require('../src/shared/protocol');

function seatView(holes, board = [], extra = {}) {
  return {
    handId: 1,
    phase: board.length === 0 ? 'preflop' : board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river',
    viewerSeat: 0,
    buttonSeat: 0,
    sbSeat: 0,
    bbSeat: 1,
    board,
    pot: 120,
    currentBet: 20,
    config: { bigBlind: 20, smallBlind: 10, startingStack: 2000 },
    seats: [
      { seatIndex: 0, nickname: '牌手', stack: 1990, streetBet: 10, totalCommitted: 10, folded: false, holeCards: holes },
      { seatIndex: 1, nickname: '对手', stack: 1980, streetBet: 20, totalCommitted: 20, folded: false, holeCards: null }
    ],
    legalActions: {
      canCall: true, canFold: true, canRaise: true, callAmount: 10,
      minTargetStreetBet: 40, maxTargetStreetBet: 2000, myStreetBet: 10, betUnit: 10
    },
    ...extra
  };
}

function findTarget(analysis, label) {
  const target = analysis.handOdds.find((entry) => entry.label === label);
  assert.ok(target, `缺少牌型 ${label}`);
  return target;
}

test('翻前与翻后单次分析均低于 25ms', () => {
  for (const view of [
    seatView(['8s', '7s']),
    seatView(['Ah', 'Jh'], ['Kc', '7h', '2h']),
    seatView(['8s', '8h'], ['8d', '2s', 'Jd'])
  ]) {
    const start = performance.now();
    const result = analyzeSeatView(view);
    const elapsed = performance.now() - start;
    assert.ok(result.available);
    assert.ok(elapsed < 25, `${view.board.length} 张公共牌，耗时 ${elapsed.toFixed(2)}ms`);
  }
});

test('没有自己的底牌时返回空教练，即使对手牌面可见', () => {
  for (const view of [
    seatView(null),
    seatView(['As', 'Ks'], [], { viewerSeat: 1 }),
    seatView(['As', 'Ks'], [], { phase: 'waiting' })
  ]) {
    const res = analyzeSeatView(view);
    assert.equal(res.available, false);
    assert.equal(res.potOdds, null);
    assert.deepEqual(res.handOdds, []);
    assert.deepEqual(res.draws, []);
    assert.equal(res.gto, null);
    assert.equal(res.localStrategy, null);
  }
});

test('全牌型成牌概率按牌力降序，同花与非同花正确区分且 0 概率隐藏', () => {
  const kqs = analyzeSeatView(seatView(['Ks', 'Qs']));
  assert.equal(kqs.handOdds[0].label, '皇家同花顺');
  assert.equal(kqs.handOdds[kqs.handOdds.length - 1].label, '一对');
  assert.equal(kqs.handOdds.length, 9);

  const kqo = analyzeSeatView(seatView(['Ks', 'Qd']));
  const kqoLabels = kqo.handOdds.map((h) => h.label);
  assert.ok(!kqoLabels.includes('皇家同花顺'));
  assert.ok(!kqoLabels.includes('同花顺'));
  assert.ok(!kqoLabels.includes('同花'));
  assert.equal(kqoLabels[0], '四条');
});

test('preflop coach marks a pocket pair as made and preserves its projections', () => {
  const holes = ['8s', '8h'];
  const { handOdds } = analyzeSeatView(seatView(holes));
  const madeHands = handOdds.filter((entry) => entry.achieved);
  assert.deepEqual(madeHands.map((entry) => entry.id), ['one_pair']);
  const [pair] = madeHands;
  assert.equal(pair.statusText, '已成');
  assert.equal(pair.nextStreetHits, preflopOddsTable.hands['88'].flop.one_pair);
  assert.equal(pair.riverHits, preflopOddsTable.hands['88'].river.one_pair);
  const unpaired = analyzeSeatView(seatView(['As', 'Kd'])).handOdds.find((entry) => entry.id === 'one_pair');
  assert.equal(unpaired.achieved, false);
});

test('made hands count only qualifying hole-card rank groups on every street', () => {
  const cases = [
    { holes: ['As', 'Kd'], board: ['7s', '7h', '4c', '4d', '2s'], expected: [null, null, null] },
    { holes: ['Ks', 'Qd'], board: ['Kc', '7h', '7d', '4s', '2c'], expected: ['one_pair', 'one_pair', 'one_pair'] },
    { holes: ['Ks', 'Qd'], board: ['Kc', 'Qc', '7d', '7h', '2c'], expected: ['two_pair', 'two_pair', 'two_pair'] },
    { holes: ['Ks', 'Kh'], board: ['7h', '7d', '4c', '2s', '9d'], expected: ['one_pair', 'one_pair', 'one_pair'] },
    { holes: ['As', 'Kd'], board: ['7s', '7h', '7d', '4c', '2s'], expected: [null, null, null] },
    { holes: ['As', 'Kd'], board: ['7s', '7h', '7d', '7c', '2s'], expected: [null, null, null] },
    { holes: ['Ks', 'Qd'], board: ['7s', '7h', '7d', 'Kc', '2s'], expected: [null, 'full_house', 'full_house'] },
    { holes: ['Ks', 'Qd'], board: ['Kc', 'Kh', '4c', '2s', 'Kd'], expected: ['trips', 'trips', 'quads'] },
    { holes: ['Ks', 'Kh'], board: ['Kc', 'Kd', '4c', '2s', '9d'], expected: ['quads', 'quads', 'quads'] }
  ];
  for (const { holes, board, expected } of cases) {
    for (const [index, category] of expected.entries()) {
      const cards = board.slice(0, index + 3);
      const achieved = analyzeHandOdds(holes, cards).filter((entry) => entry.achieved);
      assert.deepEqual(achieved.map((entry) => entry.id), category ? [category] : [], `${holes} / ${cards}`);
    }
  }
});

test('flop and turn projections count two pair only when both hole ranks pair', () => {
  const holes = ['Ks', 'Qd'];
  const flop = ['Kc', '7h', '7d'];
  const flopOdds = analyzeHandOdds(holes, flop);
  assert.equal(flopOdds.find((entry) => entry.id === 'one_pair').nextStreetHits, 40);
  assert.equal(flopOdds.find((entry) => entry.id === 'two_pair').nextStreetHits, 3);

  const turnOdds = analyzeHandOdds(holes, [...flop, '4s']);
  assert.equal(turnOdds.find((entry) => entry.id === 'one_pair').riverHits, 39);
  const twoPair = turnOdds.find((entry) => entry.id === 'two_pair');
  assert.equal(twoPair.riverHits, 3);
  assert.deepEqual(twoPair.outs, ['Qs', 'Qh', 'Qc']);
});

test('preflop table counts two pair only for distinct hole ranks that both pair', () => {
  for (const [key, { flop, river }] of Object.entries(preflopOddsTable.hands)) {
    if (key.length === 2) {
      assert.equal(flop.two_pair, 0, key);
      assert.equal(river.two_pair, 0, key);
    }
  }
  assert.equal(analyzeHandOdds(['Ks', 'Kh']).some((entry) => entry.id === 'two_pair'), false);
  assert.equal(preflopOddsTable.hands.KQo.flop.two_pair, 3 * 3 * 44);
});

test('preflop one-pair odds rise from flop to river for every unpaired starting hand', () => {
  const ranks = 'AKQJT98765432';
  let handsChecked = 0;
  for (const [index, first] of [...ranks].entries()) {
    for (const second of ranks.slice(index)) {
      const suits = first === second ? ['h'] : ['h', 's'];
      for (const suit of suits) {
        const holes = [`${first}s`, `${second}${suit}`];
        const pair = analyzeHandOdds(holes).find((entry) => entry.id === 'one_pair');
        assert.ok(pair, holes.join(' '));
        if (first !== second) {
          assert.ok(pair.riverPct > pair.nextStreetPct, holes.join(' '));
        }
        handsChecked++;
      }
    }
  }
  assert.equal(handsChecked, 169);

  const offsuitEightSix = analyzeHandOdds(['6s', '8h']).find((entry) => entry.id === 'one_pair');
  assert.ok(offsuitEightSix.riverPct > offsuitEightSix.nextStreetPct);
  assert.equal(offsuitEightSix.riverHits, 89866);
});

test('preflop evaluation can count a pair on an offsuit river that otherwise makes a flush', () => {
  const sixOfSpades = 4 * 4;
  const eightOfHearts = 6 * 4 + 1;
  const board = [0, 4, 28, 48, 6 * 4 + 2]; // 2s 3s 9s As 8d

  assert.equal(evaluateCategory(sixOfSpades, eightOfHearts, ...board), CAT.FLUSH);
  assert.equal(evaluateCategory(sixOfSpades, eightOfHearts, ...board, false), CAT.ONE_PAIR);
});

test('翻牌和转牌实时计算听牌、去重补牌与全牌型成牌概率', () => {
  const flop = analyzeSeatView(seatView(['8s', '7s'], ['Ks', '2s', 'Jd']));
  const flush = findTarget(flop, '同花');
  assert.equal(flush.nextStreetPct.toFixed(1), '19.1');
  assert.ok(flush.riverPct > 30);

  const turn = analyzeSeatView(seatView(['Ah', 'Jh'], ['Kc', '7h', '2h', '4c']));
  assert.equal(turn.draws[0].label, '同花听牌');
  assert.equal(turn.draws[0].outsCount, 9);
  assert.equal(turn.draws[0].riverPct.toFixed(1), '19.6');

  const combo = analyzeSeatView(seatView(['Th', '9h'], ['Qh', 'Js', '4h']));
  assert.equal(combo.combinedDraws.outsCount, 15);
});

test('底池赔率提供精简中文说明，并按本座位可争夺的金额计算', () => {
  const view = seatView(['Ah', 'Jh']);
  view.legalActions.callAmount = 40;
  const odds = analyzeSeatView(view).potOdds;
  assert.equal(odds.callAmount, 40);
  assert.equal(odds.potAfterCall, 160);
  assert.equal(odds.ratioText, '3∶1');
  assert.equal(odds.requiredEquityPct, 25);
  assert.match(odds.explanation, /25\.0%/);

  view.seats[0].totalCommitted = 20;
  view.seats[1].totalCommitted = 100;
  assert.equal(analyzeSeatView(view).potOdds.potAfterCall, 120);

  view.legalActions.callAmount = 0;
  assert.equal(analyzeSeatView(view).potOdds, null);
});

test('翻前 GTO 数据库与本土实战引擎协同输出', () => {
  const view = seatView(['As', 'Ks']);
  const res = analyzeSeatView(view);
  assert.equal(res.gto.matched, true);
  assert.equal(res.gto.source, 'GTO 翻前数据库');
  assert.equal(res.gto.actions.reduce((sum, item) => sum + item.freqPct, 0), 100);
  assert.ok(res.localStrategy.matched);
  assert.ok(res.localStrategy.ruleIds.length > 0);
  assert.ok(res.spotSummary);
});

test('翻后单挑与多人底池均返回 pending 求解器描述符', () => {
  const huFlop = seatView(['Ah', 'Jh'], ['Kc', '7h', '2h']);
  const huRes = analyzeSeatView(huFlop);
  assert.equal(huRes.gto.status, 'pending');
  assert.equal(huRes.gto.canSolvePostflop, true);
  assert.ok(huRes.gto.solverInput?.view);
  assert.ok(huRes.localStrategy.matched);

  const mwFlop = seatView(['Ah', 'Jh'], ['Kc', '7h', '2h'], {
    seats: [
      { seatIndex: 0, nickname: 'P1', stack: 1900, streetBet: 0, totalCommitted: 100, folded: false, holeCards: ['Ah', 'Jh'] },
      { seatIndex: 1, nickname: 'P2', stack: 1900, streetBet: 0, totalCommitted: 100, folded: false, holeCards: null },
      { seatIndex: 2, nickname: 'P3', stack: 1900, streetBet: 0, totalCommitted: 100, folded: false, holeCards: null }
    ]
  });
  const mwRes = analyzeSeatView(mwFlop);
  assert.equal(mwRes.gto.status, 'pending');
  assert.equal(mwRes.gto.canSolvePostflop, true);
  assert.match(mwRes.gto.spotLabel, /3人池/);
});

test('九人教练求解输入保留完整人数与活动标记并遮蔽对手底牌', () => {
  const holes = ['Qc', 'Jh'];
  const board = ['As', 'Kd', '9c'];
  const seats = Array.from({ length: 9 }, (_, seatIndex) => ({
    seatIndex, stack: 1900, streetBet: 0, totalCommitted: 100,
    folded: false, inHand: true, hasCards: true,
    holeCards: seatIndex === 0 ? holes : ['2d', '3s']
  }));
  const view = seatView(holes, board, { seats, config: { maxSeats: 9, bigBlind: 20, smallBlind: 10 } });
  const coach = analyzeSeatView(view);
  assert.equal(coach.gto.activeCount, 9);
  assert.match(coach.gto.spotLabel, /9人池/);
  const snapshot = coach.gto.solverInput.view;
  assert.equal(snapshot.config.maxSeats, 9);
  assert.equal(snapshot.seats.length, 9);
  assert.ok(snapshot.seats.every(seat => seat.inHand && seat.hasCards));
  assert.deepEqual(snapshot.seats[0].holeCards, holes);
  assert.ok(snapshot.seats.slice(1).every(seat => seat.holeCards === null));
  seats[8].inHand = false;
  seats[8].hasCards = false;
  assert.equal(analyzeSeatView(view).gto.activeCount, 8);
});

test('真实开局按小盲位发牌，座位视图包含教练且保留底牌隐私', () => {
  const engine = new PokerEngine({ maxSeats: 6 }, {
    deckFactory: () => stackedDeck(['8s', '7s', 'Ah', 'Jh', 'Qc', 'Qd', 'Ks', '2s', 'Jd'])
  });
  for (const seat of [0, 2, 5]) engine.addPlayer(seat);
  assert.equal(engine.getSeatView(0).coach.available, false);
  assert.ok(engine.startHand().ok);
  const button = engine.getSeatView(0);
  const smallBlind = engine.getSeatView(2);
  assert.deepEqual([button.buttonSeat, button.sbSeat, button.bbSeat], [0, 2, 5]);
  assert.deepEqual(smallBlind.seats[2].holeCards, ['8s', '7s']);
  assert.equal(button.seats[2].holeCards, null);
  assert.equal(smallBlind.seats[5].holeCards, null);
  assert.equal(smallBlind.seats[0].holeCards, null);
  assert.ok(Array.isArray(button.handActions) && button.handActions.length === 2);

  Object.defineProperty(smallBlind.seats[5], 'holeCards', { get() { throw new Error('读取了对手底牌'); } });
  assert.deepEqual(analyzeSeatView(smallBlind), smallBlind.coach);

  for (const [seat, actionType] of [[0, 'call'], [2, 'call'], [5, 'check']]) {
    assert.ok(engine.applyAction(seat, { handId: 1, actionType }).ok);
  }
  const flop = engine.getSeatView(2);
  assert.deepEqual(flop.board, ['Ks', '2s', 'Jd']);
  const flush = findTarget(flop.coach, '同花');
  assert.equal(flush.nextStreetPct.toFixed(1), '19.1');
});

test('荷官简洁命名，快捷加注为五档比例并以本轮总金额验证去重', () => {
  assert.deepEqual(DEALER_AVATARS, [
    { id: 'miku', name: '苍音', accent: '#39c5bb', subtitle: '高级荷官' },
    { id: 'sakura', name: '樱咲', accent: '#f48fb1', subtitle: '贵宾荷官' },
    { id: 'yuki', name: '白雪', accent: '#90caf9', subtitle: '首席荷官' }
  ]);
  const legal = { canRaise: true, callAmount: 20, myStreetBet: 20, minTargetStreetBet: 60, maxTargetStreetBet: 2000 };
  const targets = computeQuickBetTargets(legal, 60, 40);
  assert.deepEqual(targets.map(({ id }) => id), ['third', 'half', 'two_thirds', 'pot', 'allin']);
  assert.deepEqual(targets.map(({ label }) => label), ['1/3 池', '半池', '2/3 池', '满池', '全下']);
  assert.deepEqual(targets.map(({ target }) => target), [70, 80, 90, 120, 2000]);
  assert.deepEqual(computeQuickBetTargets({ ...legal, maxTargetStreetBet: 70 }, 60, 40).map(({ target }) => target), [70]);
  const opening = { canBet: true, minTargetStreetBet: 10, maxTargetStreetBet: 2000 };
  assert.deepEqual(computeQuickBetTargets(opening, 60, 0).map(({ target }) => target), [20, 30, 40, 60, 2000]);
});
