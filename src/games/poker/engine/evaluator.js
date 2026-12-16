'use strict';

const RANK_ORDER = '23456789TJQKA';

const CATEGORY = Object.freeze({
  HIGH_CARD: 0,
  ONE_PAIR: 1,
  TWO_PAIR: 2,
  TRIPS: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  QUADS: 7,
  STRAIGHT_FLUSH: 8
});

const CATEGORY_NAMES = ['高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺'];

function rankValue(card) {
  return RANK_ORDER.indexOf(card[0]) + 2; // 2..14
}

/** Returns the high card of a straight in sorted-desc unique values, or 0. */
function straightHigh(uniqueDesc) {
  if (uniqueDesc.length !== 5) return 0;
  if (uniqueDesc[0] - uniqueDesc[4] === 4) return uniqueDesc[0];
  // Wheel A-5-4-3-2
  if (uniqueDesc[0] === 14 && uniqueDesc[1] === 5 && uniqueDesc[4] === 2) return 5;
  return 0;
}

/**
 * Evaluates exactly 5 cards.
 * Returns { score: number[], category, handName, bestFive } where score compares
 * lexicographically (higher is better): [category, ...tiebreakers].
 */
function evaluateFive(cards) {
  const values = cards.map(rankValue);
  const isFlush = cards.every((c) => c[1] === cards[0][1]);
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  // groups sorted by count desc, then value desc
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const uniqueDesc = [...counts.keys()].sort((a, b) => b - a);
  const sHigh = straightHigh(uniqueDesc);

  let category;
  let tiebreak;
  if (sHigh && isFlush) {
    category = CATEGORY.STRAIGHT_FLUSH;
    tiebreak = [sHigh];
  } else if (groups[0][1] === 4) {
    category = CATEGORY.QUADS;
    tiebreak = [groups[0][0], groups[1][0]];
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    category = CATEGORY.FULL_HOUSE;
    tiebreak = [groups[0][0], groups[1][0]];
  } else if (isFlush) {
    category = CATEGORY.FLUSH;
    tiebreak = uniqueDesc.slice();
  } else if (sHigh) {
    category = CATEGORY.STRAIGHT;
    tiebreak = [sHigh];
  } else if (groups[0][1] === 3) {
    category = CATEGORY.TRIPS;
    tiebreak = groups.map((g) => g[0]);
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    category = CATEGORY.TWO_PAIR;
    tiebreak = groups.map((g) => g[0]);
  } else if (groups[0][1] === 2) {
    category = CATEGORY.ONE_PAIR;
    tiebreak = groups.map((g) => g[0]);
  } else {
    category = CATEGORY.HIGH_CARD;
    tiebreak = uniqueDesc.slice();
  }

  let handName = CATEGORY_NAMES[category];
  if (category === CATEGORY.STRAIGHT_FLUSH && sHigh === 14) handName = '皇家同花顺';

  // Order bestFive for display: by group (count desc, value desc); wheel puts A last.
  const orderKey = (card) => {
    let v = rankValue(card);
    if (sHigh === 5 && v === 14) v = 1;
    return (counts.get(rankValue(card)) || 0) * 100 + v;
  };
  const bestFive = cards.slice().sort((a, b) => orderKey(b) - orderKey(a));

  return { score: [category, ...tiebreak], category, handName, bestFive };
}

/** Compares two score arrays. >0 if a better, <0 if b better, 0 tie. */
function compareScores(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Best 5-card hand from 5–7 cards. */
function evaluateHand(cards) {
  if (!Array.isArray(cards) || cards.length < 5) throw new Error('至少需要 5 张牌');
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) {
            const r = evaluateFive([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (!best || compareScores(r.score, best.score) > 0) best = r;
          }
  return best;
}

module.exports = { CATEGORY, CATEGORY_NAMES, evaluateFive, evaluateHand, compareScores };
