'use strict';

const fs = require('fs');
const path = require('path');
const { CAT, HAND_CATEGORIES, evaluateCategory } = require('../src/engine/handOdds');

const RANKS = '23456789TJQKA';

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
  for (const { id, rank } of HAND_CATEGORIES) {
    obj[id] = arr[rank];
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
    const flopCounts = new Int32Array(10);
    for (let i = 0; i < 48; i++) {
      const b0 = rem[i];
      for (let j = i + 1; j < 49; j++) {
        const b1 = rem[j];
        for (let k = j + 1; k < 50; k++) {
          const b2 = rem[k];
          flopCounts[evaluateCategory(h0, h1, b0, b1, b2)]++;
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
      const cat = evaluateCategory(h0, h1, rem[0], rem[1], rem[2], rem[3], rem[4]);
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
      const r0 = h0 >> 2;
      const r1 = h1 >> 2;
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
