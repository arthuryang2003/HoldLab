'use strict';

const { createDeck, RANKS, SUITS } = require('./deck');
const { CATEGORY, compareScores, evaluateHand } = require('./evaluator');

const SAMPLE_COUNT = 600;
// Count split-pot shares in whole units divisible by every supported tie size.
const POT_UNITS = 2520;
const CARD_CODES = new Map(createDeck().map((card) => [
  card, (RANKS.indexOf(card[0]) << 2) | SUITS.indexOf(card[1])
]));

function straightHigh(mask) {
  const runs = mask & (mask << 1) & (mask << 2) & (mask << 3) & (mask << 4);
  if (runs) return 33 - Math.clz32(runs);
  return (mask & 0x100f) === 0x100f ? 5 : 0; // A-2-3-4-5
}

function highestRank(mask) {
  return 33 - Math.clz32(mask);
}

// Pack the category and five tiebreakers in descending significance.
function rankKickers(mask, count) {
  let packed = 0;
  for (let i = 0; i < count; i++) {
    const rank = highestRank(mask);
    packed = (packed << 4) | rank;
    mask ^= 1 << (rank - 2);
  }
  return packed;
}

// Score seven distinct cards by rank and suit masks for the Monte Carlo path.
// Pair, trip and quad masks contain ranks seen at least that many times.
function scoreSample(cards, suitMasks) {
  suitMasks.fill(0);
  let ranks = 0;
  let pairs = 0;
  let trips = 0;
  let quads = 0;
  for (const card of cards) {
    const bit = 1 << (card >> 2);
    quads |= trips & bit;
    trips |= pairs & bit;
    pairs |= ranks & bit;
    ranks |= bit;
    suitMasks[card & 3] |= bit;
  }

  for (const suitMask of suitMasks) {
    let remaining = suitMask;
    for (let i = 0; i < 4; i++) remaining &= remaining - 1;
    if (!remaining) continue;
    const high = straightHigh(suitMask);
    // With seven cards, five suited cards rule out quads and a full house.
    return high
      ? (CATEGORY.STRAIGHT_FLUSH << 20) | (high << 16)
      : (CATEGORY.FLUSH << 20) | rankKickers(suitMask, 5);
  }

  if (quads) {
    const rank = highestRank(quads);
    return (CATEGORY.QUADS << 20) | (rank << 16) | (highestRank(ranks ^ quads) << 12);
  }
  if (trips) {
    const rank = highestRank(trips);
    const otherPairs = pairs ^ (1 << (rank - 2));
    if (otherPairs) {
      return (CATEGORY.FULL_HOUSE << 20) | (rank << 16) | (highestRank(otherPairs) << 12);
    }
  }
  const high = straightHigh(ranks);
  if (high) return (CATEGORY.STRAIGHT << 20) | (high << 16);
  if (trips) {
    return (CATEGORY.TRIPS << 20) | (highestRank(trips) << 16) | (rankKickers(ranks ^ trips, 2) << 8);
  }
  if (pairs) {
    const first = highestRank(pairs);
    const firstBit = 1 << (first - 2);
    const otherPairs = pairs ^ firstBit;
    if (otherPairs) {
      const second = highestRank(otherPairs);
      const kickers = ranks ^ firstBit ^ (1 << (second - 2));
      return (CATEGORY.TWO_PAIR << 20) | (first << 16) | (second << 12) | (highestRank(kickers) << 8);
    }
    return (CATEGORY.ONE_PAIR << 20) | (first << 16) | (rankKickers(ranks ^ firstBit, 3) << 4);
  }
  return rankKickers(ranks, 5);
}

/** Returns each live seat's win, tie and split-pot equity percentages. */
function computeAllInEquities(livePlayers, board) {
  if (!livePlayers.length) return {};

  const known = new Set([...board, ...livePlayers.flatMap((player) => player.holeCards)]);
  const unseen = createDeck().filter((card) => !known.has(card));
  const missing = 5 - board.length;
  const exact = missing === 0 || (missing === 1 && livePlayers.length <= 4)
    || (missing === 2 && livePlayers.length === 2);
  const wins = new Array(livePlayers.length).fill(0);
  const ties = new Array(livePlayers.length).fill(0);
  const shares = new Array(livePlayers.length).fill(0);
  const winners = [];
  let trials = 0;

  const compare = exact ? compareScores : (left, right) => left - right;
  function recordTrial(scorePlayer) {
    winners.length = 0;
    let best = null;
    for (let i = 0; i < livePlayers.length; i++) {
      const score = scorePlayer(i);
      const difference = best === null ? 1 : compare(score, best);
      if (difference > 0) {
        best = score;
        winners.length = 0;
      }
      if (difference >= 0) winners.push(i);
    }

    const counts = winners.length === 1 ? wins : ties;
    for (const winner of winners) {
      counts[winner]++;
      shares[winner] += POT_UNITS / winners.length;
    }
    trials++;
  }

  if (exact) {
    const runout = board.slice();
    const scorePlayer = (i) => evaluateHand(runout.concat(livePlayers[i].holeCards)).score;
    function completeBoard(start) {
      if (runout.length === 5) {
        recordTrial(scorePlayer);
        return;
      }
      const remaining = 5 - runout.length;
      for (let i = start; i <= unseen.length - remaining; i++) {
        runout.push(unseen[i]);
        completeBoard(i + 1);
        runout.pop();
      }
    }
    completeBoard(0);
  } else {
    const deck = unseen.map((card) => CARD_CODES.get(card));
    const holes = livePlayers.map((player) => player.holeCards.map((card) => CARD_CODES.get(card)));
    const cards = new Uint8Array(7);
    const suitMasks = new Uint16Array(4);
    cards.set(board.map((card) => CARD_CODES.get(card)));

    const scorePlayer = (i) => {
      cards.set(holes[i], 5);
      return scoreSample(cards, suitMasks);
    };
    for (let trial = 0; trial < SAMPLE_COUNT; trial++) {
      // A fresh partial Fisher-Yates shuffle is uniform from any starting order.
      for (let i = 0; i < missing; i++) {
        const j = i + Math.floor(Math.random() * (deck.length - i));
        const drawn = deck[j];
        deck[j] = deck[i];
        deck[i] = drawn;
        cards[board.length + i] = drawn;
      }
      recordTrial(scorePlayer);
    }
  }

  const percentage = (count) => Math.round(count * 1000 / trials) / 10;
  return Object.fromEntries(livePlayers.map(({ seatIndex }, i) => [seatIndex, {
    winPct: percentage(wins[i]),
    tiePct: percentage(ties[i]),
    equityPct: Math.round(shares[i] * 1000 / (trials * POT_UNITS)) / 10
  }]));
}

module.exports = { computeAllInEquities };
