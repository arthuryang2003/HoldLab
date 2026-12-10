'use strict';

const preflopTable = require('./preflopOddsTable.json');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

const CAT = Object.freeze({
  HIGH_CARD: 0,
  ONE_PAIR: 1,
  TWO_PAIR: 2,
  TRIPS: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  QUADS: 7,
  STRAIGHT_FLUSH: 8,
  ROYAL_FLUSH: 9
});

const HAND_CATEGORIES = Object.freeze([
  { id: 'royal_flush', label: '皇家同花顺', rank: CAT.ROYAL_FLUSH },
  { id: 'straight_flush', label: '同花顺', rank: CAT.STRAIGHT_FLUSH },
  { id: 'quads', label: '四条', rank: CAT.QUADS },
  { id: 'full_house', label: '葫芦', rank: CAT.FULL_HOUSE },
  { id: 'flush', label: '同花', rank: CAT.FLUSH },
  { id: 'straight', label: '顺子', rank: CAT.STRAIGHT },
  { id: 'trips', label: '三条', rank: CAT.TRIPS },
  { id: 'two_pair', label: '两对', rank: CAT.TWO_PAIR },
  { id: 'one_pair', label: '一对', rank: CAT.ONE_PAIR }
]);

// Card encoding: 0..51 -> rank = card >> 2 (0..12), suit = card & 3 (0..3)
const CARD_RANK = new Uint8Array(52);
const CARD_SUIT = new Uint8Array(52);
const CARD_STR = new Array(52);
for (let c = 0; c < 52; c++) {
  const r = c >> 2;
  const s = c & 3;
  CARD_RANK[c] = r;
  CARD_SUIT[c] = s;
  CARD_STR[c] = RANKS[r] + SUITS[s];
}

const STRAIGHT_TABLE = new Uint8Array(8192);
const POPCOUNT_TABLE = new Uint8Array(8192);
for (let m = 0; m < 8192; m++) {
  let pc = 0;
  let x = m;
  while (x) {
    pc += x & 1;
    x >>= 1;
  }
  POPCOUNT_TABLE[m] = pc;
}

const STRAIGHT_MASKS = [0x100f];
STRAIGHT_TABLE[0x100f] = 1;
for (let low = 0; low <= 8; low++) {
  const mask = 0x1f << low;
  STRAIGHT_MASKS.push(mask);
  STRAIGHT_TABLE[mask] = low === 8 ? 2 : 1;
}

function parseCard(card) {
  if (typeof card !== 'string' || card.length !== 2) {
    throw new Error(`无效牌面: ${card}`);
  }
  const r = RANKS.indexOf(card[0]);
  const s = SUITS.indexOf(card[1]);
  if (r < 0 || s < 0) {
    throw new Error(`无效牌面: ${card}`);
  }
  return (r << 2) | s;
}

function parseCards(holes, board = []) {
  if (!Array.isArray(holes) || holes.length !== 2) {
    throw new Error('底牌必须为 2 张');
  }
  if (!Array.isArray(board) || ![0, 3, 4, 5].includes(board.length)) {
    throw new Error('公牌数量必须为 0、3、4 或 5 张');
  }
  const seen = new Set();
  const holeIds = holes.map((c) => {
    const id = parseCard(c);
    if (seen.has(id)) throw new Error(`重复牌: ${c}`);
    seen.add(id);
    return id;
  });
  const boardIds = board.map((c) => {
    const id = parseCard(c);
    if (seen.has(id)) throw new Error(`重复牌: ${c}`);
    seen.add(id);
    return id;
  });
  return { holeIds, boardIds, seen };
}

function eval5Cat(c0, c1, c2, c3, c4, holeRankMask) {
  const s0 = CARD_SUIT[c0];
  const isFlush =
    s0 === CARD_SUIT[c1] &&
    s0 === CARD_SUIT[c2] &&
    s0 === CARD_SUIT[c3] &&
    s0 === CARD_SUIT[c4];

  const r0 = CARD_RANK[c0];
  const r1 = CARD_RANK[c1];
  const r2 = CARD_RANK[c2];
  const r3 = CARD_RANK[c3];
  const r4 = CARD_RANK[c4];

  const m0 = 1 << r0;
  const m1 = 1 << r1;
  const m2 = 1 << r2;
  const m3 = 1 << r3;
  const m4 = 1 << r4;
  const mask = m0 | m1 | m2 | m3 | m4;

  if (isFlush) {
    const st = STRAIGHT_TABLE[mask];
    if (st === 2) return CAT.ROYAL_FLUSH;
    if (st === 1) return CAT.STRAIGHT_FLUSH;
    return CAT.FLUSH;
  }

  if (STRAIGHT_TABLE[mask] > 0) return CAT.STRAIGHT;

  const unique = POPCOUNT_TABLE[mask];
  if (unique === 5) return CAT.HIGH_CARD;

  const dup2 = m0 & m1;
  const s2 = m0 | m1;
  const dup3 = dup2 | (s2 & m2);
  const s3 = s2 | m2;
  const dup4 = dup3 | (s3 & m3);
  const s4 = s3 | m3;
  const dupMask = dup4 | (s4 & m4);

  if ((dupMask & holeRankMask) === 0) return CAT.HIGH_CARD;
  if (unique === 4) return CAT.ONE_PAIR;

  const eq =
    (r0 === r1 ? 1 : 0) +
    (r0 === r2 ? 1 : 0) +
    (r0 === r3 ? 1 : 0) +
    (r0 === r4 ? 1 : 0) +
    (r1 === r2 ? 1 : 0) +
    (r1 === r3 ? 1 : 0) +
    (r1 === r4 ? 1 : 0) +
    (r2 === r3 ? 1 : 0) +
    (r2 === r4 ? 1 : 0) +
    (r3 === r4 ? 1 : 0);

  if (eq === 6) return CAT.QUADS;
  if (eq === 4) return CAT.FULL_HOUSE;
  if (eq === 3) return CAT.TRIPS;
  if (eq === 2) return CAT.TWO_PAIR;
  return CAT.ONE_PAIR;
}

function best6UsingHole(h0, h1, b0, b1, b2, b3) {
  const holeRankMask = (1 << CARD_RANK[h0]) | (1 << CARD_RANK[h1]);
  let best = 0;
  let c;
  if ((c = eval5Cat(h0, h1, b0, b1, b2, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b1, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b1, b2, b3, holeRankMask)) > best) best = c;
  return best;
}

function best7UsingHole(h0, h1, b0, b1, b2, b3, b4) {
  const holeRankMask = (1 << CARD_RANK[h0]) | (1 << CARD_RANK[h1]);
  let best = 0;
  let c;
  if ((c = eval5Cat(h0, h1, b0, b1, b2, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b1, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b1, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b2, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b0, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b1, b2, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b1, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, h1, b2, b3, b4, holeRankMask)) > best) best = c;

  if ((c = eval5Cat(h0, b0, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b1, b2, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b1, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b2, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b1, b2, b3, b4, holeRankMask)) > best) best = c;

  if ((c = eval5Cat(h1, b0, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b1, b2, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b1, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b2, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b1, b2, b3, b4, holeRankMask)) > best) best = c;

  return best;
}

function bestHandUsingHole(holes, board) {
  const { holeIds, boardIds } = parseCards(holes, board);
  const [h0, h1] = holeIds;
  const holeRankMask = (1 << CARD_RANK[h0]) | (1 << CARD_RANK[h1]);
  if (boardIds.length === 3) {
    return eval5Cat(h0, h1, boardIds[0], boardIds[1], boardIds[2], holeRankMask);
  }
  if (boardIds.length === 4) {
    return best6UsingHole(h0, h1, boardIds[0], boardIds[1], boardIds[2], boardIds[3]);
  }
  if (boardIds.length === 5) {
    return best7UsingHole(h0, h1, boardIds[0], boardIds[1], boardIds[2], boardIds[3], boardIds[4]);
  }
  return CAT.HIGH_CARD;
}

function canonicalHandKey(holes) {
  const { holeIds } = parseCards(holes, []);
  const r0 = CARD_RANK[holeIds[0]];
  const r1 = CARD_RANK[holeIds[1]];
  const s0 = CARD_SUIT[holeIds[0]];
  const s1 = CARD_SUIT[holeIds[1]];
  if (r0 === r1) return RANKS[r0] + RANKS[r1];
  const high = r0 > r1 ? RANKS[r0] : RANKS[r1];
  const low = r0 > r1 ? RANKS[r1] : RANKS[r0];
  return high + low + (s0 === s1 ? 's' : 'o');
}

function roundPct(hits, total) {
  if (!hits || !total) return 0;
  const pct = (hits / total) * 100;
  if (pct >= 0.01) return Math.round(pct * 100) / 100;
  const fine = Math.round(pct * 10000) / 10000;
  return fine > 0 ? fine : 0.0001;
}

function filterOdds(entries) {
  return entries.filter(
    (entry) => entry.achieved || (entry.nextStreetPct || 0) > 0 || (entry.riverPct || 0) > 0
  );
}

function remainingCards(seen) {
  const rem = [];
  for (let c = 0; c < 52; c++) {
    if (!seen.has(c)) rem.push(c);
  }
  return rem;
}

function analyzeHandOdds(holes, board = []) {
  const { holeIds, boardIds, seen } = parseCards(holes, board);
  const [h0, h1] = holeIds;

  // Preflop
  if (boardIds.length === 0) {
    const key = canonicalHandKey(holes);
    const data = preflopTable.hands[key];
    const flopTotal = preflopTable.meta.flopTotal;
    const riverTotal = preflopTable.meta.riverTotal;

    const entries = HAND_CATEGORIES.map((cat) => {
      const nextStreetHits = data.flop[cat.id] || 0;
      const riverHits = data.river[cat.id] || 0;
      return {
        id: cat.id,
        label: cat.label,
        achieved: false,
        statusText: '',
        nextStreetPct: roundPct(nextStreetHits, flopTotal),
        nextStreetHits,
        nextStreetTotal: flopTotal,
        riverPct: roundPct(riverHits, riverTotal),
        riverHits,
        riverTotal,
        outs: []
      };
    });

    return filterOdds(entries);
  }

  // Flop
  if (boardIds.length === 3) {
    const [b0, b1, b2] = boardIds;
    const holeRankMask = (1 << CARD_RANK[h0]) | (1 << CARD_RANK[h1]);
    const currentCat = eval5Cat(h0, h1, b0, b1, b2, holeRankMask);
    const rem = remainingCards(seen);
    const nextStreetTotal = rem.length; // 47
    const riverTotal = (nextStreetTotal * (nextStreetTotal - 1)) / 2; // 1081

    const nextHitsArr = new Int32Array(10);
    const riverHitsArr = new Int32Array(10);

    for (let i = 0; i < nextStreetTotal; i++) {
      const t = rem[i];
      nextHitsArr[best6UsingHole(h0, h1, b0, b1, b2, t)]++;
      for (let j = i + 1; j < nextStreetTotal; j++) {
        riverHitsArr[best7UsingHole(h0, h1, b0, b1, b2, t, rem[j])]++;
      }
    }

    const entries = HAND_CATEGORIES.map((cat) => {
      const achieved = currentCat === cat.rank;
      const nextStreetHits = nextHitsArr[cat.rank];
      const riverHits = riverHitsArr[cat.rank];
      return {
        id: cat.id,
        label: cat.label,
        achieved,
        statusText: achieved ? '已成' : '',
        nextStreetPct: roundPct(nextStreetHits, nextStreetTotal),
        nextStreetHits,
        nextStreetTotal,
        riverPct: roundPct(riverHits, riverTotal),
        riverHits,
        riverTotal,
        outs: []
      };
    });

    return filterOdds(entries);
  }

  // Turn
  if (boardIds.length === 4) {
    const [b0, b1, b2, b3] = boardIds;
    const currentCat = best6UsingHole(h0, h1, b0, b1, b2, b3);
    const rem = remainingCards(seen);
    const riverTotal = rem.length; // 46

    const riverHitsArr = new Int32Array(10);
    const riverOutsArr = Array.from({ length: 10 }, () => []);

    for (let i = 0; i < riverTotal; i++) {
      const r = rem[i];
      const cat = best7UsingHole(h0, h1, b0, b1, b2, b3, r);
      riverHitsArr[cat]++;
      if (riverOutsArr[cat].length <= 20) {
        riverOutsArr[cat].push(CARD_STR[r]);
      }
    }

    const entries = HAND_CATEGORIES.map((cat) => {
      const achieved = currentCat === cat.rank;
      const riverHits = riverHitsArr[cat.rank];
      const rawOuts = riverOutsArr[cat.rank];
      return {
        id: cat.id,
        label: cat.label,
        achieved,
        statusText: achieved ? '已成' : '',
        nextStreetPct: null,
        nextStreetHits: null,
        nextStreetTotal: null,
        riverPct: roundPct(riverHits, riverTotal),
        riverHits,
        riverTotal,
        outs: !achieved && rawOuts.length > 0 && rawOuts.length <= 20 ? rawOuts : []
      };
    });

    return filterOdds(entries);
  }

  // River
  const currentCat = best7UsingHole(
    h0,
    h1,
    boardIds[0],
    boardIds[1],
    boardIds[2],
    boardIds[3],
    boardIds[4]
  );
  const matched = HAND_CATEGORIES.find((c) => c.rank === currentCat);
  if (!matched) return [];

  return [
    {
      id: matched.id,
      label: matched.label,
      achieved: true,
      statusText: '已成',
      nextStreetPct: null,
      nextStreetHits: null,
      nextStreetTotal: null,
      riverPct: 100,
      riverHits: 1,
      riverTotal: 1,
      outs: []
    }
  ];
}

function calcDrawPcts(outsCount, isFlop) {
  if (!outsCount) {
    return {
      turnPct: isFlop ? 0 : null,
      riverPct: 0
    };
  }
  if (isFlop) {
    const total = 47;
    const missBoth = (total - outsCount) * (total - 1 - outsCount);
    const totalPairs = total * (total - 1);
    return {
      turnPct: roundPct(outsCount, total),
      riverPct: roundPct(totalPairs - missBoth, totalPairs)
    };
  }
  return {
    turnPct: null,
    riverPct: roundPct(outsCount, 46)
  };
}

function analyzeDraws(holes, board = []) {
  const { holeIds, boardIds, seen } = parseCards(holes, board);
  if (boardIds.length !== 3 && boardIds.length !== 4) {
    return {
      draws: [],
      combined: {
        outsCount: 0,
        outs: [],
        turnPct: null,
        riverPct: 0
      }
    };
  }

  const isFlop = boardIds.length === 3;
  const rem = remainingCards(seen);
  const draws = [];

  // 1. Flush draw: 4 cards of same suit with >= 1 hole card
  for (let s = 0; s < 4; s++) {
    let holeCount = 0;
    for (const h of holeIds) if (CARD_SUIT[h] === s) holeCount++;
    if (holeCount === 0) continue;

    let boardCount = 0;
    for (const b of boardIds) if (CARD_SUIT[b] === s) boardCount++;

    if (holeCount + boardCount === 4) {
      const outs = [];
      for (const c of rem) {
        if (CARD_SUIT[c] === s) outs.push(CARD_STR[c]);
      }
      draws.push({
        id: 'flush_draw',
        label: '同花听牌',
        outsCount: outs.length,
        outs,
        ...calcDrawPcts(outs.length, isFlop)
      });
    }
  }

  // 2. Straight draw: >= 1 hole card used and not currently a straight
  let holeRankMask = 0;
  for (const h of holeIds) holeRankMask |= 1 << CARD_RANK[h];
  let boardRankMask = 0;
  for (const b of boardIds) boardRankMask |= 1 << CARD_RANK[b];
  const allRankMask = holeRankMask | boardRankMask;

  let alreadyStraight = false;
  for (const sm of STRAIGHT_MASKS) {
    if ((allRankMask & sm) === sm && (holeRankMask & sm) !== 0) {
      alreadyStraight = true;
      break;
    }
  }

  if (!alreadyStraight) {
    let outRankMask = 0;
    for (const sm of STRAIGHT_MASKS) {
      const missing = sm & ~allRankMask;
      if (POPCOUNT_TABLE[missing] === 1 && (holeRankMask & sm) !== 0) {
        outRankMask |= missing;
      }
    }

    if (outRankMask !== 0) {
      const outs = [];
      for (const c of rem) {
        if ((outRankMask & (1 << CARD_RANK[c])) !== 0) {
          outs.push(CARD_STR[c]);
        }
      }

      const numOutRanks = POPCOUNT_TABLE[outRankMask];
      let id = 'gutshot';
      let label = '卡顺听牌';

      if (numOutRanks >= 2) {
        let isOESD = false;
        for (let x = 0; x <= 8; x++) {
          const win = 0x0f << x;
          if ((allRankMask & win) === win && (holeRankMask & win) !== 0) {
            isOESD = true;
            break;
          }
        }
        id = isOESD ? 'open_ended' : 'double_gutshot';
        label = isOESD ? '两头顺听牌' : '双卡顺听牌';
      }

      draws.push({
        id,
        label,
        outsCount: outs.length,
        outs,
        ...calcDrawPcts(outs.length, isFlop)
      });
    }
  }

  // 3. Combined deduplicated summary
  const unionSet = new Set();
  const unionOuts = [];
  for (const d of draws) {
    for (const c of d.outs) {
      if (!unionSet.has(c)) {
        unionSet.add(c);
        unionOuts.push(c);
      }
    }
  }

  return {
    draws,
    combined: {
      outsCount: unionOuts.length,
      outs: unionOuts,
      ...calcDrawPcts(unionOuts.length, isFlop)
    }
  };
}

module.exports = {
  HAND_CATEGORIES,
  canonicalHandKey,
  bestHandUsingHole,
  analyzeHandOdds,
  analyzeDraws
};
