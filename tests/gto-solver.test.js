'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const protocol = require('../src/shared/protocol');
const {
  ALL_169_HANDS,
  inferSeatPositions,
  solvePreflopGto,
  getPreflopFrequencies
} = require('../src/games/poker/engine/gtoPreflopData');
const {
  solvePostflopGto,
  MULTIWAY_LIMITATIONS
} = require('../src/games/poker/engine/gtoPostflopSolver');

function makePreflopView({
  holeCards = ['Ah', 'Ks'],
  numPlayers = 6,
  viewerSeat = 0,
  buttonSeat = 0,
  sbSeat = 1,
  bbSeat = 2,
  bigBlind = 20,
  currentBet = 20,
  myStreetBet = 0,
  myStack = 2000,
  canCheck = false,
  canCall = true,
  canRaise = true,
  actionLog = []
} = {}) {
  const seats = [];
  for (let i = 0; i < numPlayers; i++) {
    seats.push({
      seatIndex: i,
      folded: false,
      hasCards: true,
      stack: myStack,
      streetBet: i === viewerSeat ? myStreetBet : (i === bbSeat ? bigBlind : 0),
      holeCards: i === viewerSeat ? holeCards : null
    });
  }
  const callAmount = Math.max(0, currentBet - myStreetBet);
  const minRaise = currentBet + bigBlind;
  const maxTarget = myStreetBet + myStack;
  return {
    phase: 'preflop',
    config: { bigBlind, smallBlind: Math.round(bigBlind / 2) },
    buttonSeat,
    sbSeat,
    bbSeat,
    actingSeat: viewerSeat,
    viewerSeat,
    pot: bigBlind * 1.5,
    currentBet,
    seats,
    actionLog,
    legalActions: {
      canFold: true,
      canCheck,
      canCall: canCall && callAmount > 0,
      callAmount,
      canBet: false,
      canRaise: canRaise && myStack > callAmount,
      minTargetStreetBet: canRaise ? Math.min(minRaise, maxTarget) : 0,
      maxTargetStreetBet: canRaise ? maxTarget : 0,
      betUnit: Math.max(1, Math.round(bigBlind / 2)),
      myStreetBet,
      myStack
    }
  };
}

function assertActionsValid(res, legalActions) {
  assert.ok(Array.isArray(res.actions) && res.actions.length > 0, 'actions should be non-empty');
  const sum = res.actions.reduce((acc, a) => acc + a.freqPct, 0);
  assert.equal(sum, 100, `frequencies must sum to 100, got ${sum}`);
  for (const act of res.actions) {
    assert.ok(act.freqPct >= 1, `filtered action must have freqPct >= 1, got ${act.freqPct}`);
    if (act.actionType === 'bet' || act.actionType === 'raise') {
      const preview = protocol.computeBetPreview(legalActions, act.targetStreetBet);
      assert.equal(preview.valid, true, `targetStreetBet ${act.targetStreetBet} must be legal: ${preview.previewText}`);
    }
  }
}

test('Preflop 169-hand database covers all 169 hands with mixed frequencies', () => {
  assert.equal(ALL_169_HANDS.length, 169);
  let mixedCount = 0;
  for (const handKey of ALL_169_HANDS) {
    const [a, b, c] = getPreflopFrequencies(handKey, { scenario: 'open', position: 'BTN' });
    assert.equal(a + b + c, 100, `sum for ${handKey} must be 100`);
    if (a > 0 && a < 100) mixedCount++;
  }
  assert.ok(mixedCount >= 5, `expected fine-grained mixed frequencies across 169 hands, got ${mixedCount}`);
});

test('Preflop GTO: UTG open, BTN open, BB vs BTN, SB vs BB, vs 3-Bet all sum to 100% with legal targets', () => {
  // 1. UTG open
  const utgView = makePreflopView({ holeCards: ['As', 'Kd'], numPlayers: 6, viewerSeat: 3, buttonSeat: 0, sbSeat: 1, bbSeat: 2 });
  const utgRes = solvePreflopGto(utgView);
  assert.equal(utgRes.matched, true);
  assert.equal(utgRes.source, 'GTO 翻前数据库');
  assertActionsValid(utgRes, utgView.legalActions);
  assert.equal(utgRes.actions[0].actionType, 'raise');

  // 2. BTN open with marginal hand
  const btnView = makePreflopView({ holeCards: ['9s', '8s'], numPlayers: 6, viewerSeat: 0, buttonSeat: 0, sbSeat: 1, bbSeat: 2 });
  const btnRes = solvePreflopGto(btnView);
  assert.equal(btnRes.matched, true);
  assertActionsValid(btnRes, btnView.legalActions);

  // 3. BB vs BTN open
  const bbVsBtnView = makePreflopView({
    holeCards: ['Ah', '5h'],
    numPlayers: 6,
    viewerSeat: 2,
    buttonSeat: 0,
    sbSeat: 1,
    bbSeat: 2,
    currentBet: 50,
    myStreetBet: 20,
    actionLog: [{ phase: 'preflop', seatIndex: 0, actionType: 'raise', targetStreetBet: 50 }]
  });
  const bbRes = solvePreflopGto(bbVsBtnView);
  assert.equal(bbRes.matched, true);
  assert.match(bbRes.spotLabel, /BB 面对 BTN/);
  assertActionsValid(bbRes, bbVsBtnView.legalActions);

  // 4. SB vs BB (2-player heads-up)
  const sbHuView = makePreflopView({
    holeCards: ['Ks', '9s'],
    numPlayers: 2,
    viewerSeat: 0,
    buttonSeat: 0,
    sbSeat: 0,
    bbSeat: 1,
    currentBet: 20,
    myStreetBet: 10
  });
  const sbRes = solvePreflopGto(sbHuView);
  assert.equal(sbRes.matched, true);
  assertActionsValid(sbRes, sbHuView.legalActions);

  // 5. vs 3-Bet
  const vs3bView = makePreflopView({
    holeCards: ['Qc', 'Qd'],
    numPlayers: 6,
    viewerSeat: 0,
    buttonSeat: 0,
    sbSeat: 1,
    bbSeat: 2,
    currentBet: 180,
    myStreetBet: 50,
    actionLog: [
      { phase: 'preflop', seatIndex: 0, actionType: 'raise', targetStreetBet: 50 },
      { phase: 'preflop', seatIndex: 2, actionType: 'raise', targetStreetBet: 180 }
    ]
  });
  const vs3bRes = solvePreflopGto(vs3bView);
  assert.equal(vs3bRes.matched, true);
  assert.match(vs3bRes.spotLabel, /3-Bet/);
  assertActionsValid(vs3bRes, vs3bView.legalActions);

  // 6. Short stack cannot raise -> graceful fallback
  const shortView = makePreflopView({
    holeCards: ['Ad', 'Qd'],
    numPlayers: 6,
    viewerSeat: 2,
    currentBet: 100,
    myStreetBet: 20,
    myStack: 80,
    canRaise: false
  });
  const shortRes = solvePreflopGto(shortView);
  assert.equal(shortRes.matched, true);
  assertActionsValid(shortRes, shortView.legalActions);
});

function makePostflopView({
  phase = 'river',
  board = ['As', 'Ks', '7s', '2d', '4c'],
  heroCards = ['Qs', 'Js'],
  pot = 200,
  currentBet = 0,
  myStreetBet = 0,
  heroStack = 1800,
  villStack = 1800,
  numActive = 2
} = {}) {
  const seats = [];
  for (let i = 0; i < numActive; i++) {
    seats.push({
      seatIndex: i,
      folded: false,
      hasCards: true,
      stack: i === 0 ? heroStack : villStack,
      streetBet: i === 0 ? myStreetBet : currentBet,
      holeCards: i === 0 ? heroCards : null
    });
  }
  const callAmount = Math.max(0, currentBet - myStreetBet);
  const canCheck = callAmount === 0;
  const maxTarget = myStreetBet + heroStack;
  const minTarget = canCheck ? Math.min(20, maxTarget) : Math.min(currentBet + Math.max(20, callAmount), maxTarget);

  return {
    phase,
    config: { bigBlind: 20, smallBlind: 10 },
    buttonSeat: 0,
    sbSeat: 0,
    bbSeat: 1,
    actingSeat: 0,
    viewerSeat: 0,
    pot,
    currentBet,
    board,
    seats,
    actionLog: [{ phase: 'preflop', seatIndex: 0, actionType: 'raise', targetStreetBet: 50 }],
    legalActions: {
      canFold: true,
      canCheck,
      canCall: !canCheck,
      callAmount,
      canBet: canCheck && heroStack > 0,
      canRaise: !canCheck && heroStack > callAmount,
      minTargetStreetBet: minTarget,
      maxTargetStreetBet: maxTarget,
      betUnit: 10,
      myStreetBet,
      myStack: heroStack
    }
  };
}

test('Postflop DCFR+ River: nut flush value bets at high frequency, air folds vs large bet', () => {
  // Nut flush (As Qs on Ks 7s 2s 4d 9c)
  const nutView = makePostflopView({
    phase: 'river',
    board: ['Ks', '7s', '2s', '4d', '9c'],
    heroCards: ['As', 'Qs'],
    pot: 200,
    currentBet: 0
  });
  const nutRes = solvePostflopGto(nutView);
  assert.equal(nutRes.matched, true);
  assert.ok(nutRes.solveMs < 1500, `River solveMs ${nutRes.solveMs}ms should be < 1500ms`);
  assertActionsValid(nutRes, nutView.legalActions);
  const betFreq = nutRes.actions
    .filter((a) => a.actionType === 'bet')
    .reduce((s, a) => s + a.freqPct, 0);
  assert.ok(betFreq >= 60, `Nut flush should value bet at high frequency, got ${betFreq}%`);

  // Pure air (6c 5d on As Kh Qs Jd 9c) facing pot-sized bet
  const airView = makePostflopView({
    phase: 'river',
    board: ['As', 'Kh', 'Qs', 'Jd', '9c'],
    heroCards: ['6c', '5d'],
    pot: 400,
    currentBet: 200,
    myStreetBet: 0
  });
  const airRes = solvePostflopGto(airView);
  assert.equal(airRes.matched, true);
  assert.ok(airRes.solveMs < 1500, `River air solveMs ${airRes.solveMs}ms should be < 1500ms`);
  assertActionsValid(airRes, airView.legalActions);
  const foldAct = airRes.actions.find((a) => a.actionType === 'fold');
  assert.ok(foldAct && foldAct.freqPct >= 65, `Pure air facing pot bet should fold >= 65%, got ${foldAct?.freqPct}%`);
});

test('Postflop DCFR+ Turn and Flop complete within 1.5s and top set value bets heavily', () => {
  // Flop top set (Ah Ad on As 7c 2d)
  const flopView = makePostflopView({
    phase: 'flop',
    board: ['As', '7c', '2d'],
    heroCards: ['Ah', 'Ad'],
    pot: 120,
    currentBet: 0
  });
  const flopRes = solvePostflopGto(flopView);
  assert.equal(flopRes.matched, true);
  assert.ok(flopRes.solveMs < 1500, `Flop solveMs ${flopRes.solveMs}ms should be < 1500ms`);
  assertActionsValid(flopRes, flopView.legalActions);
  const flopBetFreq = flopRes.actions
    .filter((a) => a.actionType === 'bet')
    .reduce((s, a) => s + a.freqPct, 0);
  assert.ok(flopBetFreq >= 55, `Top set on flop should value bet heavily, got ${flopBetFreq}%`);

  // Turn facing bet with strong two pair
  const turnView = makePostflopView({
    phase: 'turn',
    board: ['Ks', 'Qc', '7d', '2h'],
    heroCards: ['Kd', 'Qh'],
    pot: 240,
    currentBet: 80,
    myStreetBet: 0
  });
  const turnRes = solvePostflopGto(turnView);
  assert.equal(turnRes.matched, true);
  assert.ok(turnRes.solveMs < 1500, `Turn solveMs ${turnRes.solveMs}ms should be < 1500ms`);
  assertActionsValid(turnRes, turnView.legalActions);
  const turnFoldFreq = turnRes.actions.find((a) => a.actionType === 'fold')?.freqPct || 0;
  assert.ok(turnFoldFreq <= 15, `Top two pair should rarely fold on turn, got ${turnFoldFreq}%`);
});

test('Postflop multi-way pot (3+ players) solves with multiway DCFR+ within 1.5s', () => {
  const mwFlop = makePostflopView({
    phase: 'flop',
    board: ['As', '7c', '2d'],
    heroCards: ['Ah', 'Kd'],
    numActive: 3
  });
  const res3 = solvePostflopGto(mwFlop);
  assert.equal(res3.matched, true);
  assert.equal(res3.multiway, true);
  assert.equal(res3.activeCount, 3);
  assert.match(res3.spotLabel, /3人池/);
  assert.ok(res3.solveMs < 1500, `3-way flop solveMs ${res3.solveMs}ms should be < 1500ms`);
  assertActionsValid(res3, mwFlop.legalActions);

  const mwRiverAir = makePostflopView({
    phase: 'river',
    board: ['Ks', 'Qc', '7d', '2h', '9s'],
    heroCards: ['4c', '3d'],
    pot: 300,
    currentBet: 150,
    myStreetBet: 0,
    numActive: 4
  });
  const res4 = solvePostflopGto(mwRiverAir);
  assert.equal(res4.matched, true);
  assert.equal(res4.activeCount, 4);
  assertActionsValid(res4, mwRiverAir.legalActions);
  const foldFreq = res4.actions.find((a) => a.actionType === 'fold')?.freqPct || 0;
  assert.ok(foldFreq >= 50, `Air facing river bet in 4-way pot should fold >= 50%, got ${foldFreq}%`);

  // 8-player full-ring postflop pot
  const mw8Flop = makePostflopView({
    phase: 'flop',
    board: ['As', 'Ks', '2d'],
    heroCards: ['Ah', 'Ad'],
    pot: 400,
    currentBet: 0,
    numActive: 8
  });
  const res8 = solvePostflopGto(mw8Flop);
  assert.equal(res8.matched, true);
  assert.equal(res8.activeCount, 8);
  assert.match(res8.spotLabel, /8人池/);
  assert.ok(res8.solveMs < 1500, `8-way flop solveMs ${res8.solveMs}ms should be < 1500ms`);
  assertActionsValid(res8, mw8Flop.legalActions);
});

test('Nine-handed preflop keeps all positions and counts folded seats for position', () => {
  const view = makePreflopView({ numPlayers: 9, viewerSeat: 5, holeCards: ['Qc', 'Jh'] });
  view.seats[3].folded = true;
  view.seats[3].hasCards = false;
  const positions = inferSeatPositions(view);
  assert.equal(new Set(positions.values()).size, 9);
  assert.equal(positions.get(5), 'UTG+2');
  assert.equal(positions.get(8), 'CO');
  const result = solvePreflopGto(view);
  assert.match(result.spotLabel, /UTG\+2/);
  assert.equal(result.tableCount, 9);
  assert.equal(result.activeCount, 8);
  assertActionsValid(result, view.legalActions);
  const frequencies = {};
  for (const position of ['UTG+1', 'UTG+2', 'LJ']) {
    frequencies[position] = ALL_169_HANDS.map(hand => getPreflopFrequencies(hand, { scenario: 'open', position }));
  }
  assert.notDeepEqual(frequencies['UTG+2'], frequencies['UTG+1']);
  assert.notDeepEqual(frequencies['UTG+2'], frequencies.LJ);
});

test('Nine-handed postflop uses eight opponents and can simulate a nine-player pool from heads-up', () => {
  const options = { phase: 'flop', board: ['As', 'Kd', '9c'], heroCards: ['Qc', 'Jh'] };
  const nine = makePostflopView({ ...options, numActive: 9 });
  const real = solvePostflopGto(nine);
  assert.equal(real.activeCount, 9);
  assert.equal(real.simulated, false);
  assert.match(real.spotLabel, /9人池/);
  assertActionsValid(real, nine.legalActions);
  nine.seats[8].inHand = false;
  assert.equal(solvePostflopGto(nine).activeCount, 8);
  const headsUp = makePostflopView(options);
  const simulated = solvePostflopGto({ view: headsUp, simulatedPlayerCount: 9 });
  assert.equal(simulated.activeCount, 9);
  assert.equal(simulated.simulated, true);
  assert.match(simulated.spotLabel, /试算.*9人池/);
  assertActionsValid(simulated, headsUp.legalActions);
  for (const invalid of [1, 10, 2.5, '9']) {
    const result = solvePostflopGto({ view: headsUp, simulatedPlayerCount: invalid });
    assert.equal(result.activeCount, 2);
    assert.equal(result.simulated, false);
  }
});

test('gtoWorker.js runs in worker_threads and returns DCFR+ solution', async () => {
  const workerPath = path.join(__dirname, '..', 'src', 'games', 'poker', 'engine', 'gtoWorker.js');
  const view = makePostflopView({
    phase: 'river',
    board: ['Ks', '7s', '2s', '4d', '9c'],
    heroCards: ['As', 'Qs']
  });

  const response = await new Promise((resolve, reject) => {
    const worker = new Worker(workerPath);
    worker.on('message', (msg) => {
      worker.terminate();
      resolve(msg);
    });
    worker.on('error', (err) => {
      worker.terminate();
      reject(err);
    });
    worker.postMessage({ id: 'req-1', input: { view, simulatedPlayerCount: 9 } });
  });

  assert.equal(response.id, 'req-1');
  assert.equal(response.ok, true);
  assert.equal(response.result.matched, true);
  assert.equal(response.result.simulated, true);
  assert.equal(response.result.activeCount, 9);
  assertActionsValid(response.result, view.legalActions);
});
