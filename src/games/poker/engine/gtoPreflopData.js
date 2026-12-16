'use strict';

const protocol = require('../../../shared/protocol');

const RANKS_DESC = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'];
const RANK_VAL = {
  A: 14, K: 13, Q: 12, J: 11, T: 10,
  '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2
};

const ALL_POSITIONS = ['UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
const POSITION_ZH = {
  UTG: '枪口位 (UTG)',
  'UTG+1': '枪口+1 (UTG+1)',
  'UTG+2': '枪口+2 (UTG+2)',
  LJ: '劫持前位 (LJ)',
  HJ: '劫持位 (HJ)',
  CO: '关煞位 (CO)',
  BTN: '庄位 (BTN)',
  SB: '小盲位 (SB)',
  BB: '大盲位 (BB)'
};

const POSITION_TIGHTNESS = {
  UTG: 1.0,
  'UTG+1': 0.92,
  'UTG+2': 0.88,
  LJ: 0.84,
  HJ: 0.74,
  CO: 0.60,
  BTN: 0.36,
  SB: 0.44,
  BB: 0.50
};

/**
 * Generates all 169 canonical starting hand keys: AA, AKs, AKo, ... 22.
 */
function buildAll169Hands() {
  const hands = [];
  for (let i = 0; i < RANKS_DESC.length; i++) {
    for (let j = i; j < RANKS_DESC.length; j++) {
      const r1 = RANKS_DESC[i];
      const r2 = RANKS_DESC[j];
      if (i === j) hands.push(r1 + r2);
      else {
        hands.push(r1 + r2 + 's');
        hands.push(r1 + r2 + 'o');
      }
    }
  }
  return hands;
}

const ALL_169_HANDS = Object.freeze(buildAll169Hands());

/**
 * Converts two hole cards like ['Ah', 'Kd'] or ['Ts', 'Td'] into canonical key ('AKo', 'TT').
 */
function canonicalHandKey(holeCards) {
  if (!Array.isArray(holeCards) || holeCards.length < 2) return null;
  const c1 = String(holeCards[0] || '');
  const c2 = String(holeCards[1] || '');
  if (c1.length < 2 || c2.length < 2) return null;
  const r1 = c1[0].toUpperCase();
  const r2 = c2[0].toUpperCase();
  const s1 = c1[1].toLowerCase();
  const s2 = c2[1].toLowerCase();
  const v1 = RANK_VAL[r1];
  const v2 = RANK_VAL[r2];
  if (!v1 || !v2) return null;
  if (v1 === v2) return r1 + r2;
  const hi = v1 > v2 ? r1 : r2;
  const lo = v1 > v2 ? r2 : r1;
  return hi + lo + (s1 === s2 ? 's' : 'o');
}

/**
 * Computes rich 169-hand features and fine-grained 100BB strength/playability metrics.
 */
function analyzeHandKey(handKey) {
  const r1 = handKey[0];
  const r2 = handKey[1];
  const isPair = handKey.length === 2;
  const isSuited = !isPair && handKey[2] === 's';
  const hi = RANK_VAL[r1];
  const lo = RANK_VAL[r2];
  const gap = isPair ? -1 : hi - lo - 1;
  const isBroadway = hi >= 10 && lo >= 10;
  const isAx = hi === 14 && !isPair;
  const isKx = hi === 13 && !isPair;
  const isWheelAx = isAx && lo <= 5;
  const isSuitedConnector = isSuited && gap === 0 && lo >= 4;
  const isSuitedOneGap = isSuited && gap === 1 && lo >= 5;

  // Base Chen-like + GTO playability score on 0..100 scale
  let score = 0;
  if (isPair) {
    // 22 -> ~42, 77 -> ~60, TT -> ~76, QQ -> ~88, AA -> 100
    score = 38 + (hi - 2) * 4.8 + (hi >= 11 ? 4 : 0);
  } else {
    // High card contribution
    const hiPts = hi === 14 ? 32 : hi === 13 ? 25 : hi === 12 ? 20 : hi === 11 ? 16 : hi * 1.3;
    const loPts = lo * 1.45;
    const suitedBonus = isSuited ? 11.5 : 0;
    const gapPenalty = gap === 0 ? 3 : gap === 1 ? 0 : gap === 2 ? -4 : -Math.min(14, gap * 2.8);
    const broadwayBonus = isBroadway ? 7 : 0;
    const wheelBonus = isWheelAx && isSuited ? 6.5 : 0;
    const connectorBonus = isSuitedConnector ? 5.5 : isSuitedOneGap ? 2.5 : 0;
    score = hiPts + loPts + suitedBonus + gapPenalty + broadwayBonus + wheelBonus + connectorBonus;
  }
  score = Math.max(5, Math.min(100, score));

  // Polarity / 3-bet & 4-bet blocker bonus (A5s-A2s, K9s, Q9s, suited connectors)
  let threeBetBluffBonus = 0;
  if (isWheelAx && isSuited) threeBetBluffBonus = 13 - (5 - lo) * 1.5; // A5s highest
  else if (isSuited && hi === 13 && lo >= 7 && lo <= 9) threeBetBluffBonus = 7;
  else if (isSuitedConnector && lo >= 5 && lo <= 9) threeBetBluffBonus = 6.5;
  else if (isAx && !isSuited && lo >= 10) threeBetBluffBonus = 4;

  // Tier classification (S / A+ / A / B+ / B / C / D / E / F)
  let tier = 'F';
  if (score >= 88) tier = 'S';
  else if (score >= 78) tier = 'A+';
  else if (score >= 69) tier = 'A';
  else if (score >= 60) tier = 'B+';
  else if (score >= 52) tier = 'B';
  else if (score >= 44) tier = 'C';
  else if (score >= 36) tier = 'D';
  else if (score >= 28) tier = 'E';

  return {
    handKey,
    hi,
    lo,
    isPair,
    isSuited,
    gap,
    isBroadway,
    isAx,
    isKx,
    isWheelAx,
    isSuitedConnector,
    isSuitedOneGap,
    score,
    threeBetBluffBonus,
    tier
  };
}

const HAND_CATALOG = Object.freeze(
  ALL_169_HANDS.reduce((acc, key) => {
    acc[key] = Object.freeze(analyzeHandKey(key));
    return acc;
  }, {})
);

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function roundToStep(pct, step = 5) {
  return Math.round(pct / step) * step;
}

/**
 * Normalizes [a, b, c] to integer percentages summing to 100.
 */
function normalizeTriplet(a, b, c) {
  const raw = [Math.max(0, a), Math.max(0, b), Math.max(0, c)];
  const total = raw[0] + raw[1] + raw[2];
  if (total <= 0) return [0, 0, 100];
  const scaled = raw.map((x) => (x / total) * 100);
  const floored = scaled.map((x) => Math.floor(x));
  let rem = 100 - (floored[0] + floored[1] + floored[2]);
  const order = [0, 1, 2].sort((i, j) => (scaled[j] - floored[j]) - (scaled[i] - floored[i]));
  for (let k = 0; k < rem; k++) floored[order[k]] += 1;
  return floored;
}

/**
 * Smooth logistic curve returning 0..100 for value around threshold.
 */
function smoothFreq(val, threshold, width = 7) {
  const z = (val - threshold) / Math.max(1, width);
  const p = 1 / (1 + Math.exp(-z));
  return clamp(roundToStep(p * 100, 5), 0, 100);
}

/**
 * Computes deterministic 100BB GTO frequencies [aggressPct, callPct, foldPct]
 * for any of the 169 hands, position, and scenario.
 */
function getPreflopFrequencies(handKey, options = {}) {
  const feat = HAND_CATALOG[handKey];
  if (!feat) return [0, 0, 100];

  const scenario = options.scenario || 'open';
  const position = ALL_POSITIONS.includes(options.position) ? options.position : 'BTN';
  const openerPosition = ALL_POSITIONS.includes(options.openerPosition) ? options.openerPosition : 'CO';
  const threeBettorPosition = ALL_POSITIONS.includes(options.threeBettorPosition) ? options.threeBettorPosition : 'BTN';

  if (scenario === 'open') {
    const thresholds = {
      UTG: 62.5,
      'UTG+1': 59.5,
      'UTG+2': 58.0,
      LJ: 56.5,
      HJ: 53.0,
      CO: 48.0,
      BTN: 37.0,
      SB: 39.0
    };
    const thr = thresholds[position] ?? 48.0;
    // Slight adjustment: suited wheel Ax & suited connectors open more often than raw offsuit junk
    let effScore = feat.score;
    if (feat.isWheelAx && feat.isSuited) effScore += 4.5;
    if (feat.isSuitedConnector && feat.lo >= 5) effScore += 3.0;
    if (!feat.isPair && !feat.isSuited && feat.hi <= 12 && feat.lo <= 8) effScore -= 5.0;

    let openPct = 0;
    if (effScore >= thr + 8) openPct = 100;
    else if (effScore <= thr - 9) openPct = 0;
    else openPct = smoothFreq(effScore, thr, 3.2);

    // Ensure premium hands are always 100% open
    if (feat.tier === 'S' || feat.tier === 'A+') openPct = 100;
    return [openPct, 0, 100 - openPct];
  }

  if (scenario === 'blindVsBlind') {
    if (position === 'SB') {
      // SB vs BB: mix raise (open), limp (call), fold
      let eff = feat.score + (feat.isSuited ? 2.5 : 0);
      if (feat.tier === 'S' || feat.tier === 'A+') return [100, 0, 0];
      if (eff >= 60) {
        const r = smoothFreq(eff, 58, 4);
        return normalizeTriplet(r, Math.max(0, 100 - r), 0);
      }
      if (eff >= 42) {
        // Mixed raise / limp / fold zone
        const raisePct = clamp(roundToStep((eff - 38) * 2.2, 5), 10, 65);
        const limpPct = clamp(roundToStep(55 - Math.abs(eff - 49) * 2.5, 5), 15, 55);
        const foldPct = Math.max(0, 100 - raisePct - limpPct);
        return normalizeTriplet(raisePct, limpPct, foldPct);
      }
      if (eff >= 31) {
        const limpPct = smoothFreq(eff, 34, 3.5);
        const raisePct = feat.threeBetBluffBonus > 5 ? 15 : 0;
        const foldPct = Math.max(0, 100 - raisePct - limpPct);
        return normalizeTriplet(raisePct, limpPct, foldPct);
      }
      return [0, 0, 100];
    }
    // BB vs SB open: wide defend (3-bet + call + fold)
    const threeBetScore = feat.score + feat.threeBetBluffBonus * 1.1;
    let tbPct = 0;
    if (feat.score >= 76) tbPct = smoothFreq(feat.score, 72, 4);
    else if (feat.threeBetBluffBonus >= 5 && feat.score >= 42) tbPct = clamp(roundToStep((feat.threeBetBluffBonus + feat.score - 45) * 2.4, 5), 10, 55);

    const defendTotal = feat.score >= 52 ? 100 : smoothFreq(feat.score + (feat.isSuited ? 4 : 0), 31, 4.5);
    const raisePct = Math.min(tbPct, defendTotal);
    const callPct = Math.max(0, defendTotal - raisePct);
    const foldPct = Math.max(0, 100 - raisePct - callPct);
    return normalizeTriplet(raisePct, callPct, foldPct);
  }

  if (scenario === 'vsOpen') {
    const openerTight = POSITION_TIGHTNESS[openerPosition] ?? 0.6;
    const isBB = position === 'BB';
    const isSB = position === 'SB';
    // Base defend threshold shifts with opener tightness
    const baseDefend = 36 + openerTight * 24; // ~44 vs BTN, ~60 vs UTG
    const bbDiscount = isBB ? 10.5 : isSB ? -2.0 : 0;
    const defendThr = baseDefend - bbDiscount;

    // Value 3-bet threshold
    const val3bThr = 69 + openerTight * 11; // ~73 vs BTN, ~80 vs UTG
    let threeBetPct = 0;
    if (feat.score >= val3bThr) {
      threeBetPct = smoothFreq(feat.score, val3bThr, 3.5);
      // AA/KK almost always 3-bet; QQ/AKs high 3-bet
      if (feat.handKey === 'AA' || feat.handKey === 'KK') threeBetPct = 100;
    } else if (feat.threeBetBluffBonus >= 5.5 && feat.score >= defendThr - 4) {
      // Polarized / blocker 3-bet bluffs (A5s, A4s, K9s, 76s, etc.)
      threeBetPct = clamp(roundToStep((feat.threeBetBluffBonus - 3) * 5.5, 5), 10, 55);
    }

    // Total continue %
    let effPlay = feat.score + (feat.isSuited ? 3.5 : -1.5) + (feat.isPair ? 3 : 0);
    let continuePct = smoothFreq(effPlay, defendThr, 4.0);
    if (feat.tier === 'S' || feat.tier === 'A+') continuePct = 100;

    // SB plays mostly 3-bet or fold vs open
    if (isSB && continuePct > 0 && threeBetPct < continuePct) {
      const shift = Math.round((continuePct - threeBetPct) * 0.45);
      threeBetPct = Math.min(continuePct, threeBetPct + shift);
    }

    threeBetPct = Math.min(threeBetPct, continuePct);
    const callPct = Math.max(0, continuePct - threeBetPct);
    const foldPct = Math.max(0, 100 - threeBetPct - callPct);
    return normalizeTriplet(threeBetPct, callPct, foldPct);
  }

  if (scenario === 'vs3Bet') {
    const heroTight = POSITION_TIGHTNESS[position] ?? 0.6;
    const villTight = POSITION_TIGHTNESS[threeBettorPosition] ?? 0.5;
    const pressure = (heroTight * 0.5 + villTight * 0.5); // 0.4..0.95

    const fourBetValThr = 80 + pressure * 8; // ~83..88
    const continueThr = 53 + pressure * 14; // ~58..66

    let fourBetPct = 0;
    if (feat.handKey === 'AA' || feat.handKey === 'KK') fourBetPct = 95;
    else if (feat.handKey === 'AKs') fourBetPct = 75;
    else if (feat.handKey === 'QQ' || feat.handKey === 'AKo') fourBetPct = clamp(roundToStep(70 - pressure * 20, 5), 35, 70);
    else if (feat.score >= fourBetValThr) fourBetPct = smoothFreq(feat.score, fourBetValThr, 3.0);
    else if (feat.isWheelAx && feat.isSuited && feat.score >= 52) {
      // A5s/A4s 4-bet bluff
      fourBetPct = feat.handKey === 'A5s' ? 35 : 20;
    }

    let eff = feat.score + (feat.isSuited ? 4 : -3) + (feat.isPair && feat.hi >= 7 ? 4 : 0);
    let continuePct = smoothFreq(eff, continueThr, 3.8);
    if (feat.tier === 'S') continuePct = 100;
    if (fourBetPct > continuePct) continuePct = fourBetPct;

    const callPct = Math.max(0, continuePct - fourBetPct);
    const foldPct = Math.max(0, 100 - continuePct);
    return normalizeTriplet(fourBetPct, callPct, foldPct);
  }

  return [0, 0, 100];
}

/**
 * Infers table positions for active seats in the current hand (2-9 players).
 */
function inferSeatPositions(view) {
  const seats = Array.isArray(view?.seats) ? view.seats : [];
  const pool = seats.filter((s) => s && s.inHand !== false);
  const n = pool.length;
  const map = new Map();
  if (n < 2) return map;

  const btnSeat = view.buttonSeat;
  const sbSeat = view.sbSeat;
  const bbSeat = view.bbSeat;

  if (n === 2) {
    const sb = pool.find((s) => s.seatIndex === sbSeat) || pool.find((s) => s.seatIndex === btnSeat) || pool[0];
    const bb = pool.find((s) => s.seatIndex === bbSeat) || pool.find((s) => s.seatIndex !== sb.seatIndex);
    if (sb) map.set(sb.seatIndex, 'SB');
    if (bb) map.set(bb.seatIndex, 'BB');
    return map;
  }

  // Order clockwise from button
  const ordered = pool.slice().sort((a, b) => a.seatIndex - b.seatIndex);
  const btnIdx = Math.max(0, ordered.findIndex((s) => s.seatIndex === btnSeat));
  const rotated = [];
  for (let i = 0; i < n; i++) rotated.push(ordered[(btnIdx + i) % n]);

  // rotated[0] = BTN, rotated[1] = SB, rotated[2] = BB, rotated[3..] = UTG..CO
  const roleByCount = {
    3: ['BTN', 'SB', 'BB'],
    4: ['BTN', 'SB', 'BB', 'CO'],
    5: ['BTN', 'SB', 'BB', 'HJ', 'CO'],
    6: ['BTN', 'SB', 'BB', 'LJ', 'HJ', 'CO'],
    7: ['BTN', 'SB', 'BB', 'UTG', 'LJ', 'HJ', 'CO'],
    8: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'LJ', 'HJ', 'CO'],
    9: ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO']
  };
  const roles = roleByCount[n] || [];
  for (let i = 0; i < rotated.length && i < roles.length; i++) {
    map.set(rotated[i].seatIndex, roles[i]);
  }
  return map;
}

/**
 * Infers preflop scenario and matchup from SeatView + optional context override.
 */
function inferPreflopContext(view, context = {}) {
  const posMap = inferSeatPositions(view || {});
  const viewerSeat = context.seatIndex ?? view?.viewerSeat ?? view?.actingSeat;
  const position = context.position || posMap.get(viewerSeat) || 'BTN';

  const seats = Array.isArray(view?.seats) ? view.seats.filter(Boolean) : [];
  const activeCount = seats.filter((s) => s.inHand !== false && !s.folded).length;
  const bigBlind = Number(context.bigBlind || view?.config?.bigBlind || protocol.DEFAULT_CONFIG.bigBlind);
  const currentBet = Number(context.currentBet ?? view?.currentBet ?? bigBlind);

  // Count raises in actionLog for preflop
  const logs = Array.isArray(view?.actionLog) ? view.actionLog : [];
  const preflopRaises = logs.filter((e) => e && e.phase === 'preflop' && (e.actionType === 'raise' || e.actionType === 'bet'));

  let scenario = context.scenario;
  let openerPosition = context.openerPosition || 'CO';
  let threeBettorPosition = context.threeBettorPosition || 'BTN';

  if (!scenario) {
    if (preflopRaises.length >= 2 || currentBet > bigBlind * 4.5) {
      scenario = 'vs3Bet';
      const lastRaise = preflopRaises[preflopRaises.length - 1];
      if (lastRaise && posMap.has(lastRaise.seatIndex)) {
        threeBettorPosition = posMap.get(lastRaise.seatIndex);
      }
    } else if (preflopRaises.length === 1 || currentBet > bigBlind) {
      const firstRaise = preflopRaises[0];
      if (firstRaise && posMap.has(firstRaise.seatIndex)) {
        openerPosition = posMap.get(firstRaise.seatIndex);
      }
      if ((position === 'BB' && openerPosition === 'SB') || (activeCount === 2 && (position === 'BB' || position === 'SB'))) {
        scenario = 'blindVsBlind';
      } else {
        scenario = 'vsOpen';
      }
    } else {
      if (position === 'SB' || (activeCount === 2 && (position === 'SB' || position === 'BB'))) {
        scenario = 'blindVsBlind';
      } else {
        scenario = 'open';
      }
    }
  }

  return {
    position,
    scenario,
    openerPosition,
    threeBettorPosition,
    bigBlind,
    currentBet,
    activeCount,
    tableCount: posMap.size
  };
}

/**
 * Aligns an ideal target street bet to legalActions via protocol.computeBetPreview.
 */
function alignTargetToLegal(legalActions, rawTarget) {
  if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) return null;
  const minT = legalActions.minTargetStreetBet;
  const maxT = legalActions.maxTargetStreetBet;
  const unit = Math.max(1, Number(legalActions.betUnit) || 1);

  let candidate = Math.round(rawTarget / unit) * unit;
  if (candidate < minT) candidate = minT;
  if (candidate >= maxT * 0.85 || candidate > maxT) candidate = maxT;

  let preview = protocol.computeBetPreview(legalActions, candidate);
  if (!preview.valid) {
    // Fallback to minT or maxT
    preview = protocol.computeBetPreview(legalActions, minT);
    if (!preview.valid) preview = protocol.computeBetPreview(legalActions, maxT);
  }
  return preview.valid ? preview : null;
}

function buildSpotLabel(ctx) {
  const { position, scenario, openerPosition, threeBettorPosition, activeCount } = ctx;
  if (scenario === 'open') return `${position} 率先开池`;
  if (scenario === 'blindVsBlind') {
    if (activeCount === 2) return position === 'SB' ? '单挑 BTN/SB 率先行动' : '单挑 BB 盲注防守';
    return position === 'SB' ? 'SB 对抗 BB 盲位博弈' : 'BB 面对 SB 盲位对抗';
  }
  if (scenario === 'vsOpen') return `${position} 面对 ${openerPosition} 开池`;
  if (scenario === 'vs3Bet') return `${position} 面对 ${threeBettorPosition} 3-Bet`;
  return `${position} 翻前决策`;
}

/**
 * Main entry point: solves a preflop spot using the 169-hand GTO database
 * and aligns actions strictly with `view.legalActions` via `protocol.computeBetPreview`.
 */
function solvePreflopGto(view, context = {}) {
  const viewerSeat = context.seatIndex ?? view?.viewerSeat ?? view?.actingSeat;
  const seatObj = Array.isArray(view?.seats)
    ? view.seats.find((s) => s && s.seatIndex === viewerSeat)
    : null;
  const holeCards = context.holeCards || seatObj?.holeCards;
  const handKey = context.handKey || canonicalHandKey(holeCards);

  if (!handKey || !HAND_CATALOG[handKey]) {
    return {
      source: 'GTO 翻前数据库',
      matched: false,
      spotLabel: '未识别手牌',
      actions: [],
      summary: '未能识别当前底牌，无法匹配 169 牌翻前 GTO 数据库。',
      reason: '需要两张合法底牌（如 AhKd）。',
      limitations: '缺少有效底牌信息。'
    };
  }

  const ctx = inferPreflopContext(view, context);
  const legal = context.legalActions || view?.legalActions || {
    canFold: true,
    canCheck: false,
    canCall: true,
    callAmount: ctx.bigBlind,
    canBet: false,
    canRaise: true,
    minTargetStreetBet: Math.round(ctx.currentBet * 2),
    maxTargetStreetBet: ctx.bigBlind * 100,
    betUnit: Math.max(1, Math.round(ctx.bigBlind / 2)),
    myStreetBet: 0,
    myStack: ctx.bigBlind * 100
  };

  const [aggressPct, callPct, foldPct] = getPreflopFrequencies(handKey, ctx);
  const feat = HAND_CATALOG[handKey];
  const spotLabel = buildSpotLabel(ctx);

  // Determine ideal target street bet for aggressive action
  let idealTarget = ctx.bigBlind * 2.5;
  if (ctx.scenario === 'open') {
    idealTarget = ctx.position === 'SB' ? ctx.bigBlind * 3 : ctx.bigBlind * 2.5;
  } else if (ctx.scenario === 'blindVsBlind') {
    idealTarget = ctx.position === 'SB'
      ? (ctx.activeCount === 2 ? ctx.bigBlind * 2.5 : ctx.bigBlind * 3)
      : Math.max(ctx.currentBet * 3.5, ctx.bigBlind * 9);
  } else if (ctx.scenario === 'vsOpen') {
    const isIP = ctx.position === 'BTN' || ctx.position === 'CO' || (ctx.position === 'HJ' && ['UTG', 'UTG+1', 'UTG+2', 'LJ'].includes(ctx.openerPosition));
    idealTarget = ctx.currentBet * (isIP ? 3.0 : 3.5);
  } else if (ctx.scenario === 'vs3Bet') {
    idealTarget = ctx.currentBet * 2.3;
  }

  const aggPreview = alignTargetToLegal(legal, idealTarget);

  // Build legal actions and gracefully handle capped / check-available / short-stack spots
  let finalAgg = aggressPct;
  let finalCall = callPct;
  let finalFold = foldPct;

  if (!aggPreview && finalAgg > 0) {
    // Cannot raise/bet: shift aggressive frequency into call if legal & playable, else fold
    if (legal.canCall || legal.canCheck) {
      finalCall += finalAgg;
    } else {
      finalFold += finalAgg;
    }
    finalAgg = 0;
  }

  if (!legal.canCall && finalCall > 0) {
    if (legal.canCheck) {
      // Handled below as check
    } else {
      finalFold += finalCall;
      finalCall = 0;
    }
  }

  if (legal.canCheck && finalFold > 0) {
    // Never fold when checking is free
    finalCall += finalFold;
    finalFold = 0;
  }

  const rawActions = [];
  if (finalAgg > 0 && aggPreview) {
    rawActions.push({
      label: aggPreview.buttonText,
      actionType: aggPreview.actionType,
      targetStreetBet: aggPreview.targetStreetBet,
      freqPct: finalAgg
    });
  }
  if (finalCall > 0) {
    if (legal.canCheck) {
      rawActions.push({
        label: '过牌',
        actionType: protocol.ACTION_TYPES.CHECK,
        freqPct: finalCall
      });
    } else if (legal.canCall) {
      const amt = legal.callAmount || 0;
      rawActions.push({
        label: amt > 0 ? `跟注 ${amt}` : '跟注',
        actionType: protocol.ACTION_TYPES.CALL,
        freqPct: finalCall
      });
    }
  }
  if (finalFold > 0 && !legal.canCheck) {
    rawActions.push({
      label: '弃牌',
      actionType: protocol.ACTION_TYPES.FOLD,
      freqPct: finalFold
    });
  }

  // Ensure sum is strictly 100 and sorted descending
  if (rawActions.length === 0) {
    rawActions.push({
      label: legal.canCheck ? '过牌' : '弃牌',
      actionType: legal.canCheck ? protocol.ACTION_TYPES.CHECK : protocol.ACTION_TYPES.FOLD,
      freqPct: 100
    });
  }

  const sum = rawActions.reduce((s, a) => s + a.freqPct, 0);
  if (sum !== 100 && sum > 0) {
    rawActions[0].freqPct += 100 - sum;
  }
  const actions = rawActions
    .filter((a) => a.freqPct >= 1)
    .sort((a, b) => b.freqPct - a.freqPct);

  // Re-adjust top action if filtering < 1% changed sum
  const finalSum = actions.reduce((s, a) => s + a.freqPct, 0);
  if (actions.length > 0 && finalSum !== 100) {
    actions[0].freqPct += 100 - finalSum;
  }

  const primary = actions[0];
  const posDesc = POSITION_ZH[ctx.position] || ctx.position;
  const summary = `${handKey}（${feat.tier} 级）在「${spotLabel}」中以「${primary.label} (${primary.freqPct}%)」为主频策略。`;
  const reason = `100BB ${ctx.tableCount || 2} 人位置近似矩阵：${posDesc}，手牌综合评分 ${feat.score.toFixed(1)}，采取混合频率平衡价值与阻断牌范围。`;

  return {
    source: 'GTO 翻前数据库',
    matched: true,
    spotLabel,
    activeCount: ctx.activeCount,
    tableCount: ctx.tableCount,
    handKey,
    tier: feat.tier,
    actions,
    summary,
    reason,
    limitations: '频率由起手牌与位置模型近似估计，采用 100BB 基准。'
  };
}

module.exports = {
  ALL_169_HANDS,
  ALL_POSITIONS,
  HAND_CATALOG,
  canonicalHandKey,
  getPreflopFrequencies,
  inferSeatPositions,
  inferPreflopContext,
  solvePreflopGto
};
