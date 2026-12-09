'use strict';

const protocol = require('../shared/protocol');
const { CATEGORY, evaluateHand } = require('./evaluator');

const { ACTION_TYPES, PHASES } = protocol;
const RANK_ORDER = '23456789TJQKA';

const DIFFICULTY_PROFILES = Object.freeze({
  beginner: Object.freeze({
    noise: 0.14,
    potOddsFactor: 0.65,
    foldThreshold: 0.24,
    betThreshold: 0.62,
    raiseThreshold: 0.78,
    bluffRate: 0.03,
    semiBluffRate: 0.05,
    positionBonus: 0.0,
    betPotMult: 0.45,
    raisePotMult: 0.5,
    preflopOpenMult: 2.2
  }),
  standard: Object.freeze({
    noise: 0.06,
    potOddsFactor: 1.15,
    foldThreshold: 0.36,
    betThreshold: 0.54,
    raiseThreshold: 0.70,
    bluffRate: 0.08,
    semiBluffRate: 0.16,
    positionBonus: 0.03,
    betPotMult: 0.6,
    raisePotMult: 0.7,
    preflopOpenMult: 2.6
  }),
  advanced: Object.freeze({
    noise: 0.03,
    potOddsFactor: 1.05,
    foldThreshold: 0.42,
    betThreshold: 0.48,
    raiseThreshold: 0.63,
    bluffRate: 0.14,
    semiBluffRate: 0.28,
    positionBonus: 0.06,
    betPotMult: 0.72,
    raisePotMult: 0.85,
    preflopOpenMult: 3.0
  })
});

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

function countLiveOpponents(seatView) {
  const seats = Array.isArray(seatView.seats) ? seatView.seats : [];
  let count = 0;
  for (const s of seats) {
    if (s && s.seatIndex !== seatView.viewerSeat && !s.folded && s.hasCards) {
      count += 1;
    }
  }
  return Math.max(1, count);
}

function clampTarget(rawTarget, legal) {
  const minT = legal.minTargetStreetBet;
  const maxT = legal.maxTargetStreetBet;
  const unit = Math.max(1, Number(legal.betUnit) || 1);
  const clamped = Math.max(minT, Math.min(maxT, Math.round(rawTarget)));
  if (clamped >= maxT) return maxT;
  const snapped = Math.round(clamped / unit) * unit;
  if (snapped >= minT && snapped <= maxT) return snapped;
  const ceilSnapped = Math.ceil(minT / unit) * unit;
  return ceilSnapped <= maxT ? ceilSnapped : maxT;
}

/**
 * Guarantees the returned action is 100% legal with respect to `legalActions`.
 */
function sanitizeAction(decision, legal) {
  if (!legal) return { actionType: ACTION_TYPES.FOLD };
  const type = decision && decision.actionType;

  if (type === ACTION_TYPES.CHECK && legal.canCheck) {
    return { actionType: ACTION_TYPES.CHECK };
  }
  if (type === ACTION_TYPES.CALL && legal.canCall) {
    return { actionType: ACTION_TYPES.CALL };
  }
  if (type === ACTION_TYPES.BET && legal.canBet) {
    return {
      actionType: ACTION_TYPES.BET,
      targetStreetBet: clampTarget(decision.targetStreetBet ?? legal.minTargetStreetBet, legal)
    };
  }
  if (type === ACTION_TYPES.RAISE && legal.canRaise) {
    return {
      actionType: ACTION_TYPES.RAISE,
      targetStreetBet: clampTarget(decision.targetStreetBet ?? legal.minTargetStreetBet, legal)
    };
  }
  if (type === ACTION_TYPES.FOLD && legal.canFold) {
    return { actionType: ACTION_TYPES.FOLD };
  }

  // Safe fallback chain
  if (legal.canCheck) return { actionType: ACTION_TYPES.CHECK };
  if (legal.canCall) return { actionType: ACTION_TYPES.CALL };
  return { actionType: ACTION_TYPES.FOLD };
}

/**
 * Chooses a legal poker action for an AI seat using ONLY that seat's visible SeatView.
 *
 * @param {object} seatView - Result of PokerEngine.getSeatView(aiSeat)
 * @param {object} [options]
 * @param {string} [options.difficulty] - 'beginner' | 'standard' | 'advanced'
 * @param {function} [options.rng] - () => number in [0, 1)
 * @returns {{ actionType: string, targetStreetBet?: number }}
 */
function chooseAiAction(seatView, options = {}) {
  const legal = seatView && seatView.legalActions;
  if (!legal) return { actionType: ACTION_TYPES.FOLD };

  const mySeat = Array.isArray(seatView.seats) ? seatView.seats[seatView.viewerSeat] : null;
  const diffKey = options.difficulty || (mySeat && mySeat.aiDifficulty) || 'standard';
  const profile = DIFFICULTY_PROFILES[diffKey] || DIFFICULTY_PROFILES.standard;
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;

  const holeCards = mySeat && Array.isArray(mySeat.holeCards) ? mySeat.holeCards : null;
  const board = Array.isArray(seatView.board) ? seatView.board : [];
  const pot = Math.max(0, Number(seatView.pot) || 0);
  const currentBet = Math.max(0, Number(seatView.currentBet) || 0);
  const bigBlind = (seatView.config && seatView.config.bigBlind) || protocol.DEFAULT_CONFIG.bigBlind;
  const isPreflop = seatView.phase === PHASES.PREFLOP || board.length < 3;

  let baseStrength;
  let hasStrongDraw = false;
  if (isPreflop || !holeCards || holeCards.length < 2) {
    baseStrength = scorePreflop(holeCards);
  } else {
    const post = scorePostflop(holeCards, board);
    baseStrength = post.effective;
    hasStrongDraw = post.hasStrongDraw;
  }

  // Multiway & position adjustments
  const opponents = countLiveOpponents(seatView);
  const multiwayPenalty = Math.max(0, opponents - 1) * 0.025;
  const posBonus = isLatePosition(seatView) ? profile.positionBonus : 0;
  const jitter = (rng() * 2 - 1) * profile.noise;
  const strength = clamp(baseStrength - multiwayPenalty + posBonus + jitter, 0.01, 0.99);

  // Facing no bet (can check or bet)
  if (legal.canCheck) {
    if (legal.canBet) {
      const shouldValueBet = strength >= profile.betThreshold;
      const shouldSemiBluff = hasStrongDraw && rng() < profile.semiBluffRate;
      const shouldBluff = !shouldValueBet && !shouldSemiBluff && rng() < profile.bluffRate;

      if (shouldValueBet || shouldSemiBluff || shouldBluff) {
        const mult = shouldValueBet && strength >= 0.82
          ? profile.betPotMult * 1.25
          : profile.betPotMult;
        const desired = Math.max(legal.minTargetStreetBet, Math.round(pot * mult));
        return sanitizeAction({ actionType: ACTION_TYPES.BET, targetStreetBet: desired }, legal);
      }
    }
    // Preflop BB option: can raise if very strong
    if (isPreflop && legal.canRaise && strength >= profile.raiseThreshold) {
      const desired = Math.max(legal.minTargetStreetBet, Math.round(currentBet * profile.preflopOpenMult));
      return sanitizeAction({ actionType: ACTION_TYPES.RAISE, targetStreetBet: desired }, legal);
    }
    return sanitizeAction({ actionType: ACTION_TYPES.CHECK }, legal);
  }

  // Facing a bet or raise (can fold, call, or raise)
  const potOdds = protocol.computePotOdds(pot, legal.callAmount);
  const requiredEquity = potOdds ? potOdds.requiredEquityPct / 100 : 0;
  const callStackRatio = legal.myStack > 0 ? legal.callAmount / legal.myStack : 1;

  // Raise for value or semi-bluff
  if (legal.canRaise) {
    const strongRaise = strength >= profile.raiseThreshold;
    const semiBluffRaise = hasStrongDraw && callStackRatio < 0.35 && rng() < profile.semiBluffRate * 0.7;
    const bluffRaise = diffKey === 'advanced' && isLatePosition(seatView) && callStackRatio < 0.2 && rng() < profile.bluffRate * 0.5;

    if (strongRaise || semiBluffRaise || bluffRaise) {
      let desired;
      if (isPreflop && currentBet <= bigBlind) {
        desired = Math.round(bigBlind * profile.preflopOpenMult);
      } else {
        const potAfterCall = pot + legal.callAmount;
        desired = Math.round(currentBet + potAfterCall * profile.raisePotMult);
      }
      // Very strong hands (e.g. AA/KK/full house+) can shove if stack is shallow
      if (strength >= 0.92 && desired >= legal.maxTargetStreetBet * 0.65) {
        desired = legal.maxTargetStreetBet;
      }
      return sanitizeAction({ actionType: ACTION_TYPES.RAISE, targetStreetBet: desired }, legal);
    }
  }

  // Decide between call and fold using pot odds + difficulty profile
  if (legal.canCall) {
    const oddsThreshold = requiredEquity * profile.potOddsFactor;
    const effectiveCallThreshold = Math.max(profile.foldThreshold * (isPreflop ? 0.9 : 1.0), oddsThreshold);

    // Beginner is sticky (calling station); advanced respects large bets
    if (diffKey === 'beginner' && callStackRatio <= 0.25 && strength >= 0.22) {
      return sanitizeAction({ actionType: ACTION_TYPES.CALL }, legal);
    }
    if (strength >= effectiveCallThreshold) {
      return sanitizeAction({ actionType: ACTION_TYPES.CALL }, legal);
    }
    // Cheap call with draw or implied odds
    if (hasStrongDraw && requiredEquity <= 0.32 && callStackRatio <= 0.35) {
      return sanitizeAction({ actionType: ACTION_TYPES.CALL }, legal);
    }
  }

  return sanitizeAction({ actionType: ACTION_TYPES.FOLD }, legal);
}

module.exports = {
  chooseAiAction,
  scorePreflop,
  scorePostflop,
  detectDraws,
  DIFFICULTY_PROFILES
};
