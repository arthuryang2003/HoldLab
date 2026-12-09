'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { analyzeSeatView } = require('../src/engine/coach');
const { PokerEngine } = require('../src/engine/game');
const { stackedDeck } = require('../src/engine/deck');
const { DEALER_AVATARS, computeQuickBetTargets } = require('../src/shared/protocol');

function seatView(holes, board = [], extra = {}) {
  return {
    handId: 1,
    viewerSeat: 0,
    buttonSeat: 0,
    sbSeat: 0,
    bbSeat: 1,
    board,
    pot: 120,
    currentBet: 20,
    config: { bigBlind: 20, startingStack: 2000 },
    seats: [{ seatIndex: 0, holeCards: holes }, { seatIndex: 1, holeCards: null }],
    legalActions: {
      canCall: true, canFold: true, canRaise: true, callAmount: 10,
      minTargetStreetBet: 40, maxTargetStreetBet: 2000, myStreetBet: 10
    },
    ...extra
  };
}

function findTarget(analysis, label) {
  const target = analysis.targets.find((entry) => entry.label === label);
  assert.ok(target, `缺少目标 ${label}`);
  return target;
}

function assertCounts(target, street, hits, total, display) {
  assert.equal(target[`${street}Hits`], hits);
  assert.equal(target[`${street}Total`], total);
  assert.equal(target[`${street}Pct`].toFixed(1), display);
}

test('翻前与翻后单次分析均低于 15ms', () => {
  for (const view of [seatView(['8s', '7s']), seatView(['Ah', 'Jh'], ['Kc', '7h', '2h']),
    seatView(['8s', '8h'], ['8d', '2s', 'Jd'])]) {
    const start = performance.now();
    const result = analyzeSeatView(view);
    const elapsed = performance.now() - start;
    assert.ok(result.available);
    assert.ok(elapsed < 15, `${view.board.length} 张公共牌，耗时 ${elapsed.toFixed(2)}ms`);
  }
});

test('没有自己的底牌时返回空教练，即使对手牌面可见', () => {
  const expected = { available: false, potOdds: null, targets: [], draws: [], strategy: null };
  assert.deepEqual(analyzeSeatView(seatView(null)), expected);
  assert.deepEqual(analyzeSeatView(seatView(['As', 'Ks'], [], { viewerSeat: 1 })), expected);
  assert.deepEqual(analyzeSeatView(seatView(['As', 'Ks'], [], { phase: 'waiting' })), expected);
});

test('87s 翻前精确计算同花和顺子，87o 只有顺子', () => {
  const suited = analyzeSeatView(seatView(['8s', '7s']));
  const flush = findTarget(suited, '黑桃同花');
  assert.equal(flush.nextStreetLabel, '翻牌');
  assertCounts(flush, 'nextStreet', 165, 19600, '0.8');
  assertCounts(flush, 'river', 135597, 2118760, '6.4');
  const straight = findTarget(suited, '底牌参与的顺子');
  assertCounts(straight, 'nextStreet', 256, 19600, '1.3');
  assertCounts(straight, 'river', 195520, 2118760, '9.2');
  assert.deepEqual(suited.draws, []);
  assert.deepEqual(analyzeSeatView(seatView(['8s', '7d'])).targets, [straight]);
});

test('AKs 翻前计入用一张底牌组成的顺子，并精确计算同花', () => {
  const analysis = analyzeSeatView(seatView(['As', 'Ks']));
  const straight = findTarget(analysis, '底牌参与的顺子');
  assertCounts(straight, 'nextStreet', 64, 19600, '0.3');
  assertCounts(straight, 'river', 66800, 2118760, '3.2');
  const flush = findTarget(analysis, '黑桃同花');
  assertCounts(flush, 'nextStreet', 165, 19600, '0.8');
  assertCounts(flush, 'river', 135597, 2118760, '6.4');
});

test('口袋 88 暗三条只计入最佳牌型恰为三条的牌面', () => {
  const holes = ['8s', '8h'];
  const trips = (board) => findTarget(analyzeSeatView(seatView(holes, board)), '恰为暗三条');
  assertCounts(trips([]), 'nextStreet', 2112, 19600, '10.8');
  assertCounts(trips([]), 'river', 247940, 2118760, '11.7');
  assert.equal(trips(['8d', '2s', 'Jd']).achieved, true);
  assert.equal(trips(['8d', '2s', 'Jd', '2h']).achieved, false);
  assert.equal(trips(['8d', '2s', 'Jd', '8c']).achieved, false);
  assert.equal(trips(['8d', '4s', '5s', '6s', '7s']).achieved, false);
  assert.equal(trips(['8d', '4c', '5h', '6s', '7d']).achieved, false);
});

test('87s 在 Ks 2s Jd 上的黑桃同花转牌与河牌组合数', () => {
  const flush = findTarget(analyzeSeatView(seatView(['8s', '7s'], ['Ks', '2s', 'Jd'])), '黑桃同花');
  assert.equal(flush.nextStreetLabel, '转牌');
  assertCounts(flush, 'nextStreet', 9, 47, '19.1');
  assertCounts(flush, 'river', 378, 1081, '35.0');
  assert.deepEqual(flush.outs, ['3s', '4s', '5s', '6s', '9s', 'Ts', 'Js', 'Qs', 'As']);
});

test('红桃同花听牌从翻牌到转牌重算，并列出精确补牌', () => {
  const holes = ['Ah', 'Jh'];
  const board = ['Kc', '7h', '2h'];
  const outs = ['3h', '4h', '5h', '6h', '8h', '9h', 'Th', 'Qh', 'Kh'];
  const [draw] = analyzeSeatView(seatView(holes, board)).draws;
  assert.equal(draw.label, '同花听牌');
  assert.equal(draw.outsCount, 9);
  assert.deepEqual(draw.outs, outs);
  assert.equal(draw.turnPct.toFixed(1), '19.1');
  assert.equal(draw.riverPct.toFixed(1), '35.0');
  const turn = analyzeSeatView(seatView(holes, [...board, '4c']));
  const flush = findTarget(turn, '红桃同花');
  for (const key of ['nextStreetLabel', 'nextStreetPct', 'nextStreetHits', 'nextStreetTotal']) {
    assert.equal(flush[key], null);
  }
  assertCounts(flush, 'river', 9, 46, '19.6');
  assert.deepEqual(flush.outs, outs);
  assert.deepEqual(turn.draws[0].outs, outs);
  assert.equal(turn.draws[0].turnPct, null);
  assert.equal(turn.draws[0].riverPct.toFixed(1), '19.6');
});

test('单张底牌可听同花，顺子可区分两头、卡顺与双卡顺', () => {
  const draws = (holes, board) => analyzeSeatView(seatView(holes, board)).draws;
  const singleHole = draws(['Ah', 'Jd'], ['Kh', '7h', '2h']);
  assert.equal(singleHole[0].outsCount, 9);
  const [openEnded] = draws(['8s', '7d'], ['6h', '5h', 'Kc']);
  assert.equal(openEnded.label, '两头顺听牌');
  assert.deepEqual(openEnded.outs, ['4s', '4h', '4d', '4c', '9s', '9h', '9d', '9c']);
  assert.equal(openEnded.turnPct.toFixed(1), '17.0');
  assert.equal(openEnded.riverPct.toFixed(1), '31.5');
  const [gutshot] = draws(['8s', '7d'], ['6h', '4h', 'Kc']);
  assert.equal(gutshot.label, '卡顺听牌');
  assert.deepEqual(gutshot.outs, ['5s', '5h', '5d', '5c']);
  const [doubleGutshot] = draws(['8s', '7d'], ['Tc', '6h', '4h']);
  assert.equal(doubleGutshot.label, '双卡顺听牌');
  assert.equal(doubleGutshot.outsCount, 8);
});

test('转牌已成花立即更新状态，河牌落空显示未成', () => {
  const holes = ['8s', '7s'];
  const board = ['Ks', '2s', 'Jd'];
  const turn = analyzeSeatView(seatView(holes, [...board, '4s']));
  const achieved = findTarget(turn, '黑桃同花');
  assert.equal(achieved.achieved, true);
  assert.equal(achieved.statusText, '已成黑桃同花');
  assertCounts(achieved, 'river', 46, 46, '100.0');
  assert.deepEqual(turn.draws, []);
  const river = analyzeSeatView(seatView(holes, [...board, '4c', 'Ah']));
  const missed = findTarget(river, '黑桃同花');
  assert.equal(missed.achieved, false);
  assert.equal(missed.statusText, '未成黑桃同花');
  assert.deepEqual(river.draws, []);
});

test('底池赔率提供完整中文说明，并按本座位可争夺的金额计算', () => {
  const view = seatView(['Ah', 'Jh']);
  view.legalActions.callAmount = 40;
  assert.deepEqual(analyzeSeatView(view).potOdds, {
    callAmount: 40, potAfterCall: 160, ratioText: '3∶1', requiredEquityPct: 25,
    requiredEquityDisplay: '25.0%', explanation: '要补 40，跟完底池 160，所需权益 25.0%（底池赔率 3∶1）'
  });
  view.seats[0].totalCommitted = 20;
  view.seats[1].totalCommitted = 100;
  assert.equal(analyzeSeatView(view).potOdds.potAfterCall, 120);
  view.legalActions.callAmount = 0;
  assert.equal(analyzeSeatView(view).potOdds, null);
});

test('翻前按位置和公开行动查表，下注金额 clamp 且总频率为 100%', () => {
  const view = seatView(['As', 'Ks']);
  const open = analyzeSeatView(view).strategy;
  assert.equal(open.source, 'GTO 翻前参考');
  assert.equal(open.matched, true);
  assert.match(open.reason, /BTN 位未加注开池/);
  assert.deepEqual(open.actions, [{ label: '加注到 60', actionType: 'raise', targetStreetBet: 60, freqPct: 100 }]);
  const action = (text) => ({ handId: 1, street: 'preflop', text });
  view.currentBet = 60;
  view.actionLog = [action('玩家2 加注到 60（再投入 40）')];
  view.legalActions.maxTargetStreetBet = 100;
  const againstRaise = analyzeSeatView(view).strategy;
  assert.match(againstRaise.reason, /面对加注/);
  assert.equal(againstRaise.actions[0].targetStreetBet, 100);
  assert.equal(againstRaise.actions.reduce((sum, item) => sum + item.freqPct, 0), 100);
  view.currentBet = 180;
  view.actionLog.push(action('玩家1 加注到 180（再投入 120）'));
  assert.match(analyzeSeatView(view).strategy.reason, /面对 3-Bet/);
  view.actionLog.push(action('玩家2 加注到 400（再投入 340）'));
  assert.equal(analyzeSeatView(view).strategy.matched, false);
  view.actionLog = [];
  view.currentBet = 20;
  view.config.ante = 5;
  assert.equal(analyzeSeatView(view).strategy.matched, false);
});

test('翻后实战提示引用成牌、听牌和跟注门槛', () => {
  const view = seatView(['Ah', 'Jh'], ['Kc', '7h', '2h']);
  view.legalActions.callAmount = 40;
  const strategy = analyzeSeatView(view).strategy;
  assert.equal(strategy.source, '实战提示');
  assert.equal(strategy.matched, false);
  assert.match(strategy.reason, /暂无匹配 GTO 策略，以下为实战提示/);
  assert.match(strategy.reason, /高牌.*同花听牌有 9 张直接补牌.*所需权益 25\.0%/);
  assert.deepEqual(strategy.actions, [{ label: '弃牌', actionType: 'fold', freqPct: 100 }]);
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
  assert.match(button.coach.strategy.reason, /BTN 位未加注开池/);
  assertCounts(findTarget(smallBlind.coach, '黑桃同花'), 'river', 135597, 2118760, '6.4');
  Object.defineProperty(smallBlind.seats[5], 'holeCards', { get() { throw new Error('读取了对手底牌'); } });
  assert.deepEqual(analyzeSeatView(smallBlind), smallBlind.coach);

  for (const [seat, actionType] of [[0, 'call'], [2, 'call'], [5, 'check']]) {
    assert.ok(engine.applyAction(seat, { handId: 1, actionType }).ok);
  }
  const flop = engine.getSeatView(2);
  assert.deepEqual(flop.board, ['Ks', '2s', 'Jd']);
  assertCounts(findTarget(flop.coach, '黑桃同花'), 'river', 378, 1081, '35.0');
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
  assert.deepEqual(targets.map(({ target }) => target), [60, 70, 80, 100, 2000]);
  assert.deepEqual(computeQuickBetTargets({ ...legal, maxTargetStreetBet: 70 }, 60, 40).map(({ target }) => target), [60, 70]);
  const opening = { canBet: true, minTargetStreetBet: 10, maxTargetStreetBet: 2000 };
  assert.deepEqual(computeQuickBetTargets(opening, 60, 0).map(({ target }) => target), [20, 30, 40, 60, 2000]);
});
