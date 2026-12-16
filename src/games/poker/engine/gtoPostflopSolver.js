'use strict';

const protocol = require('../../../shared/protocol');
const { createDeck } = require('./deck');
const { CATEGORY, evaluateFive, evaluateHand } = require('./evaluator');
const { canonicalHandKey, getPreflopFrequencies } = require('./gtoPreflopData');

const RANK_VAL = {
  '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
  '9': 9, T: 10, J: 11, Q: 12, K: 13, A: 14
};

const MULTIWAY_LIMITATIONS =
  '当前为多人底池（3人及以上），开源求解器仅支持单挑 GTO 均衡，建议参考下方「本土实战策略」与「DeepSeek AI 教练」。';

function scoreToInt(score) {
  return (
    (score[0] || 0) * 1048576 +
    (score[1] || 0) * 65536 +
    (score[2] || 0) * 4096 +
    (score[3] || 0) * 256 +
    (score[4] || 0) * 16 +
    (score[5] || 0)
  );
}

function cardsConflict(c1, c2) {
  return c1[0] === c2[0] && c1[1] === c2[1]
    ? true
    : c1[0] === c2[1] && c1[1] === c2[0];
}

function sharesCard(combo, cardSet) {
  return cardSet.has(combo[0]) || cardSet.has(combo[1]);
}

function alignBetTarget(legalActions, rawTarget) {
  if (!legalActions || (!legalActions.canBet && !legalActions.canRaise)) return null;
  const minT = legalActions.minTargetStreetBet;
  const maxT = legalActions.maxTargetStreetBet;
  const unit = Math.max(1, Number(legalActions.betUnit) || 1);

  let candidate = Math.round(rawTarget / unit) * unit;
  if (candidate < minT) candidate = minT;
  if (candidate >= maxT * 0.9 || candidate > maxT) candidate = maxT;

  let preview = protocol.computeBetPreview(legalActions, candidate);
  if (!preview.valid) {
    preview = protocol.computeBetPreview(legalActions, minT);
    if (!preview.valid) preview = protocol.computeBetPreview(legalActions, maxT);
  }
  return preview.valid ? preview : null;
}

/**
 * Generates weighted 2-card combos from 169-hand preflop frequencies,
 * excluding board cards (and optionally heroCards), then downsamples to maxCombos
 * while preserving diverse strength tiers.
 */
function buildRangeCombos(boardSet, excludeSet, preflopContext, maxCombos = 44, forceFirstCombo = null) {
  const deck = createDeck().filter((c) => !boardSet.has(c) && !excludeSet.has(c));
  const candidates = [];

  for (let i = 0; i < deck.length; i++) {
    for (let j = i + 1; j < deck.length; j++) {
      const c1 = deck[i];
      const c2 = deck[j];
      const key = canonicalHandKey([c1, c2]);
      const [agg, call] = getPreflopFrequencies(key, preflopContext);
      const weight = Math.max(0.05, (agg + call) / 100);
      if (agg + call >= 10) {
        candidates.push({ cards: [c1, c2], weight, key });
      }
    }
  }

  // Fallback if range was too narrow
  if (candidates.length < 16) {
    for (let i = 0; i < deck.length; i++) {
      for (let j = i + 1; j < deck.length; j++) {
        candidates.push({ cards: [deck[i], deck[j]], weight: 0.25, key: canonicalHandKey([deck[i], deck[j]]) });
        if (candidates.length >= 48) break;
      }
      if (candidates.length >= 48) break;
    }
  }

  // Sort deterministically by weight desc, then canonical key, then pick evenly spaced
  candidates.sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key));
  const targetCount = forceFirstCombo ? maxCombos - 1 : maxCombos;
  const selected = [];

  if (forceFirstCombo) {
    selected.push({ cards: forceFirstCombo.slice(), weight: 1.0, key: canonicalHandKey(forceFirstCombo) });
  }

  if (candidates.length <= targetCount) {
    for (const c of candidates) {
      if (forceFirstCombo && cardsConflict(c.cards, forceFirstCombo)) continue;
      selected.push(c);
    }
  } else {
    const step = candidates.length / targetCount;
    for (let k = 0; k < targetCount; k++) {
      const idx = Math.min(candidates.length - 1, Math.floor(k * step));
      const c = candidates[idx];
      if (forceFirstCombo && cardsConflict(c.cards, forceFirstCombo)) continue;
      selected.push(c);
    }
  }

  return selected;
}

/**
 * Computes flop draw potential bonus for a 2-card hand on a 3-card flop.
 */
function computeFlopDrawBonus(holeCards, board) {
  const all = holeCards.concat(board);
  const suitCounts = { s: 0, h: 0, d: 0, c: 0 };
  for (const c of all) suitCounts[c[1]]++;
  const maxSuit = Math.max(suitCounts.s, suitCounts.h, suitCounts.d, suitCounts.c);

  let bonus = 0;
  if (maxSuit >= 5) bonus += 0; // already a flush
  else if (maxSuit === 4) bonus += 0.21; // flush draw
  else if (maxSuit === 3 && (holeCards[0][1] === holeCards[1][1])) bonus += 0.03; // backdoor flush

  // Straight draw detection
  const ranks = new Set(all.map((c) => RANK_VAL[c[0]]));
  if (ranks.has(14)) ranks.add(1); // wheel
  let maxWindow = 0;
  for (let start = 1; start <= 10; start++) {
    let cnt = 0;
    for (let r = start; r < start + 5; r++) {
      if (ranks.has(r)) cnt++;
    }
    if (cnt > maxWindow) maxWindow = cnt;
  }
  if (maxWindow === 4) {
    // Check if open-ended vs gutshot roughly
    let fourWindows = 0;
    for (let start = 1; start <= 10; start++) {
      let cnt = 0;
      for (let r = start; r < start + 5; r++) if (ranks.has(r)) cnt++;
      if (cnt === 4) fourWindows++;
    }
    bonus += fourWindows >= 2 ? 0.18 : 0.09;
  }

  // Overcards to board
  const maxBoard = Math.max(...board.map((c) => RANK_VAL[c[0]]));
  const h1 = RANK_VAL[holeCards[0][0]];
  const h2 = RANK_VAL[holeCards[1][0]];
  const overCount = (h1 > maxBoard ? 1 : 0) + (h2 > maxBoard ? 1 : 0);
  if (overCount === 2) bonus += 0.08;
  else if (overCount === 1) bonus += 0.035;

  return bonus;
}

/**
 * Builds H x V equity matrix and blocker mask (1 if no shared cards, 0 if blocked).
 */
function buildEquityMatrix(heroRange, villRange, board, phase) {
  const H = heroRange.length;
  const V = villRange.length;
  const eq = new Float64Array(H * V);
  const valid = new Uint8Array(H * V);

  for (let i = 0; i < H; i++) {
    const hc = heroRange[i].cards;
    for (let j = 0; j < V; j++) {
      const vc = villRange[j].cards;
      valid[i * V + j] =
        hc[0] === vc[0] || hc[0] === vc[1] || hc[1] === vc[0] || hc[1] === vc[1] ? 0 : 1;
    }
  }

  if (phase === 'river' && board.length >= 5) {
    const board5 = board.slice(0, 5);
    const hScores = new Int32Array(H);
    const vScores = new Int32Array(V);
    for (let i = 0; i < H; i++) hScores[i] = scoreToInt(evaluateHand(heroRange[i].cards.concat(board5)).score);
    for (let j = 0; j < V; j++) vScores[j] = scoreToInt(evaluateHand(villRange[j].cards.concat(board5)).score);

    for (let i = 0; i < H; i++) {
      for (let j = 0; j < V; j++) {
        const idx = i * V + j;
        if (!valid[idx]) continue;
        eq[idx] = hScores[i] > vScores[j] ? 1.0 : hScores[i] < vScores[j] ? 0.0 : 0.5;
      }
    }
    return { eq, valid };
  }

  if (phase === 'turn' && board.length >= 4) {
    const board4 = board.slice(0, 4);
    const boardSet = new Set(board4);
    const remaining = createDeck().filter((c) => !boardSet.has(c));
    // Sample 10 stratified river cards across ranks & suits
    const riverSample = [];
    const step = Math.max(1, Math.floor(remaining.length / 10));
    for (let k = 0; k < remaining.length && riverSample.length < 10; k += step) {
      riverSample.push(remaining[k]);
    }

    const R = riverSample.length;
    const hScores = Array.from({ length: R }, () => new Int32Array(H));
    const vScores = Array.from({ length: R }, () => new Int32Array(V));

    for (let r = 0; r < R; r++) {
      const rc = riverSample[r];
      const b5 = board4.concat([rc]);
      for (let i = 0; i < H; i++) {
        const hc = heroRange[i].cards;
        hScores[r][i] = hc[0] === rc || hc[1] === rc ? -1 : scoreToInt(evaluateHand(hc.concat(b5)).score);
      }
      for (let j = 0; j < V; j++) {
        const vc = villRange[j].cards;
        vScores[r][j] = vc[0] === rc || vc[1] === rc ? -1 : scoreToInt(evaluateHand(vc.concat(b5)).score);
      }
    }

    for (let i = 0; i < H; i++) {
      for (let j = 0; j < V; j++) {
        const idx = i * V + j;
        if (!valid[idx]) continue;
        let wins = 0;
        let cnt = 0;
        for (let r = 0; r < R; r++) {
          const hs = hScores[r][i];
          const vs = vScores[r][j];
          if (hs < 0 || vs < 0) continue;
          cnt++;
          if (hs > vs) wins += 1.0;
          else if (hs === vs) wins += 0.5;
        }
        eq[idx] = cnt > 0 ? wins / cnt : 0.5;
      }
    }
    return { eq, valid };
  }

  // Flop (3 board cards): fast made-hand + draw potential equity
  const board3 = board.slice(0, 3);
  const hEval = new Array(H);
  const vEval = new Array(V);
  const hDraw = new Float64Array(H);
  const vDraw = new Float64Array(V);

  for (let i = 0; i < H; i++) {
    const res = evaluateFive(heroRange[i].cards.concat(board3));
    hEval[i] = { scoreInt: scoreToInt(res.score), cat: res.category };
    hDraw[i] = computeFlopDrawBonus(heroRange[i].cards, board3);
  }
  for (let j = 0; j < V; j++) {
    const res = evaluateFive(villRange[j].cards.concat(board3));
    vEval[j] = { scoreInt: scoreToInt(res.score), cat: res.category };
    vDraw[j] = computeFlopDrawBonus(villRange[j].cards, board3);
  }

  for (let i = 0; i < H; i++) {
    for (let j = 0; j < V; j++) {
      const idx = i * V + j;
      if (!valid[idx]) continue;
      const hs = hEval[i].scoreInt;
      const vs = vEval[j].scoreInt;
      let base = hs > vs ? 0.82 : hs < vs ? 0.18 : 0.5;
      // Stronger made hands (trips+) dominate 1-pair/high-card even more
      const catDiff = hEval[i].cat - vEval[j].cat;
      if (catDiff >= 2) base = 0.92;
      else if (catDiff <= -2) base = 0.08;
      else if (hs > vs && hEval[i].cat === vEval[j].cat) base = 0.76;
      else if (hs < vs && hEval[i].cat === vEval[j].cat) base = 0.24;

      // Apply draw equity shift when behind or flipping
      let adj = base;
      if (hs < vs && hEval[i].cat < CATEGORY.STRAIGHT) adj += hDraw[i] * (vEval[j].cat >= CATEGORY.TRIPS ? 0.55 : 0.9);
      if (vs < hs && vEval[j].cat < CATEGORY.STRAIGHT) adj -= vDraw[j] * (hEval[i].cat >= CATEGORY.TRIPS ? 0.55 : 0.9);
      eq[idx] = Math.max(0.03, Math.min(0.97, adj));
    }
  }
  return { eq, valid };
}

/**
 * Regret Matching+ on a single info-set vector.
 */
function regretMatchPlus(regret, offset, numActions, out) {
  let sum = 0;
  for (let a = 0; a < numActions; a++) {
    const r = regret[offset + a];
    const pos = r > 0 ? r : 0;
    out[a] = pos;
    sum += pos;
  }
  if (sum > 1e-12) {
    for (let a = 0; a < numActions; a++) out[a] /= sum;
  } else {
    const u = 1 / numActions;
    for (let a = 0; a < numActions; a++) out[a] = u;
  }
}

/**
 * Runs Discounted CFR+ (alpha=1.5, beta=0, gamma=2) on the 2-player postflop street game.
 */
function runDcfrPlus({
  rootActions,
  pot,
  callAmount,
  effectiveStack,
  heroRange,
  villRange,
  eq,
  valid,
  iterations = 220
}) {
  const H = heroRange.length;
  const V = villRange.length;
  const A = rootActions.length;

  // Joint prior probability matrix P[i*V + j]
  const prior = new Float64Array(H * V);
  let priorSum = 0;
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < V; j++) {
      const idx = i * V + j;
      if (!valid[idx]) continue;
      const w = heroRange[i].weight * villRange[j].weight;
      prior[idx] = w;
      priorSum += w;
    }
  }
  if (priorSum > 0) {
    for (let k = 0; k < prior.length; k++) prior[k] /= priorSum;
  }

  // Root info-set for Hero: H x A
  const heroRootReg = new Float64Array(H * A);
  const heroRootSum = new Float64Array(H * A);

  // Villain response info-sets for each non-terminal Hero action (e.g. check, bet, raise)
  // When Hero checks: Villain has [check, betSmall, betBig] (3 actions)
  // When Hero bets: Villain has [fold, call, raise] (3 actions)
  // When Hero raises: Villain has [fold, call] (2 actions)
  const villNodes = rootActions.map((act) => {
    if (act.actionType === 'fold' || act.actionType === 'call') return null;
    if (act.actionType === 'check') {
      const bSmall = Math.min(effectiveStack, Math.max(1, Math.round(pot * 0.33)));
      const bBig = Math.min(effectiveStack, Math.max(bSmall, Math.round(pot * 0.75)));
      const opts = [{ kind: 'check', addV: 0 }];
      if (bSmall > 0) opts.push({ kind: 'bet', addV: bSmall });
      if (bBig > bSmall) opts.push({ kind: 'bet', addV: bBig });
      return {
        opts,
        reg: new Float64Array(V * opts.length),
        sum: new Float64Array(V * opts.length),
        // Hero defense vs Villain bet: [fold, call]
        heroDefReg: new Float64Array(H * opts.length * 2)
      };
    }
    // Hero bet or raise
    const opts = [{ kind: 'fold' }, { kind: 'call', addV: Math.max(0, act.addHero - callAmount) }];
    if (act.actionType === 'bet' && act.addHero < effectiveStack * 0.7) {
      const rSize = Math.min(effectiveStack, Math.round(act.addHero * 2.6));
      if (rSize > act.addHero) opts.push({ kind: 'raise', addV: rSize });
    }
    return {
      opts,
      reg: new Float64Array(V * opts.length),
      sum: new Float64Array(V * opts.length),
      heroDefReg: new Float64Array(H * opts.length * 2)
    };
  });

  const heroStrat = new Float64Array(H * A);
  const villStrat = new Float64Array(V * 4);
  const heroDefStrat = new Float64Array(H * 2);
  const tmpA = new Float64Array(Math.max(4, A));

  const evHeroAction = new Float64Array(H * V);
  const evVillAction = new Float64Array(H * V * 4);

  for (let t = 1; t <= iterations; t++) {
    const tPow15 = Math.pow(t, 1.5);
    const posDisc = tPow15 / (tPow15 + 1);
    const negDisc = 0.5; // beta = 0 -> t^0 / (t^0 + 1) = 0.5
    const stratWeight = t * t; // gamma = 2

    // 1. Compute Hero root strategies
    for (let i = 0; i < H; i++) {
      regretMatchPlus(heroRootReg, i * A, A, tmpA);
      for (let a = 0; a < A; a++) heroStrat[i * A + a] = tmpA[a];
    }

    // 2. Evaluate each Hero root action
    const rootNodeEv = new Float64Array(H * V);
    const actionEvPerPair = new Array(A);

    for (let a = 0; a < A; a++) {
      const act = rootActions[a];
      const pairEv = new Float64Array(H * V);
      actionEvPerPair[a] = pairEv;

      if (act.actionType === 'fold') {
        // Hero gets 0
        continue;
      }

      if (act.actionType === 'call') {
        const finalPot = pot + callAmount;
        for (let k = 0; k < H * V; k++) {
          if (!valid[k]) continue;
          pairEv[k] = eq[k] * finalPot - callAmount;
        }
        continue;
      }

      // Non-terminal action: Villain responds
      const vn = villNodes[a];
      const nv = vn.opts.length;

      for (let j = 0; j < V; j++) {
        regretMatchPlus(vn.reg, j * nv, nv, tmpA);
        for (let b = 0; b < nv; b++) villStrat[j * nv + b] = tmpA[b];
      }

      for (let b = 0; b < nv; b++) {
        const vOpt = vn.opts[b];
        const bOffset = b * H * V;

        if (vOpt.kind === 'fold') {
          for (let k = 0; k < H * V; k++) {
            evVillAction[bOffset + k] = valid[k] ? pot : 0;
          }
        } else if (vOpt.kind === 'check') {
          for (let k = 0; k < H * V; k++) {
            evVillAction[bOffset + k] = valid[k] ? eq[k] * pot : 0;
          }
        } else if (vOpt.kind === 'call') {
          const finalPot = pot + act.addHero + vOpt.addV;
          for (let k = 0; k < H * V; k++) {
            evVillAction[bOffset + k] = valid[k] ? eq[k] * finalPot - act.addHero : 0;
          }
        } else {
          // Villain bet (after check) or raise (after bet): Hero faces [fold, call]
          const defBase = b * H * 2;
          for (let i = 0; i < H; i++) {
            regretMatchPlus(vn.heroDefReg, defBase + i * 2, 2, tmpA);
            heroDefStrat[i * 2] = tmpA[0];
            heroDefStrat[i * 2 + 1] = tmpA[1];
          }
          const addToCall = Math.max(0, vOpt.addV - act.addHero);
          const finalPot = pot + act.addHero + vOpt.addV + addToCall;

          for (let i = 0; i < H; i++) {
            const pFold = heroDefStrat[i * 2];
            const pCall = heroDefStrat[i * 2 + 1];
            let regFold = 0;
            let regCall = 0;
            const reachH = heroStrat[i * A + a];

            for (let j = 0; j < V; j++) {
              const idx = i * V + j;
              if (!valid[idx]) continue;
              const pReachV = prior[idx] * villStrat[j * nv + b] * reachH;
              const evF = -act.addHero; // Hero loses what was put in on this node
              const evC = eq[idx] * finalPot - (act.addHero + addToCall);
              const evMix = pFold * evF + pCall * evC;
              evVillAction[bOffset + idx] = evMix;
              regFold += pReachV * (evF - evMix);
              regCall += pReachV * (evC - evMix);
            }

            const rIdx = defBase + i * 2;
            const r0 = vn.heroDefReg[rIdx];
            const r1 = vn.heroDefReg[rIdx + 1];
            vn.heroDefReg[rIdx] = Math.max(0, (r0 > 0 ? r0 * posDisc : r0 * negDisc) + regFold);
            vn.heroDefReg[rIdx + 1] = Math.max(0, (r1 > 0 ? r1 * posDisc : r1 * negDisc) + regCall);
          }
        }
      }

      // Aggregate Villain EV & update Villain regrets (Villain minimizes Hero EV -> maximizes pot - HeroEV)
      for (let i = 0; i < H; i++) {
        for (let j = 0; j < V; j++) {
          const idx = i * V + j;
          if (!valid[idx]) continue;
          let mix = 0;
          for (let b = 0; b < nv; b++) {
            mix += villStrat[j * nv + b] * evVillAction[b * H * V + idx];
          }
          pairEv[idx] = mix;
        }
      }

      for (let j = 0; j < V; j++) {
        for (let b = 0; b < nv; b++) {
          let instRegV = 0;
          const bOffset = b * H * V;
          for (let i = 0; i < H; i++) {
            const idx = i * V + j;
            if (!valid[idx]) continue;
            const w = prior[idx] * heroStrat[i * A + a];
            // Villain gain = -(Hero EV)
            instRegV += w * (pairEv[idx] - evVillAction[bOffset + idx]);
          }
          const rIdx = j * nv + b;
          const prev = vn.reg[rIdx];
          vn.reg[rIdx] = Math.max(0, (prev > 0 ? prev * posDisc : prev * negDisc) + instRegV);
          vn.sum[rIdx] += stratWeight * villStrat[j * nv + b];
        }
      }
    }

    // 3. Aggregate Hero root EV & update Hero regrets + strategySum
    for (let i = 0; i < H; i++) {
      for (let j = 0; j < V; j++) {
        const idx = i * V + j;
        if (!valid[idx]) continue;
        let mix = 0;
        for (let a = 0; a < A; a++) {
          mix += heroStrat[i * A + a] * actionEvPerPair[a][idx];
        }
        rootNodeEv[idx] = mix;
      }

      for (let a = 0; a < A; a++) {
        let instRegH = 0;
        const pairEv = actionEvPerPair[a];
        for (let j = 0; j < V; j++) {
          const idx = i * V + j;
          if (!valid[idx]) continue;
          instRegH += prior[idx] * (pairEv[idx] - rootNodeEv[idx]);
        }
        const rIdx = i * A + a;
        const prev = heroRootReg[rIdx];
        heroRootReg[rIdx] = Math.max(0, (prev > 0 ? prev * posDisc : prev * negDisc) + instRegH);
        heroRootSum[rIdx] += stratWeight * heroStrat[rIdx];
      }
    }
  }

  // Extract Hero's actual hand (index 0) average strategy
  const avg = new Float64Array(A);
  let sum = 0;
  for (let a = 0; a < A; a++) {
    avg[a] = heroRootSum[a];
    sum += avg[a];
  }
  if (sum > 0) {
    for (let a = 0; a < A; a++) avg[a] /= sum;
  } else {
    for (let a = 0; a < A; a++) avg[a] = 1 / A;
  }

  return Array.from(avg);
}

/**
 * Normalizes float probabilities into integer percentages summing to 100.
 */
function normalizePercentages(probs) {
  const scaled = probs.map((p) => Math.max(0, p) * 100);
  const total = scaled.reduce((s, x) => s + x, 0);
  if (total <= 0) return probs.map((_, i) => (i === 0 ? 100 : 0));
  const floored = scaled.map((x) => Math.floor(x));
  let rem = 100 - floored.reduce((s, x) => s + x, 0);
  const order = scaled.map((_, i) => i).sort((a, b) => (scaled[b] - floored[b]) - (scaled[a] - floored[a]));
  for (let k = 0; k < rem; k++) floored[order[k]] += 1;
  return floored;
}

/**
 * Runs Discounted CFR+ on a multiway (N >= 3 active players) postflop spot.
 * Explicitly accounts for joint fold probability (must fold all N-1 opponents)
 * and multiway equity decay against multiple callers.
 */
function runMultiwayDcfrPlus({
  rootActions,
  pot,
  callAmount,
  heroRange,
  villRange,
  eq,
  valid,
  numOpponents,
  iterations = 180
}) {
  const H = heroRange.length;
  const V = villRange.length;
  const A = rootActions.length;

  const prior = new Float64Array(H * V);
  let priorSum = 0;
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < V; j++) {
      const idx = i * V + j;
      if (!valid[idx]) continue;
      const w = heroRange[i].weight * villRange[j].weight;
      prior[idx] = w;
      priorSum += w;
    }
  }
  if (priorSum > 0) {
    for (let k = 0; k < prior.length; k++) prior[k] /= priorSum;
  }

  // Hero's average pairwise equity for each hand i, and scaled multiway equity vs k callers.
  const heroAvgEq = new Float64Array(H);
  for (let i = 0; i < H; i++) {
    let wSum = 0;
    let eqSum = 0;
    for (let j = 0; j < V; j++) {
      const idx = i * V + j;
      if (!valid[idx]) continue;
      const w = villRange[j].weight;
      eqSum += eq[idx] * w;
      wSum += w;
    }
    heroAvgEq[i] = wSum > 0 ? eqSum / wSum : 0.5;
  }

  const heroRootReg = new Float64Array(H * A);
  const heroRootSum = new Float64Array(H * A);
  const heroStrat = new Float64Array(H * A);

  // Representative opponent defense frequency against each aggressive Hero action.
  const villRespReg = new Float64Array(A * V * 2);
  const villRespSum = new Float64Array(A * V * 2);
  const villStrat = new Float64Array(V * 2);

  const tmpA = new Float64Array(Math.max(4, A));
  const actionEvPerHero = Array.from({ length: A }, () => new Float64Array(H));
  const rootEvPerHero = new Float64Array(H);

  const alpha = 1.5;
  const beta = 0;
  const gamma = 2;

  for (let iter = 1; iter <= iterations; iter++) {
    const tPos = Math.pow(iter, alpha);
    const posDisc = tPos / (tPos + 1);
    const tNeg = Math.pow(iter, beta);
    const negDisc = tNeg / (tNeg + 1);
    const stratWeight = Math.pow(iter / (iter + 1), gamma);

    for (let i = 0; i < H; i++) {
      regretMatchPlus(heroRootReg, i * A, A, tmpA);
      for (let a = 0; a < A; a++) heroStrat[i * A + a] = tmpA[a];
    }

    for (let a = 0; a < A; a++) {
      const act = rootActions[a];
      const evArr = actionEvPerHero[a];

      if (act.actionType === protocol.ACTION_TYPES.FOLD) {
        evArr.fill(0);
        continue;
      }

      if (act.actionType === protocol.ACTION_TYPES.CHECK) {
        for (let i = 0; i < H; i++) {
          const checkMultiEq = Math.pow(Math.max(0.01, heroAvgEq[i]), Math.max(1, numOpponents * 0.72));
          evArr[i] = checkMultiEq * pot;
        }
        continue;
      }

      if (act.actionType === protocol.ACTION_TYPES.CALL) {
        const totalPot = pot + act.addHero;
        // At least 1 opponent already bet; others may call or check behind.
        const effectiveCallers = 1 + Math.max(0, numOpponents - 1) * 0.25;
        for (let i = 0; i < H; i++) {
          const multiEq = Math.pow(Math.max(0.01, heroAvgEq[i]), effectiveCallers);
          evArr[i] = multiEq * totalPot - act.addHero;
        }
        continue;
      }

      // Aggressive action (bet or raise): model N-1 opponents deciding fold vs call
      const vBase = a * V * 2;
      let totalVWeight = 0;
      let avgCallProb = 0;
      for (let j = 0; j < V; j++) {
        regretMatchPlus(villRespReg, vBase + j * 2, 2, tmpA);
        villStrat[j * 2] = tmpA[0]; // fold
        villStrat[j * 2 + 1] = tmpA[1]; // call
        avgCallProb += villRange[j].weight * tmpA[1];
        totalVWeight += villRange[j].weight;
      }
      avgCallProb = totalVWeight > 0 ? avgCallProb / totalVWeight : 0.4;

      const allFoldProb = Math.pow(Math.max(0, 1 - avgCallProb), numOpponents);
      const expectedCallersWhenCalled = 1 + Math.max(0, numOpponents - 1) * avgCallProb * 0.65;
      const toCallForVillain = Math.max(0, act.addHero - callAmount);
      const potIfCalled = pot + act.addHero + toCallForVillain * expectedCallersWhenCalled;

      for (let i = 0; i < H; i++) {
        let calledEqSum = 0;
        let calledWeightSum = 0;
        for (let j = 0; j < V; j++) {
          const idx = i * V + j;
          if (!valid[idx]) continue;
          const w = villRange[j].weight * villStrat[j * 2 + 1];
          calledEqSum += eq[idx] * w;
          calledWeightSum += w;
        }
        const eqVsCaller = calledWeightSum > 1e-9 ? calledEqSum / calledWeightSum : heroAvgEq[i];
        const multiCalledEq = Math.pow(Math.max(0.01, eqVsCaller), expectedCallersWhenCalled);
        const evFoldAll = pot;
        const evCalled = multiCalledEq * potIfCalled - act.addHero;
        evArr[i] = allFoldProb * evFoldAll + (1 - allFoldProb) * evCalled;
      }

      // Update opponent defense regrets vs Hero's betting range
      const villPotOddsPot = pot + act.addHero + toCallForVillain;
      for (let j = 0; j < V; j++) {
        let regFold = 0;
        let regCall = 0;
        const pFold = villStrat[j * 2];
        const pCall = villStrat[j * 2 + 1];
        for (let i = 0; i < H; i++) {
          const idx = i * V + j;
          if (!valid[idx]) continue;
          const w = prior[idx] * heroStrat[i * A + a];
          const vEq = 1 - eq[idx];
          const evF = 0;
          const evC = vEq * villPotOddsPot - toCallForVillain;
          const evMix = pFold * evF + pCall * evC;
          regFold += w * (evF - evMix);
          regCall += w * (evC - evMix);
        }
        const rIdx = vBase + j * 2;
        const r0 = villRespReg[rIdx];
        const r1 = villRespReg[rIdx + 1];
        villRespReg[rIdx] = Math.max(0, (r0 > 0 ? r0 * posDisc : r0 * negDisc) + regFold);
        villRespReg[rIdx + 1] = Math.max(0, (r1 > 0 ? r1 * posDisc : r1 * negDisc) + regCall);
        villRespSum[rIdx] += stratWeight * pFold;
        villRespSum[rIdx + 1] += stratWeight * pCall;
      }
    }

    for (let i = 0; i < H; i++) {
      let mix = 0;
      for (let a = 0; a < A; a++) {
        mix += heroStrat[i * A + a] * actionEvPerHero[a][i];
      }
      rootEvPerHero[i] = mix;
      for (let a = 0; a < A; a++) {
        const instReg = actionEvPerHero[a][i] - rootEvPerHero[i];
        const rIdx = i * A + a;
        const prev = heroRootReg[rIdx];
        heroRootReg[rIdx] = Math.max(0, (prev > 0 ? prev * posDisc : prev * negDisc) + instReg);
        heroRootSum[rIdx] += stratWeight * heroStrat[rIdx];
      }
    }
  }

  const avg = new Float64Array(A);
  let sum = 0;
  for (let a = 0; a < A; a++) {
    avg[a] = heroRootSum[a];
    sum += avg[a];
  }
  if (sum > 0) {
    for (let a = 0; a < A; a++) avg[a] /= sum;
  } else {
    for (let a = 0; a < A; a++) avg[a] = 1 / A;
  }

  return { probs: Array.from(avg), heroAvgEq: heroAvgEq[0] };
}

/**
 * Solves a heads-up or multiway postflop spot using Discounted CFR+.
 */
function solvePostflopGto(input = {}) {
  const t0 = Date.now();
  const view = input && input.phase ? input : input?.view || input;

  if (!view || typeof view !== 'object') {
    return {
      source: 'GTO 翻后求解器',
      matched: false,
      actions: [],
      spotLabel: '无效局面',
      limitations: '缺少有效的牌桌状态输入。'
    };
  }

  const seats = Array.isArray(view.seats) ? view.seats.filter(Boolean) : [];
  const hasCardsFlag = seats.some((s) => typeof s.hasCards === 'boolean');
  const activeSeats = seats.filter((s) => {
    if (s.folded || s.inHand === false) return false;
    if (hasCardsFlag) return s.hasCards || (Array.isArray(s.holeCards) && s.holeCards.length === 2);
    return true;
  });

  const simulatedPlayerCount = input.simulatedPlayerCount;
  const simulated = Number.isInteger(simulatedPlayerCount) &&
    simulatedPlayerCount >= 2 && simulatedPlayerCount <= protocol.MAX_SEATS;
  const activeCount = simulated ? simulatedPlayerCount : Math.max(2, activeSeats.length);
  const isMultiway = activeCount >= 3;

  const phase = view.phase;
  if (!['flop', 'turn', 'river'].includes(phase)) {
    return {
      source: 'GTO 翻后求解器',
      matched: false,
      actions: [],
      spotLabel: '非翻后阶段',
      limitations: '仅在翻牌（Flop）、转牌（Turn）与河牌（River）阶段运行实时求解器。'
    };
  }

  const viewerSeat = input.seatIndex ?? view.viewerSeat ?? view.actingSeat;
  const heroSeatObj = seats.find((s) => s.seatIndex === viewerSeat);
  const opponents = activeSeats.filter((s) => s.seatIndex !== viewerSeat);
  const heroCards = input.holeCards || heroSeatObj?.holeCards;
  const board = Array.isArray(view.board) ? view.board : [];

  if (!Array.isArray(heroCards) || heroCards.length !== 2 || board.length < 3) {
    return {
      source: 'GTO 翻后求解器',
      matched: false,
      actions: [],
      spotLabel: '牌面信息不足',
      limitations: '需要完整两张底牌与至少三张公共牌。'
    };
  }

  const legal = input.legalActions || view.legalActions;
  if (!legal) {
    return {
      source: 'GTO 翻后求解器',
      matched: false,
      actions: [],
      spotLabel: '非行动回合',
      limitations: '当前未轮到本方行动，无可用合法动作。'
    };
  }

  const bigBlind = Number(view.config?.bigBlind || protocol.DEFAULT_CONFIG.bigBlind);
  const pot = Math.max(bigBlind, Number(view.pot) || bigBlind);
  const callAmount = Math.max(0, Number(legal.callAmount) || 0);
  const heroStack = Math.max(0, Number(legal.myStack ?? heroSeatObj?.stack ?? bigBlind * 50));
  const villStack = Math.max(0, ...opponents.map((seat) => Number(seat.stack ?? heroStack) || 0));
  const effectiveStack = Math.max(callAmount, Math.min(heroStack, villStack + callAmount));

  // Determine SRP vs 3-Bet pot & IP/OOP
  const logs = Array.isArray(view.actionLog) ? view.actionLog : [];
  const preflopRaises = logs.filter((e) => e && e.phase === 'preflop' && (e.actionType === 'raise' || e.actionType === 'bet')).length;
  const is3BetPot = preflopRaises >= 2 || pot > bigBlind * 13;
  const tableSpan = 1 + Math.max(0, ...seats.map((seat) => seat.seatIndex));
  const postflopOrder = (seatIndex) => seatIndex > view.buttonSeat ? seatIndex : seatIndex + tableSpan;
  const heroIsIP = Number.isInteger(view.buttonSeat) && opponents.length > 0 &&
    opponents.every((seat) => postflopOrder(seat.seatIndex) < postflopOrder(viewerSeat));

  // Build abstract betting tree root actions aligned with legalActions
  const rootActions = [];
  const seenTargets = new Set();

  if (legal.canCheck) {
    rootActions.push({ label: '过牌', actionType: protocol.ACTION_TYPES.CHECK, addHero: 0 });
    if (legal.canBet) {
      const myBet = legal.myStreetBet || 0;
      const p33 = alignBetTarget(legal, myBet + pot * 0.33);
      const p75 = alignBetTarget(legal, myBet + pot * 0.75);
      const spr = pot > 0 ? effectiveStack / pot : 10;
      const pAll = spr <= 4.0 ? alignBetTarget(legal, legal.maxTargetStreetBet) : null;

      for (const prev of [p33, p75, pAll]) {
        if (prev && !seenTargets.has(prev.targetStreetBet)) {
          seenTargets.add(prev.targetStreetBet);
          rootActions.push({
            label: prev.buttonText,
            actionType: prev.actionType,
            targetStreetBet: prev.targetStreetBet,
            addHero: prev.additionalChips
          });
        }
      }
    }
  } else if (legal.canCall) {
    rootActions.push({ label: '弃牌', actionType: protocol.ACTION_TYPES.FOLD, addHero: 0 });
    rootActions.push({
      label: callAmount > 0 ? `跟注 ${callAmount}` : '跟注',
      actionType: protocol.ACTION_TYPES.CALL,
      addHero: callAmount
    });
    if (legal.canRaise) {
      const curBet = Number(view.currentBet) || (legal.myStreetBet || 0) + callAmount;
      const r25 = alignBetTarget(legal, curBet + Math.max(callAmount * 2.5, pot * 0.65));
      const spr = pot > 0 ? effectiveStack / pot : 10;
      const rAll = spr <= 3.5 ? alignBetTarget(legal, legal.maxTargetStreetBet) : null;
      for (const prev of [r25, rAll]) {
        if (prev && !seenTargets.has(prev.targetStreetBet)) {
          seenTargets.add(prev.targetStreetBet);
          rootActions.push({
            label: prev.buttonText,
            actionType: prev.actionType,
            targetStreetBet: prev.targetStreetBet,
            addHero: prev.additionalChips
          });
        }
      }
    }
  } else {
    rootActions.push({ label: '弃牌', actionType: protocol.ACTION_TYPES.FOLD, addHero: 0 });
  }

  // Build prior ranges & equity matrix
  const boardSet = new Set(board);
  const heroSet = new Set(heroCards);
  const heroCtx = is3BetPot
    ? { scenario: 'vs3Bet', position: heroIsIP ? 'BTN' : 'CO', threeBettorPosition: 'BB' }
    : { scenario: heroIsIP ? 'open' : 'vsOpen', position: heroIsIP ? 'BTN' : 'BB', openerPosition: 'BTN' };
  const villCtx = is3BetPot
    ? { scenario: 'vsOpen', position: heroIsIP ? 'BB' : 'BTN', openerPosition: 'CO' }
    : { scenario: heroIsIP ? 'vsOpen' : 'open', position: heroIsIP ? 'BB' : 'BTN', openerPosition: 'BTN' };

  const heroRange = buildRangeCombos(boardSet, new Set(), heroCtx, 42, heroCards);
  const villRange = buildRangeCombos(boardSet, heroSet, villCtx, 42, null);

  const { eq, valid } = buildEquityMatrix(heroRange, villRange, board, phase);

  // Condition Villain's range when Villain has already bet (polarized betting range)
  if (callAmount > 0) {
    const H = heroRange.length;
    const V = villRange.length;
    for (let j = 0; j < V; j++) {
      let hEqSum = 0;
      let cnt = 0;
      for (let i = 0; i < H; i++) {
        if (valid[i * V + j]) {
          hEqSum += eq[i * V + j];
          cnt++;
        }
      }
      const vAvgEq = cnt > 0 ? 1 - hEqSum / cnt : 0.5;
      if (vAvgEq >= 0.58) villRange[j].weight *= 2.5;
      else if (vAvgEq >= 0.30) villRange[j].weight *= 0.35;
      else villRange[j].weight *= 0.65;
    }
  }

  const iterations = Math.max(150, Math.min(300, Number(input.iterations) || (isMultiway ? 180 : 220)));

  let probs;
  let multiwayAvgEq = null;
  if (isMultiway) {
    const mw = runMultiwayDcfrPlus({
      rootActions,
      pot,
      callAmount,
      heroRange,
      villRange,
      eq,
      valid,
      numOpponents: activeCount - 1,
      iterations
    });
    probs = mw.probs;
    multiwayAvgEq = mw.heroAvgEq;
  } else {
    probs = runDcfrPlus({
      rootActions,
      pot,
      callAmount,
      effectiveStack,
      heroRange,
      villRange,
      eq,
      valid,
      iterations
    });
  }

  const pcts = normalizePercentages(probs);
  const combined = rootActions
    .map((act, idx) => ({
      label: act.label,
      actionType: act.actionType,
      ...(act.targetStreetBet !== undefined ? { targetStreetBet: act.targetStreetBet } : {}),
      freqPct: pcts[idx]
    }))
    .filter((a) => a.freqPct >= 1)
    .sort((a, b) => b.freqPct - a.freqPct);

  const finalSum = combined.reduce((s, a) => s + a.freqPct, 0);
  if (combined.length > 0 && finalSum !== 100) {
    combined[0].freqPct += 100 - finalSum;
  }

  const phaseTitle = phase === 'flop' ? 'Flop' : phase === 'turn' ? 'Turn' : 'River';
  const poolLabel = isMultiway ? `${activeCount}人池` : '单挑';
  const spotLabel = `${phaseTitle} ${poolLabel} · ${legal.canCheck ? '主动行动' : '面对下注'}`;
  const primary = combined[0] || { label: '过牌', freqPct: 100 };

  // Compute Hero's average equity against Villain's range for explanation
  let avgEqPct;
  if (isMultiway && multiwayAvgEq != null) {
    const estMultiEq = Math.pow(Math.max(0.01, multiwayAvgEq), Math.max(1, (activeCount - 1) * 0.72));
    avgEqPct = Math.round(estMultiEq * 100);
  } else {
    let eqSum = 0;
    let eqCnt = 0;
    const V = villRange.length;
    for (let j = 0; j < V; j++) {
      if (valid[j]) {
        eqSum += eq[j];
        eqCnt++;
      }
    }
    avgEqPct = eqCnt > 0 ? Math.round((eqSum / eqCnt) * 100) : 50;
  }
  const solveMs = Math.max(1, Date.now() - t0);

  return {
    source: 'GTO 翻后求解器',
    matched: true,
    multiway: isMultiway,
    activeCount,
    simulated,
    spotLabel: simulated ? `试算 · ${spotLabel}` : spotLabel,
    iterations,
    solveMs,
    actions: combined,
    summary: isMultiway
      ? `${activeCount}人底池模型胜率约 ${avgEqPct}%，DCFR+（${iterations} 轮）推荐以「${primary.label} (${primary.freqPct}%)」为主频决策。`
      : `当前手牌对抗对手范围平均胜率约 ${avgEqPct}%，DCFR+（${iterations} 轮）推荐以「${primary.label} (${primary.freqPct}%)」为主频决策。`,
    reason: `${is3BetPot ? '3-Bet 底池' : '单次加注底池'} · ${isMultiway ? `${activeCount}人底池 · ` : ''}${heroIsIP ? '有利位置 (IP)' : '不利位置 (OOP)'}，基于阻断牌与抽象下注树在 ${solveMs}ms 内收敛。`,
    limitations: [
      simulated ? '按指定人数试算，沿用本手牌面、底池与合法动作。' : '',
      isMultiway ? `${activeCount} 人模型使用同一先验对手范围及近似联合概率，省略逐座行动与边池。`
        : '基于先验范围与抽象下注树的实时 DCFR+ 近似均衡解。'
    ].join('')
  };
}

module.exports = {
  solvePostflopGto,
  MULTIWAY_LIMITATIONS
};
