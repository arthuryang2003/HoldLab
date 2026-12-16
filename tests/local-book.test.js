'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { PHASES, computePotOdds } = require('../src/shared/protocol');
const { analyzeLocalBookStrategy } = require('../src/games/poker/engine/localBookStrategy');

function makeBaseView(overrides = {}) {
  return {
    roomId: 'test-room',
    config: { smallBlind: 10, bigBlind: 20, startingStack: 2000, maxSeats: 6 },
    handId: 1,
    phase: PHASES.FLOP,
    buttonSeat: 0,
    sbSeat: 1,
    bbSeat: 2,
    actingSeat: 0,
    viewerSeat: 0,
    pot: 120,
    currentBet: 40,
    board: ['Ks', '8h', '3c'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1960,
        streetBet: 0,
        totalCommitted: 40,
        folded: false,
        allIn: false,
        holeCards: ['As', 'Kd'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'Villain',
        stack: 1920,
        streetBet: 40,
        totalCommitted: 80,
        folded: false,
        allIn: false,
        holeCards: null,
        stats: {}
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 40,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 80,
      maxTargetStreetBet: 1960,
      myStreetBet: 0,
      myStack: 1960,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'Villain 小盲 10' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 加注到 40（再投入 40）' },
      { seq: 3, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'Villain 跟注 30' },
      { seq: 4, handId: 1, street: PHASES.FLOP, seatIndex: 1, text: 'Villain 下注 40' }
    ],
    ...overrides
  };
}

test('验收1：对手下注前 80 下注 40 我方跟 40，显示跟前池 120、跟注 40、门槛 25.0%、跟后池 160', () => {
  const view = makeBaseView({
    pot: 120,
    currentBet: 40,
    board: ['Qh', '7s', '2c'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1960,
        streetBet: 0,
        totalCommitted: 40,
        folded: false,
        allIn: false,
        holeCards: ['Ah', 'Kh'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'Villain',
        stack: 1920,
        streetBet: 40,
        totalCommitted: 80,
        folded: false,
        allIn: false,
        holeCards: null,
        stats: {}
      }
    ]
  });

  const res = analyzeLocalBookStrategy(view);
  assert.equal(res.source, '本土实战策略');
  assert.equal(res.matched, true);
  const condText = res.conditions.join(' | ');
  assert.match(condText, /跟前底池 120/);
  assert.match(condText, /需补 40/);
  assert.match(condText, /跟后可争池 160/);
  assert.match(condText, /25\.0%/);
});

test('验收2：转牌 9 张同花听牌面对 70 下注（100 池），河牌 19.6% vs 门槛 29.2% 指出纯直接补牌负 EV', () => {
  const view = makeBaseView({
    phase: PHASES.TURN,
    pot: 170, // 100 before bet + 70 opponent bet
    currentBet: 70,
    board: ['Qs', '7h', '2h', '4d'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1900,
        streetBet: 0,
        totalCommitted: 50,
        folded: false,
        allIn: false,
        holeCards: ['Ah', '9h'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'Villain',
        stack: 1830,
        streetBet: 70,
        totalCommitted: 120,
        folded: false,
        allIn: false,
        holeCards: null,
        stats: {}
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 70,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 140,
      maxTargetStreetBet: 1900,
      myStreetBet: 0,
      myStack: 1900,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 加注到 50（再投入 50）' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'Villain 跟注 50' },
      { seq: 3, handId: 1, street: PHASES.TURN, seatIndex: 1, text: 'Villain 下注 70' }
    ]
  });

  const res = analyzeLocalBookStrategy(view);
  assert.equal(res.matched, true);
  assert.ok(res.ruleIds.includes('TU-04'));
  const condText = res.conditions.join(' | ');
  assert.match(condText, /9 张/);
  assert.match(condText, /19\.6%/);
  assert.match(condText, /29\.2%/);
  assert.match(res.reason, /19\.6%/);
  assert.match(res.reason, /29\.2%/);
  assert.match(res.reason, /负 EV/);
});

test('验收3：翻牌 Q♥J♠4♥ 持 T♥9♥ 面对 2/3 池 C-Bet，识别 15 张去重补牌双听与半诈唬候选', () => {
  const view = makeBaseView({
    phase: PHASES.FLOP,
    buttonSeat: 1,
    sbSeat: 2,
    bbSeat: 0,
    viewerSeat: 0,
    actingSeat: 0,
    pot: 150, // 90 + 60 C-Bet
    currentBet: 60,
    board: ['Qh', 'Js', '4h'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero(BB)',
        stack: 1955,
        streetBet: 0,
        totalCommitted: 45,
        folded: false,
        allIn: false,
        holeCards: ['Th', '9h'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'BTN',
        stack: 1895,
        streetBet: 60,
        totalCommitted: 105,
        folded: false,
        allIn: false,
        holeCards: null,
        stats: {}
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 60,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 120,
      maxTargetStreetBet: 1955,
      myStreetBet: 0,
      myStack: 1955,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'BTN 加注到 45（再投入 45）' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero(BB) 跟注 25' },
      { seq: 3, handId: 1, street: PHASES.FLOP, seatIndex: 1, text: 'BTN 下注 60' }
    ]
  });

  const res = analyzeLocalBookStrategy(view);
  assert.equal(res.matched, true);
  assert.ok(res.ruleIds.includes('FL-02'));
  const condText = res.conditions.join(' | ');
  assert.match(condText, /15 张/);
  assert.match(condText, /同花听牌/);
  assert.match(condText, /两头顺听牌/);
  assert.ok(res.alternatives.some((a) => a.actionType === 'raise'));
  assert.match(res.reason, /半诈唬/);
});

test('验收4：A♠K♦ 在干燥 K♣8♥3♠ 单挑 vs 湿面 K♥Q♥T♠ 面对紧弱 3-Bet 方给出不同档位与建议', () => {
  // Case A: Dry K♣8♥3♠ HU vs loose-passive
  const dryView = makeBaseView({
    phase: PHASES.FLOP,
    pot: 100,
    currentBet: 0,
    board: ['Kc', '8h', '3s'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1950,
        streetBet: 0,
        totalCommitted: 50,
        folded: false,
        allIn: false,
        holeCards: ['As', 'Kd'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'Villain',
        stack: 1950,
        streetBet: 0,
        totalCommitted: 50,
        folded: false,
        allIn: false,
        holeCards: null,
        tag: 'fish',
        stats: { handsPlayed: 40 }
      }
    ],
    legalActions: {
      canFold: false,
      canCheck: true,
      canCall: false,
      callAmount: 0,
      canBet: true,
      canRaise: false,
      minTargetStreetBet: 20,
      maxTargetStreetBet: 1950,
      myStreetBet: 0,
      myStack: 1950,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 加注到 50（再投入 50）' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'Villain 跟注 30' }
    ]
  });

  // Case B: Wet K♥Q♥T♠ 3-Bet pot vs tight-passive ('rock')
  const wet3BetView = makeBaseView({
    phase: PHASES.FLOP,
    pot: 360,
    currentBet: 180,
    board: ['Kh', 'Qh', 'Ts'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1820,
        streetBet: 0,
        totalCommitted: 180,
        folded: false,
        allIn: false,
        holeCards: ['As', 'Kd'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'TightRock',
        stack: 1640,
        streetBet: 180,
        totalCommitted: 360,
        folded: false,
        allIn: false,
        holeCards: null,
        tag: 'rock',
        stats: { handsPlayed: 50 }
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 180,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 360,
      maxTargetStreetBet: 1820,
      myStreetBet: 0,
      myStack: 1820,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 加注到 50（再投入 50）' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'TightRock 加注到 180（再投入 160）' },
      { seq: 3, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 跟注 130' },
      { seq: 4, handId: 1, street: PHASES.FLOP, seatIndex: 1, text: 'TightRock 下注 180' }
    ]
  });

  const resDry = analyzeLocalBookStrategy(dryView);
  const resWet = analyzeLocalBookStrategy(wet3BetView);

  assert.equal(resDry.primaryAction.actionType, 'bet');
  assert.match(resDry.conditions.join(' | '), /强价值|强成牌/);

  assert.ok(resWet.ruleIds.includes('FL-05'));
  assert.match(resWet.conditions.join(' | '), /降档为边缘成牌/);
  assert.equal(resWet.primaryAction.actionType, 'fold');
});

test('验收5：两位 Limp 后 BTN 隔离 vs 无人入池开池，且 BB 可免费过牌时不生成跟注 0', () => {
  // BTN after 2 limps
  const limpIsoView = makeBaseView({
    phase: PHASES.PREFLOP,
    buttonSeat: 0,
    sbSeat: 1,
    bbSeat: 2,
    viewerSeat: 0,
    actingSeat: 0,
    pot: 70,
    currentBet: 20,
    board: [],
    seats: [
      { seatIndex: 0, nickname: 'BTN', stack: 2000, streetBet: 0, totalCommitted: 0, folded: false, allIn: false, holeCards: ['Ah', 'Qd'], stats: {} },
      { seatIndex: 1, nickname: 'SB', stack: 1990, streetBet: 10, totalCommitted: 10, folded: false, allIn: false, holeCards: null, stats: {} },
      { seatIndex: 2, nickname: 'BB', stack: 1980, streetBet: 20, totalCommitted: 20, folded: false, allIn: false, holeCards: null, stats: {} },
      { seatIndex: 3, nickname: 'UTG', stack: 1980, streetBet: 20, totalCommitted: 20, folded: false, allIn: false, holeCards: null, stats: {} },
      { seatIndex: 4, nickname: 'CO', stack: 1980, streetBet: 20, totalCommitted: 20, folded: false, allIn: false, holeCards: null, stats: {} }
    ],
    legalActions: {
      canFold: true, canCheck: false, canCall: true, callAmount: 20,
      canBet: false, canRaise: true, minTargetStreetBet: 40, maxTargetStreetBet: 2000,
      myStreetBet: 0, myStack: 2000, betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'SB 小盲 10' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 2, text: 'BB 大盲 20' },
      { seq: 3, handId: 1, street: PHASES.PREFLOP, seatIndex: 3, text: 'UTG 跟注 20' },
      { seq: 4, handId: 1, street: PHASES.PREFLOP, seatIndex: 4, text: 'CO 跟注 20' }
    ]
  });

  // Unopened BTN
  const unopenedView = {
    ...limpIsoView,
    pot: 30,
    seats: [
      { seatIndex: 0, nickname: 'BTN', stack: 2000, streetBet: 0, totalCommitted: 0, folded: false, allIn: false, holeCards: ['Ah', 'Qd'], stats: {} },
      { seatIndex: 1, nickname: 'SB', stack: 1990, streetBet: 10, totalCommitted: 10, folded: false, allIn: false, holeCards: null, stats: {} },
      { seatIndex: 2, nickname: 'BB', stack: 1980, streetBet: 20, totalCommitted: 20, folded: false, allIn: false, holeCards: null, stats: {} }
    ],
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'SB 小盲 10' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 2, text: 'BB 大盲 20' }
    ]
  };

  // BB free check with weak hand after limps
  const bbCheckView = {
    ...limpIsoView,
    viewerSeat: 2,
    actingSeat: 2,
    seats: limpIsoView.seats.map((s) =>
      s.seatIndex === 2 ? { ...s, holeCards: ['7c', '2d'] } : { ...s, holeCards: null }
    ),
    legalActions: {
      canFold: false, canCheck: true, canCall: false, callAmount: 0,
      canBet: false, canRaise: true, minTargetStreetBet: 40, maxTargetStreetBet: 1980,
      myStreetBet: 20, myStack: 1980, betUnit: 10
    }
  };

  const resIso = analyzeLocalBookStrategy(limpIsoView);
  const resOpen = analyzeLocalBookStrategy(unopenedView);
  const resBb = analyzeLocalBookStrategy(bbCheckView);

  assert.ok(resIso.ruleIds.includes('PF-04'));
  assert.equal(resIso.primaryAction.actionType, 'raise');
  assert.ok(resIso.primaryAction.targetStreetBet > resOpen.primaryAction.targetStreetBet);

  assert.ok(resOpen.ruleIds.includes('PF-01'));
  assert.equal(resOpen.primaryAction.actionType, 'raise');

  assert.equal(resBb.primaryAction.actionType, 'check');
  assert.notEqual(resBb.primaryAction.actionType, 'call');
  assert.ok(!resBb.alternatives.some((a) => a.actionType === 'call' && a.added === 0));
});

test('验收6：当前街已投入 20，推荐加注到 80 时显示「加注到 80（再投入 60）」', () => {
  const view = makeBaseView({
    phase: PHASES.FLOP,
    pot: 55,
    currentBet: 40,
    board: ['As', 'Ks', '4d'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1980,
        streetBet: 20,
        totalCommitted: 40,
        folded: false,
        allIn: false,
        holeCards: ['Ad', 'Ac'], // Set of Aces on dry/wet board
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'Villain',
        stack: 1960,
        streetBet: 40,
        totalCommitted: 60,
        folded: false,
        allIn: false,
        holeCards: null,
        tag: 'station',
        stats: { handsPlayed: 30, facedBetCount: 10, foldedToBetCount: 1 }
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 20,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 60,
      maxTargetStreetBet: 2000,
      myStreetBet: 20,
      myStack: 1980,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 加注到 20（再投入 20）' },
      { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'Villain 跟注 20' },
      { seq: 3, handId: 1, street: PHASES.FLOP, seatIndex: 0, text: 'Hero 下注 20' },
      { seq: 4, handId: 1, street: PHASES.FLOP, seatIndex: 1, text: 'Villain 加注到 40（再投入 40）' }
    ]
  });

  const res = analyzeLocalBookStrategy(view);
  assert.equal(res.matched, true);
  assert.equal(res.primaryAction.actionType, 'raise');
  assert.equal(res.primaryAction.targetStreetBet, 80);
  assert.equal(res.primaryAction.added, 60);
  assert.equal(res.primaryAction.label, '加注到 80（再投入 60）');
});

test('验收7：同一河牌动作，对手弃牌数据 3/4（样本不足按基准）vs 60/80（样本充足按证据调整）', () => {
  const makeRiverView = (faced, folded) =>
    makeBaseView({
      phase: PHASES.RIVER,
      pot: 200,
      currentBet: 0,
      board: ['Kd', '9c', '5s', '2h', '3d'],
      seats: [
        {
          seatIndex: 0,
          nickname: 'Hero',
          stack: 1900,
          streetBet: 0,
          totalCommitted: 100,
          folded: false,
          allIn: false,
          holeCards: ['7s', '6s'], // Air on river
          stats: {}
        },
        {
          seatIndex: 1,
          nickname: 'Villain',
          stack: 1900,
          streetBet: 0,
          totalCommitted: 100,
          folded: false,
          allIn: false,
          holeCards: null,
          stats: { facedBetCount: faced, foldedToBetCount: folded }
        }
      ],
      legalActions: {
        canFold: false, canCheck: true, canCall: false, callAmount: 0,
        canBet: true, canRaise: false, minTargetStreetBet: 20, maxTargetStreetBet: 1900,
        myStreetBet: 0, myStack: 1900, betUnit: 10
      },
      actionLog: [
        { seq: 1, handId: 1, street: PHASES.PREFLOP, seatIndex: 0, text: 'Hero 加注到 50（再投入 50）' },
        { seq: 2, handId: 1, street: PHASES.PREFLOP, seatIndex: 1, text: 'Villain 跟注 50' }
      ]
    });

  const resSmall = analyzeLocalBookStrategy(makeRiverView(4, 3));
  const resLarge = analyzeLocalBookStrategy(makeRiverView(80, 60));

  // Small sample (3/4 < 8): baseline check with air
  assert.equal(resSmall.primaryAction.actionType, 'check');
  assert.match(resSmall.evidence.join(' | '), /样本不足/);

  // Large sample (60/80 >= 8, 75% fold): adjust to bluff bet and cite 60 / 80
  assert.equal(resLarge.primaryAction.actionType, 'bet');
  assert.match(resLarge.evidence.join(' | '), /发生 60 次 \/ 80 次机会/);
});

test('验收8：短全下未重开下注（canRaise: false）不生成再加注', () => {
  const view = makeBaseView({
    phase: PHASES.RIVER,
    pot: 320,
    currentBet: 110,
    board: ['As', 'Ks', '8d', '4c', '2h'],
    seats: [
      {
        seatIndex: 0,
        nickname: 'Hero',
        stack: 1800,
        streetBet: 100,
        totalCommitted: 200,
        folded: false,
        allIn: false,
        holeCards: ['Ad', 'Ac'],
        stats: {}
      },
      {
        seatIndex: 1,
        nickname: 'ShortStack',
        stack: 0,
        streetBet: 110,
        totalCommitted: 210,
        folded: false,
        allIn: true,
        holeCards: null,
        stats: {}
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 10,
      canBet: false,
      canRaise: false, // Short all-in did not reopen betting
      minTargetStreetBet: 0,
      maxTargetStreetBet: 0,
      myStreetBet: 100,
      myStack: 1800,
      betUnit: 10
    },
    actionLog: [
      { seq: 1, handId: 1, street: PHASES.RIVER, seatIndex: 0, text: 'Hero 下注 100' },
      { seq: 2, handId: 1, street: PHASES.RIVER, seatIndex: 1, text: 'ShortStack 跟注 110（全下）' }
    ]
  });

  const res = analyzeLocalBookStrategy(view);
  assert.equal(res.matched, true);
  assert.equal(res.primaryAction.actionType, 'call');
  assert.ok(!res.alternatives.some((a) => a.actionType === 'raise'));
  assert.match(res.limitations.join(' | '), /canRaise: false/);
});
