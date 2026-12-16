'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../src/shared/protocol');
const { SAMPLE_RAISE_80_VIEW } = require('../src/shared/sampleViews');
const L = require('../src/games/poker/client/logic');

const clone = (o) => JSON.parse(JSON.stringify(o));

test('sample view: my turn, call button reads 跟注 20', () => {
  const s = L.deriveTableState(SAMPLE_RAISE_80_VIEW);
  assert.equal(s.isMyTurn, true);
  assert.equal(s.canAct, true);
  assert.equal(s.turnText, '轮到你行动');
  assert.equal(s.checkCall.text, '跟注 20');
  assert.equal(s.checkCall.actionType, 'call');
  assert.equal(s.fold.enabled, true);
  assert.equal(s.bet.enabled, true);
  assert.equal(s.bet.verb, '加注到');
  assert.equal(s.potText, '底池 60');
  assert.equal(s.phaseLabel, '翻前');
  assert.equal(s.potOddsText, '底池赔率 3∶1 · 所需权益 25.0%');
  assert.deepEqual(s.slider, { min: 60, max: 2000, step: 1, defaultValue: 60 });
  assert.ok(s.quickTargets.length >= 2);
  assert.equal(s.quickTargets[0].target, 70);
  assert.equal(s.quickTargets[s.quickTargets.length - 1].target, 2000);
  assert.equal(s.me.nickname, '好友');
  assert.equal(s.opponents.length, 1);
});

test('quick bet and raise popover targets use 3 BB preflop and pot fractions otherwise', () => {
  const legalActions = {
    canRaise: true,
    minTargetStreetBet: 40,
    maxTargetStreetBet: 400,
    callAmount: 10,
    myStreetBet: 10
  };
  const legacyTargets = [
    { id: 'third', label: '1/3 池', target: 50 },
    { id: 'half', label: '半池', target: 60 },
    { id: 'two_thirds', label: '2/3 池', target: 70 },
    { id: 'pot', label: '满池', target: 100 },
    { id: 'allin', label: '全下', target: 400 }
  ];
  const preflopTargets = [
    { id: 'three_bb', label: '3 大盲', target: 60 },
    ...legacyTargets.slice(2)
  ];
  for (const computeTargets of [protocol.computeQuickBetTargets, L.computeRaisePopoverTargets]) {
    assert.deepEqual(computeTargets(legalActions, 70, 20), legacyTargets);
    assert.deepEqual(computeTargets(legalActions, 70, 20, { phase: 'flop', bigBlind: 20 }), legacyTargets);
    assert.deepEqual(computeTargets(legalActions, 70, 20, { phase: 'preflop', bigBlind: 20 }), preflopTargets);
    assert.deepEqual(computeTargets(legalActions, 70, 20, { phase: 'preflop', bigBlind: 0 }), preflopTargets);
    assert.deepEqual(computeTargets(legalActions, 70, 20, { phase: 'preflop', bigBlind: '25.5' }), [
      { id: 'three_bb', label: '3 大盲', target: 80 },
      ...legacyTargets.slice(1)
    ]);
    assert.deepEqual(computeTargets(legalActions, 70, 20, { phase: 'preflop', bigBlind: 10 }), legacyTargets.slice(1));
    assert.deepEqual(computeTargets({ ...legalActions, maxTargetStreetBet: 60 }, 70, 20, { phase: 'preflop' }), [
      { id: 'allin', label: '全下', target: 60 }
    ]);
  }
});

test('pot odds: pot 120, call 40 -> 3∶1 / 25.0%', () => {
  assert.equal(L.potOddsTextFor(120, 40), '底池赔率 3∶1 · 所需权益 25.0%');
  const v = clone(SAMPLE_RAISE_80_VIEW);
  v.pot = 120;
  v.legalActions.callAmount = 40;
  v.legalActions.potOdds = null; // fallback computed from pot/callAmount
  const s = L.deriveTableState(v);
  assert.equal(s.checkCall.text, '跟注 40');
  assert.equal(s.potOddsText, '底池赔率 3∶1 · 所需权益 25.0%');
  assert.equal(s.potText, '底池 120');
});

test('check option shows 过牌 with no pot odds', () => {
  const v = clone(SAMPLE_RAISE_80_VIEW);
  Object.assign(v.legalActions, { canCheck: true, canCall: false, callAmount: 0, potOdds: null });
  const s = L.deriveTableState(v);
  assert.equal(s.checkCall.text, '过牌');
  assert.equal(s.checkCall.actionType, 'check');
  assert.equal(s.potOddsText, '');
});

test('preview 80 -> 加注到 80 / 再投入 60, slider sync clamps', () => {
  const la = SAMPLE_RAISE_80_VIEW.legalActions;
  const r = L.syncBetTarget(la, '80');
  assert.equal(r.value, 80);
  assert.equal(r.preview.buttonText, '加注到 80');
  assert.equal(r.preview.detailText, '再投入 60');
  assert.equal(r.preview.valid, true);
  assert.equal(L.clampTarget(la, 10), 60);
  assert.equal(L.clampTarget(la, 999999), 2000);
  assert.equal(L.clampTarget(la, ''), 60);
  assert.equal(L.clampTarget(la, 'abc'), 60);
  assert.equal(L.clampTarget(la, 80.9), 80);
  assert.equal(L.syncBetTarget(la, 5000).preview.buttonText, '全下 2000');
  const unitInvalid = protocol.computeBetPreview({ ...la, betUnit: 10 }, 67);
  assert.equal(unitInvalid.valid, false);
  assert.equal(unitInvalid.previewText, '金额须为 10 的整数倍，或全下 2000');
  assert.equal(protocol.computeBetPreview({ ...la, betUnit: 10 }, 2000).valid, true);
  const msg = L.buildActionMessage(SAMPLE_RAISE_80_VIEW, 'raise', 80, 'a-test');
  assert.deepEqual(msg, { type: 'action', handId: 1, actionId: 'a-test', actionType: 'raise', targetStreetBet: 80 });
  const call = L.buildActionMessage(SAMPLE_RAISE_80_VIEW, 'call', 80);
  assert.equal(call.targetStreetBet, undefined);
  assert.match(call.actionId, /^a-/);
});

test('parse invite and reconnect codes', () => {
  const a = L.parseJoinInput(' 192.168.1.5:37890/ab12cd ');
  assert.equal(a.ok, true);
  assert.equal(a.host, '192.168.1.5');
  assert.equal(a.port, 37890);
  assert.equal(a.roomCode, 'AB12CD');
  assert.equal(a.playerToken, null);
  assert.equal(a.isReconnect, false);
  assert.equal(a.wsUrl, 'ws://192.168.1.5:37890');
  assert.equal(a.inviteText, '192.168.1.5:37890/AB12CD');

  const token = '3f2c9a1e-1111-4222-8333-444455556666';
  const code = L.buildReconnectCode('192.168.1.5:37890/AB12CD', token);
  assert.equal(code, `192.168.1.5:37890/AB12CD#${token}`);
  const b = L.parseJoinInput(code);
  assert.equal(b.ok, true);
  assert.equal(b.playerToken, token);
  assert.equal(b.isReconnect, true);
  assert.equal(b.roomCode, 'AB12CD');

  assert.equal(L.parseJoinInput('ws://127.0.0.1:37890/DEMO88').ok, true);
  assert.equal(L.parseJoinInput('').ok, false);
  assert.equal(L.parseJoinInput('192.168.1.5/AB12CD').ok, false);
  assert.equal(L.parseJoinInput('192.168.1.5:99999/AB12CD').ok, false);
  assert.equal(L.buildReconnectCode('', token), '');
});

test('non-acting seat: all buttons disabled', () => {
  const v = clone(SAMPLE_RAISE_80_VIEW);
  v.viewerSeat = 0;
  v.legalActions = null;
  v.seats[1].holeCards = null;
  v.seats[0].holeCards = ['Ah', 'Kd'];
  const s = L.deriveTableState(v);
  assert.equal(s.isMyTurn, false);
  assert.equal(s.canAct, false);
  assert.equal(s.fold.enabled, false);
  assert.equal(s.checkCall.enabled, false);
  assert.equal(s.bet.enabled, false);
  assert.equal(s.actionBarEnabled, false);
  assert.deepEqual(s.quickTargets, []);
  assert.equal(s.slider, null);
  assert.equal(s.turnText, '等待 好友 行动');
});

test('pending action disables buttons until new state', () => {
  const s = L.deriveTableState(SAMPLE_RAISE_80_VIEW, { pending: true });
  assert.equal(s.isMyTurn, true);
  assert.equal(s.fold.enabled, false);
  assert.equal(s.checkCall.enabled, false);
  assert.equal(s.bet.enabled, false);
});

test('seat tags and settlement description', () => {
  const tags = L.describeSeatTags({ isHost: true, connected: false, folded: false, allIn: true });
  assert.deepEqual(tags.map((t) => t.text), ['房主', '断线', '全下']);

  const v = clone(SAMPLE_RAISE_80_VIEW);
  v.phase = 'hand_over';
  v.actingSeat = null;
  v.legalActions = null;
  v.settlement = {
    handId: 1,
    reason: 'showdown',
    pots: [{ amount: 160, eligibleSeats: [0, 1], winners: [1] }],
    payouts: { 1: 160 },
    netChange: { 0: -80, 1: 80 },
    showdown: [
      { seatIndex: 0, holeCards: ['Ah', 'Kd'], handName: '高牌', bestFive: [] },
      { seatIndex: 1, holeCards: ['8s', '7s'], handName: '一对', bestFive: [] }
    ]
  };
  assert.equal(L.turnText(v), '本手结束');
  const d = L.describeSettlement(v);
  assert.equal(d.title, '好友 赢得本手');
  assert.equal(d.reasonText, '摊牌比牌');
  assert.deepEqual(d.pots, ['主池 160 → 好友']);
  assert.equal(d.showdown[1].handName, '一对');
  assert.deepEqual(d.changes.map((c) => c.text), ['-80', '+80']);
  assert.equal(L.describeSettlement(SAMPLE_RAISE_80_VIEW), null);
});

test('waiting phase turn text', () => {
  const v = clone(SAMPLE_RAISE_80_VIEW);
  v.handId = 0;
  v.phase = 'waiting';
  v.actingSeat = null;
  v.legalActions = null;
  assert.equal(L.turnText(v), '等待房主开始一手');
  assert.equal(protocol.PHASE_LABELS.waiting, '等待开局');
});

test('show cards stay above the original plaque when a header clears the narrower cards', () => {
  const plaque = { left: 10, right: 140, top: 70, bottom: 130 };
  const cards = { left: 35, right: 115, top: 15, bottom: 65 };
  const header = { left: 122, right: 230, top: 8, bottom: 42 };
  assert.equal(L.revealShift([plaque, cards], [header], 600, 8), 0);
  assert.equal(L.revealShift([plaque, { ...cards, top: -10 }], [], 600, 8), 18);
});

test('show cards move down only far enough to clear adjacent cards and plaque', () => {
  const plaque = { left: 10, right: 140, top: 200, bottom: 260 };
  const cards = { left: 35, right: 115, top: 145, bottom: 195 };
  const neighbour = [{ left: 100, right: 200, top: 160, bottom: 200 },
    { left: 100, right: 200, top: 100, bottom: 155 }];
  assert.equal(L.revealShift([plaque, cards], neighbour, 600, 8), 63);
});

test('nine seats provide eight different fallback positions', () => {
  const positions = L.getOpponentArcPositions(8);
  assert.equal(positions.length, 8);
  assert.equal(new Set(positions.map(p => p.left + ',' + p.top)).size, 8);
});

test('legacy high-card pot summaries omit the board high card', () => {
  const view = clone(SAMPLE_RAISE_80_VIEW);
  view.settlement = {
    reason: 'showdown',
    pots: [{ potLabel: '底池', amount: 80, winners: [0] }],
    showdown: [{ seatIndex: 0, handName: '高牌', holeCards: ['Qc', 'Jh'],
      bestFive: ['As', 'Kd', 'Qc', 'Jh', '9s'] }]
  };
  assert.match(L.describeSettlement(view).pots[0], /高牌 · 底牌 Q\/J/);
  view.settlement.showdown[0].holeCards = ['2c', '3h'];
  assert.match(L.describeSettlement(view).pots[0], /高牌 · 公共牌/);
});
