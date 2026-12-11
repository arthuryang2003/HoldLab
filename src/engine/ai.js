'use strict';

const protocol = require('../shared/protocol');
const { CATEGORY, evaluateHand } = require('./evaluator');

const { ACTION_TYPES, PHASES } = protocol;
const RANK_ORDER = '23456789TJQKA';

const DIFFICULTY_PROFILES = Object.freeze({
  beginner: Object.freeze({
    evWeight: 0.8, contextWeight: 0.55, temperature: 0.17, noise: 0.08, personaWeight: 1.4, callBias: 0.29, aggressionBias: -0.08
  }),
  standard: Object.freeze({
    evWeight: 1, contextWeight: 0.8, temperature: 0.075, noise: 0.035, personaWeight: 1, callBias: 0.025, aggressionBias: 0
  }),
  advanced: Object.freeze({
    evWeight: 1.2, contextWeight: 1, temperature: 0.026, noise: 0.01, personaWeight: 0.45, callBias: 0, aggressionBias: 0
  })
});

const AI_PERSONAS = Object.freeze({
  tag: Object.freeze({
    fold: 0.045, call: -0.055, aggression: 0.06, largeBet: 0.015, selectivity: 0.13,
    cBet: 0.06, barrel: 0.035, bluff: -0.025, semiBluff: 0.045
  }),
  lag: Object.freeze({
    fold: -0.04, call: 0.025, aggression: 0.095, largeBet: 0.035, selectivity: 0.015,
    cBet: 0.075, barrel: 0.065, bluff: 0.04, semiBluff: 0.07
  }),
  nit: Object.freeze({
    fold: 0.095, call: -0.065, aggression: -0.055, largeBet: -0.04, selectivity: 0.23,
    cBet: -0.03, barrel: -0.07, bluff: -0.07, semiBluff: -0.025
  }),
  calling_station: Object.freeze({
    fold: -0.095, call: 0.14, aggression: -0.065, largeBet: -0.025, selectivity: 0.02,
    cBet: -0.055, barrel: -0.065, bluff: -0.09, semiBluff: -0.04
  }),
  maniac: Object.freeze({
    fold: -0.065, call: -0.02, aggression: 0.185, largeBet: 0.11, selectivity: -0.1,
    cBet: 0.09, barrel: 0.11, bluff: 0.12, semiBluff: 0.09
  }),
  balanced: Object.freeze({
    fold: 0, call: 0, aggression: 0, largeBet: 0, selectivity: 0.07,
    cBet: 0.025, barrel: 0.015, bluff: 0, semiBluff: 0.025
  })
});
const PERSONA_IDS = Object.keys(AI_PERSONAS);

function resolveAiPersona(aiPersona, rng = Math.random) {
  if (typeof aiPersona === 'string' && Object.hasOwn(AI_PERSONAS, aiPersona)) return aiPersona;
  return PERSONA_IDS[clamp(Math.floor(rng() * PERSONA_IDS.length), 0, PERSONA_IDS.length - 1)];
}

function rankValue(card) {
  if (typeof card !== 'string' || card.length < 1) return 2;
  const idx = RANK_ORDER.indexOf(card[0].toUpperCase());
  return idx >= 0 ? idx + 2 : 2;
}

function suitOf(card) {
  return typeof card === 'string' && card.length >= 2 ? card[1].toLowerCase() : '';
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Preflop starting hand strength in [0.05, 0.99].
 */
function scorePreflop(holeCards) {
  if (!Array.isArray(holeCards) || holeCards.length < 2) return 0.35;
  const r1 = rankValue(holeCards[0]);
  const r2 = rankValue(holeCards[1]);
  const hi = Math.max(r1, r2);
  const lo = Math.min(r1, r2);
  const suited = suitOf(holeCards[0]) === suitOf(holeCards[1]);
  const gap = hi - lo;

  if (hi === lo) {
    // Pocket pairs: 22 (~0.57) to AA (~0.98)
    return clamp(0.50 + (hi / 14) * 0.48, 0.52, 0.99);
  }

  let score = (hi / 14) * 0.36 + (lo / 14) * 0.22;
  if (suited) score += 0.08;
  if (gap === 1) score += 0.07;
  else if (gap === 2) score += 0.04;
  else if (gap === 3) score += 0.015;
  else if (hi === 14 && lo <= 5) score += 0.04; // A-2..A-5 wheel potential

  if (hi >= 10 && lo >= 10) score += 0.08;
  if (hi === 14 && lo >= 10) score += 0.07;
  if (gap >= 4 && lo <= 6 && hi <= 9) score -= 0.08;

  return clamp(score, 0.05, 0.95);
}

/**
 * Detects flush draw (4 to a flush) and straight draw (open-ended or gutshot)
 * on flop/turn using at least one hole card.
 */
function detectDraws(holeCards, board) {
  if (!Array.isArray(holeCards) || holeCards.length < 2 || !Array.isArray(board) || board.length < 3 || board.length >= 5) {
    return { flushDraw: false, openEndedStraightDraw: false, gutshotDraw: false, drawBonus: 0 };
  }
  const all = holeCards.concat(board);
  const isFlop = board.length === 3;

  // Flush draw: 4 cards of same suit with at least 1 from holeCards
  const suitCounts = {};
  const holeSuits = new Set(holeCards.map(suitOf));
  for (const c of all) {
    const s = suitOf(c);
    suitCounts[s] = (suitCounts[s] || 0) + 1;
  }
  let flushDraw = false;
  for (const [s, cnt] of Object.entries(suitCounts)) {
    if (cnt === 4 && holeSuits.has(s)) {
      flushDraw = true;
      break;
    }
  }

  // Straight draw: check every 5-rank window (including wheel A-2-3-4-5)
  const holeRanks = new Set(holeCards.map(rankValue));
  const allRanks = new Set(all.map(rankValue));
  if (allRanks.has(14)) allRanks.add(1);
  if (holeRanks.has(14)) holeRanks.add(1);

  let openEndedStraightDraw = false;
  let gutshotDraw = false;

  for (let start = 1; start <= 10; start += 1) {
    let hit = 0;
    let usesHole = false;
    let missingIdx = -1;
    for (let k = 0; k < 5; k += 1) {
      const r = start + k;
      if (allRanks.has(r)) {
        hit += 1;
        if (holeRanks.has(r)) usesHole = true;
      } else {
        missingIdx = k;
      }
    }
    if (hit === 4 && usesHole) {
      // Missing an end card (and not anchored at A-low or A-high) -> open-ended
      if ((missingIdx === 0 && start > 1) || (missingIdx === 4 && start < 10)) {
        openEndedStraightDraw = true;
      } else {
        gutshotDraw = true;
      }
    }
  }

  let drawBonus = 0;
  if (flushDraw) drawBonus += isFlop ? 0.18 : 0.10;
  if (openEndedStraightDraw) drawBonus += isFlop ? 0.14 : 0.08;
  else if (gutshotDraw) drawBonus += isFlop ? 0.07 : 0.04;

  return {
    flushDraw,
    openEndedStraightDraw,
    gutshotDraw,
    drawBonus: Math.min(0.26, drawBonus)
  };
}

/**
 * Postflop hand strength in [0.10, 1.0] combining evaluateHand + draw equity.
 */
function scorePostflop(holeCards, board) {
  const all = holeCards.concat(board);
  const evalRes = evaluateHand(all);
  const boardRanks = board.map(rankValue).sort((a, b) => b - a);
  const topBoard = boardRanks[0] || 2;
  const secondBoard = boardRanks[1] || 2;
  const holeRanks = holeCards.map(rankValue);

  let madeStrength = 0.20;
  switch (evalRes.category) {
    case CATEGORY.HIGH_CARD:
      madeStrength = 0.14 + (Math.max(...holeRanks) / 14) * 0.14;
      break;
    case CATEGORY.ONE_PAIR: {
      const pairRank = evalRes.score[1] || 2;
      const kicker = evalRes.score[2] || 2;
      const holeHasPairRank = holeRanks.includes(pairRank);
      if (!holeHasPairRank) {
        // Pair is purely on the board
        madeStrength = 0.24 + (Math.max(...holeRanks) / 14) * 0.10;
      } else if (pairRank > topBoard) {
        // Overpair
        madeStrength = 0.64 + (pairRank / 14) * 0.08;
      } else if (pairRank === topBoard) {
        // Top pair
        madeStrength = 0.54 + (kicker / 14) * 0.10;
      } else if (pairRank >= secondBoard) {
        // Middle pair
        madeStrength = 0.43 + (kicker / 14) * 0.07;
      } else {
        // Low pair
        madeStrength = 0.34 + (kicker / 14) * 0.06;
      }
      break;
    }
    case CATEGORY.TWO_PAIR:
      madeStrength = 0.72 + ((evalRes.score[1] || 2) / 14) * 0.10;
      break;
    case CATEGORY.TRIPS:
      madeStrength = 0.83 + ((evalRes.score[1] || 2) / 14) * 0.06;
      break;
    case CATEGORY.STRAIGHT:
      madeStrength = 0.90 + ((evalRes.score[1] || 5) / 14) * 0.03;
      break;
    case CATEGORY.FLUSH:
      madeStrength = 0.93 + ((evalRes.score[1] || 7) / 14) * 0.03;
      break;
    case CATEGORY.FULL_HOUSE:
      madeStrength = 0.97;
      break;
    case CATEGORY.QUADS:
      madeStrength = 0.99;
      break;
    case CATEGORY.STRAIGHT_FLUSH:
      madeStrength = 1.0;
      break;
    default:
      madeStrength = 0.25;
  }

  const draws = detectDraws(holeCards, board);
  const hasStrongDraw = draws.flushDraw || draws.openEndedStraightDraw;
  const effective = evalRes.category >= CATEGORY.STRAIGHT
    ? madeStrength
    : clamp(madeStrength + draws.drawBonus, 0.10, 0.96);

  return {
    madeStrength,
    effective,
    drawBonus: draws.drawBonus,
    hasStrongDraw,
    category: evalRes.category
  };
}

function isLatePosition(seatView) {
  const viewerSeat = seatView.viewerSeat;
  const buttonSeat = seatView.buttonSeat;
  if (viewerSeat === buttonSeat) return true;
  const seats = Array.isArray(seatView.seats) ? seatView.seats : [];
  const n = seats.length;
  if (n <= 2 || buttonSeat === null || buttonSeat === undefined) return false;
  // Cutoff (seat right before button) counts as late position
  for (let i = 1; i < n; i += 1) {
    const idx = (buttonSeat - i + n) % n;
    if (seats[idx]) return idx === viewerSeat;
  }
  return false;
}

function clampTarget(rawTarget, legal) {
  const minT = legal.minTargetStreetBet;
  const maxT = legal.maxTargetStreetBet;
  const unit = Math.max(1, Number(legal.betUnit) || 1);
  const clamped = Math.max(minT, Math.min(maxT, Math.round(rawTarget)));
  if (clamped >= maxT) return maxT;
  const snapped = Math.min(maxT, Math.round(clamped / unit) * unit);
  if (snapped >= minT && snapped <= maxT) return snapped;
  const ceilSnapped = Math.ceil(minT / unit) * unit;
  return ceilSnapped <= maxT ? ceilSnapped : maxT;
}

function buildCandidates(legal, currentBet, pot, isPreflop, bigBlind) {
  const candidates = [];
  if (legal.canFold) candidates.push({ actionType: ACTION_TYPES.FOLD });
  if (legal.canCheck) candidates.push({ actionType: ACTION_TYPES.CHECK });
  if (legal.canCall) candidates.push({ actionType: ACTION_TYPES.CALL });

  for (const actionType of [ACTION_TYPES.BET, ACTION_TYPES.RAISE]) {
    const raising = actionType === ACTION_TYPES.RAISE;
    if (raising ? !legal.canRaise : !legal.canBet) continue;
    const base = raising ? currentBet : legal.myStreetBet;
    const sizingPot = pot + (raising ? legal.callAmount : 0);
    const targets = [
      legal.minTargetStreetBet,
      base + 0.33 * sizingPot,
      base + 0.65 * sizingPot,
      base + sizingPot,
      legal.maxTargetStreetBet
    ];
    if (isPreflop && raising && currentBet <= bigBlind) {
      targets.push(bigBlind * 2.5, bigBlind * 3.5);
    }
    const legalTargets = new Set(targets.map((target) => clampTarget(target, legal)));
    for (const targetStreetBet of legalTargets) candidates.push({ actionType, targetStreetBet });
  }
  return candidates;
}

function estimateEquity(seatView, holeCards, opponentCount, isPreflop, price) {
  const board = seatView.board || [];
  const hand = isPreflop || !holeCards || holeCards.length < 2
    ? { effective: scorePreflop(holeCards), drawBonus: 0 }
    : scorePostflop(holeCards, board);
  const headsUpEquity = isPreflop ? 0.29 + hand.effective * 0.57 : 1.23 * hand.effective - 0.09;
  // Facing a bet reduces equity against the opponent's stronger range.
  const pressuredEquity = headsUpEquity - Math.min(0.21, 0.44 * price);
  const equity = clamp(pressuredEquity, 0.025, 0.99) ** (1 + 0.28 * (opponentCount - 1));
  return { equity, drawBonus: hand.drawBonus, madeStrength: hand.madeStrength ?? hand.effective };
}

function scoreAction(candidate, context, profile, persona) {
  const { actionType, targetStreetBet } = candidate;
  const { legal, equity, drawBonus, madeStrength, inPosition, opponents, pot, currentBet, stackToPot, realizedEquity, price, isPreflop, cBet, barrel } = context;
  const { evWeight, personaWeight } = profile;
  const selectivity = isPreflop
    ? persona.selectivity * Math.max(0, (inPosition ? 0.58 : 0.68) - madeStrength) * 2
    : 0;
  if (actionType === ACTION_TYPES.FOLD) {
    // Folding has zero incremental EV. Discourage giving up when a free check is legal.
    return (legal.canCheck ? -0.85 : 0) + persona.fold * personaWeight;
  }
  if (actionType === ACTION_TYPES.CHECK) return evWeight * realizedEquity;
  if (actionType === ACTION_TYPES.CALL) {
    const impliedOdds = drawBonus * 0.3 * profile.contextWeight * Math.min(1, stackToPot / 4);
    const ev = (realizedEquity + impliedOdds - price) * (1 + legal.callAmount / pot);
    return evWeight * ev + (persona.call - selectivity) * personaWeight + profile.callBias;
  }

  const cost = targetStreetBet - legal.myStreetBet;
  const extraPressure = Math.max(0, targetStreetBet - currentBet) / pot;
  let allFold = 1;
  let expectedMatch = 0;
  let contestableCost = 0;
  for (const opponent of opponents) {
    const stack = opponent.stack ?? legal.myStack;
    const invested = opponent.streetBet ?? currentBet;
    const match = Math.min(stack, Math.max(0, targetStreetBet - invested));
    contestableCost = Math.max(contestableCost, invested + stack - legal.myStreetBet);
    if (opponent.allIn || match === 0) {
      allFold = 0;
      continue;
    }
    const foldChance = clamp(0.10 + 0.32 * (match / (pot + match)) + (inPosition ? 0.035 : 0), 0, 0.62);
    allFold *= foldChance;
    expectedMatch += match * (1 - foldChance);
  }
  // Larger sizings are called by stronger hands.
  const sizePressure = extraPressure / (1 + extraPressure);
  const calledEquity = clamp(equity - (0.055 + 0.3 * sizePressure) * (1 - 0.6 * equity), 0.015, 0.99);
  const matchedCost = Math.min(cost, contestableCost);
  const continueChance = 1 - allFold;
  const grossReturn = calledEquity * (continueChance * (pot + matchedCost) + expectedMatch);
  const ev = allFold + (grossReturn - continueChance * matchedCost) / pot;
  let aggressionBias = persona.aggression + persona.largeBet * sizePressure - selectivity;
  if (!isPreflop && madeStrength < 0.5) {
    aggressionBias += drawBonus >= 0.08 ? persona.semiBluff : persona.bluff;
  }
  if (actionType === ACTION_TYPES.BET) {
    if (cBet) aggressionBias += persona.cBet;
    if (barrel) aggressionBias += persona.barrel;
  }
  return evWeight * ev + aggressionBias * personaWeight + profile.aggressionBias;
}

/**
 * Chooses a legal action using the acting seat's visible cards and public table state.
 * The optional aiPersona is supplied by the room. rng provides values in [0, 1).
 */
function chooseAiAction(seatView, options = {}) {
  const legal = seatView && seatView.legalActions;
  if (!legal) return { actionType: ACTION_TYPES.FOLD };

  const seats = seatView.seats || [];
  const mySeat = seats.find((seat) => seat && seat.seatIndex === seatView.viewerSeat);
  const difficulty = options.difficulty || mySeat?.aiDifficulty;
  const profile = Object.hasOwn(DIFFICULTY_PROFILES, difficulty) ? DIFFICULTY_PROFILES[difficulty] : DIFFICULTY_PROFILES.standard;
  const persona = Object.hasOwn(AI_PERSONAS, options.aiPersona) ? AI_PERSONAS[options.aiPersona] : AI_PERSONAS.balanced;
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const bigBlind = seatView.config?.bigBlind || protocol.DEFAULT_CONFIG.bigBlind;
  const boardSize = (seatView.board || []).length;
  const isPreflop = seatView.phase === PHASES.PREFLOP || boardSize < 3;
  const pot = seatView.pot > 0 ? seatView.pot : bigBlind;
  const currentBet = seatView.currentBet || 0;
  const callAmount = legal.callAmount || 0;
  const price = callAmount / (pot + callAmount);
  const liveOpponents = seats.filter((seat) =>
    seat && seat.seatIndex !== seatView.viewerSeat && !seat.folded && seat.hasCards
  );
  const opponents = liveOpponents.length ? liveOpponents : [{}];
  const cover = Math.max(...opponents.map((opponent) => opponent.stack ?? legal.myStack));
  const stackToPot = Math.min(legal.myStack, cover) / pot;
  const hand = estimateEquity(seatView, mySeat?.holeCards, opponents.length, isPreflop, price);
  const equity = clamp(hand.equity + (2 * rng() - 1) * profile.noise, 0.01, 0.99);
  const inPosition = isLatePosition(seatView);
  const actions = seatView.handActions || [];
  const preflopRaiser = actions.findLast((action) =>
    action.street === PHASES.PREFLOP && action.actionType === ACTION_TYPES.RAISE
  );
  const flopOpener = actions.find((action) =>
    action.street === PHASES.FLOP && action.actionType === ACTION_TYPES.BET
  );
  const flopReraise = actions.some((action) =>
    action.street === PHASES.FLOP && action.actionType === ACTION_TYPES.RAISE
  );
  const wasPreflopRaiser = preflopRaiser?.seatIndex === seatView.viewerSeat;
  const cBet = wasPreflopRaiser && seatView.phase === PHASES.FLOP && !flopOpener;
  const barrel = wasPreflopRaiser && seatView.phase === PHASES.TURN &&
    flopOpener?.seatIndex === seatView.viewerSeat && !flopReraise;
  const futureBetting = boardSize < 5 && legal.myStack > callAmount && cover > 0;
  const positionPenalty = (inPosition ? 0.13 : 0.23) * profile.contextWeight;
  const realization = futureBetting ? 1 - Math.min(1, stackToPot / 4) * positionPenalty : 1;
  const context = { legal, equity, drawBonus: hand.drawBonus, madeStrength: hand.madeStrength, inPosition, opponents, pot, currentBet, stackToPot, realizedEquity: equity * realization, price, isPreflop, cBet, barrel };
  const candidates = buildCandidates(legal, currentBet, pot, isPreflop, bigBlind);
  if (!candidates.length) return { actionType: ACTION_TYPES.FOLD };

  const counts = new Map();
  for (const { actionType } of candidates) counts.set(actionType, (counts.get(actionType) || 0) + 1);
  const scores = candidates.map((candidate) =>
    scoreAction(candidate, context, profile, persona)
  );
  const best = Math.max(...scores);
  // Divide by the number of sizings so adding similar candidates does not inflate aggression.
  const weights = scores.map((score, index) =>
    Math.exp((score - best) / profile.temperature) / counts.get(candidates[index].actionType)
  );
  let roll = rng() * weights.reduce((total, weight) => total + weight, 0);
  for (let i = 0; i < candidates.length - 1; i += 1) {
    roll -= weights[i];
    if (roll < 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

module.exports = {
  AI_PERSONAS,
  chooseAiAction,
  detectDraws,
  DIFFICULTY_PROFILES,
  resolveAiPersona,
  scorePostflop,
  scorePreflop
};
