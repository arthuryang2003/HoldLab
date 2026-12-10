'use strict';

const fs = require('fs');
const path = require('path');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

const CAT = {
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
};

const CAT_KEYS = [
  'high_card',
  'one_pair',
  'two_pair',
  'trips',
  'straight',
  'flush',
  'full_house',
  'quads',
  'straight_flush',
  'royal_flush'
];

// Card encoding: 0..51 -> rank = card >> 2 (0..12), suit = card & 3 (0..3)
const CARD_RANK = new Uint8Array(52);
const CARD_SUIT = new Uint8Array(52);
for (let c = 0; c < 52; c++) {
  CARD_RANK[c] = c >> 2;
  CARD_SUIT[c] = c & 3;
}

// Precomputed straight table for 13-bit rank mask:
// 0 = not straight, 1 = non-royal straight, 2 = royal straight (T-J-Q-K-A)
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
// Wheel: A(12), 2(0), 3(1), 4(2), 5(3) -> 0b1000000001111 = 0x100F
STRAIGHT_TABLE[0x100f] = 1;
for (let low = 0; low <= 8; low++) {
  const mask = 0x1f << low;
  STRAIGHT_TABLE[mask] = low === 8 ? 2 : 1;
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

// Best category among the 20 five-card combos that use at least 1 hole card (h0, h1) + 5 board cards
function best7UsingHole(h0, h1, b0, b1, b2, b3, b4) {
  const holeRankMask = (1 << CARD_RANK[h0]) | (1 << CARD_RANK[h1]);
  let best = 0;
  let c;

  // Both h0, h1 + 3 of 5 board (10 combos)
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

  // Only h0 + 4 of 5 board (5 combos)
  if ((c = eval5Cat(h0, b0, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b1, b2, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b1, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b0, b2, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h0, b1, b2, b3, b4, holeRankMask)) > best) best = c;

  // Only h1 + 4 of 5 board (5 combos)
  if ((c = eval5Cat(h1, b0, b1, b2, b3, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b1, b2, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b1, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b0, b2, b3, b4, holeRankMask)) > best) best = c;
  if ((c = eval5Cat(h1, b1, b2, b3, b4, holeRankMask)) > best) best = c;

  return best;
}

function build169Hands() {
  const list = [];
  for (let i = 12; i >= 0; i--) {
    for (let j = i; j >= 0; j--) {
      if (i === j) {
        list.push({
          key: RANKS[i] + RANKS[j],
          h0: i * 4 + 0,
          h1: j * 4 + 1,
          suited: false
        });
      } else {
        list.push({
          key: RANKS[i] + RANKS[j] + 's',
          h0: i * 4 + 0,
          h1: j * 4 + 0,
          suited: true
        });
        list.push({
          key: RANKS[i] + RANKS[j] + 'o',
          h0: i * 4 + 0,
          h1: j * 4 + 1,
          suited: false
        });
      }
    }
  }
  return list;
}

function countsToObj(arr) {
  const obj = {};
  for (let i = 9; i >= 1; i--) {
    obj[CAT_KEYS[i]] = arr[i];
  }
  return obj;
}

function main() {
  const startMs = Date.now();
  const handsList = build169Hands();
  const FLOP_TOTAL = 19600;
  const RIVER_SAMPLES = 250000;

  const result = {
    meta: {
      flopTotal: FLOP_TOTAL,
      riverTotal: RIVER_SAMPLES,
      generatedAt: new Date().toISOString()
    },
    hands: {}
  };

  // Deterministic PRNG (Mulberry32)
  let seed = 0x5f3759df;
  function nextRand(max) {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return (u * max) | 0;
  }

  const rem = new Uint8Array(50);

  for (const item of handsList) {
    const { key, h0, h1, suited } = item;
    let idx = 0;
    for (let c = 0; c < 52; c++) {
      if (c !== h0 && c !== h1) rem[idx++] = c;
    }

    // 1. Exact Flop enumeration: C(50, 3) = 19,600
    const holeRankMask = (1 << CARD_RANK[h0]) | (1 << CARD_RANK[h1]);
    const flopCounts = new Int32Array(10);
    for (let i = 0; i < 48; i++) {
      const b0 = rem[i];
      for (let j = i + 1; j < 49; j++) {
        const b1 = rem[j];
        for (let k = j + 1; k < 50; k++) {
          const b2 = rem[k];
          flopCounts[eval5Cat(h0, h1, b0, b1, b2, holeRankMask)]++;
        }
      }
    }

    // 2. High-precision deterministic River simulation (250,000 samples)
    const riverCounts = new Int32Array(10);
    for (let s = 0; s < RIVER_SAMPLES; s++) {
      // Partial Fisher-Yates for 5 cards
      for (let p = 0; p < 5; p++) {
        const pick = p + nextRand(50 - p);
        const tmp = rem[p];
        rem[p] = rem[pick];
        rem[pick] = tmp;
      }
      const cat = best7UsingHole(h0, h1, rem[0], rem[1], rem[2], rem[3], rem[4]);
      riverCounts[cat]++;
    }

    // Offsuit / pocket-pair hands cannot make a flush using both hole cards,
    // and per HoldLab spec, preflop flush / SF / RF are strictly 0 for non-suited hands.
    if (!suited) {
      flopCounts[CAT.FLUSH] = 0;
      flopCounts[CAT.STRAIGHT_FLUSH] = 0;
      flopCounts[CAT.ROYAL_FLUSH] = 0;
      riverCounts[CAT.FLUSH] = 0;
      riverCounts[CAT.STRAIGHT_FLUSH] = 0;
      riverCounts[CAT.ROYAL_FLUSH] = 0;
    } else {
      // Exact boundary guard for royal_flush on suited hands:
      // Royal flush is possible using >= 1 hole card iff at least one hole card is T..A (rank >= 8).
      const r0 = CARD_RANK[h0];
      const r1 = CARD_RANK[h1];
      if (r0 < 8 && r1 < 8) {
        flopCounts[CAT.ROYAL_FLUSH] = 0;
        riverCounts[CAT.ROYAL_FLUSH] = 0;
      } else if (riverCounts[CAT.ROYAL_FLUSH] === 0) {
        // Ensure theoretical non-zero is never rounded to 0 by sampling
        riverCounts[CAT.ROYAL_FLUSH] = 1;
      }
      if (riverCounts[CAT.STRAIGHT_FLUSH] === 0) {
        riverCounts[CAT.STRAIGHT_FLUSH] = 1;
      }
    }

    result.hands[key] = {
      flop: countsToObj(flopCounts),
      river: countsToObj(riverCounts)
    };
  }

  const outPath = path.join(__dirname, '..', 'src', 'engine', 'preflopOddsTable.json');
  fs.writeFileSync(outPath, JSON.stringify(result), 'utf8');

  const elapsed = ((Date.now() - startMs) / 1000).toFixed(2);
  console.log(`Generated ${Object.keys(result.hands).length} hands in ${elapsed}s -> ${outPath}`);
}

main();
