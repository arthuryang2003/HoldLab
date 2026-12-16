'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  HAND_CATEGORIES,
  canonicalHandKey,
  bestHandUsingHole,
  analyzeHandOdds,
  analyzeDraws
} = require('../src/games/poker/engine/handOdds');
const preflopTable = require('../src/games/poker/engine/preflopOddsTable.json');

test('canonicalHandKey formats pairs, suited, and offsuit consistently', () => {
  assert.equal(canonicalHandKey(['As', 'Ah']), 'AA');
  assert.equal(canonicalHandKey(['Qs', 'Ks']), 'KQs');
  assert.equal(canonicalHandKey(['Ks', 'Qs']), 'KQs');
  assert.equal(canonicalHandKey(['Ks', 'Qd']), 'KQo');
  assert.equal(canonicalHandKey(['2c', '7d']), '72o');
});

test('preflopOddsTable contains all 169 canonical hands', () => {
  assert.equal(Object.keys(preflopTable.hands).length, 169);
  assert.equal(preflopTable.meta.flopTotal, 19600);
});

test('K♠Q♠ preflop returns all 9 categories from royal_flush to one_pair in descending order', () => {
  const odds = analyzeHandOdds(['Ks', 'Qs'], []);
  assert.equal(odds.length, 9);
  assert.deepEqual(
    odds.map((o) => o.id),
    HAND_CATEGORIES.map((c) => c.id)
  );
  for (const entry of odds) {
    assert.equal(entry.achieved, false);
    assert.ok(entry.nextStreetPct > 0, `${entry.id} nextStreetPct should be > 0`);
    assert.ok(entry.riverPct > 0, `${entry.id} riverPct should be > 0`);
  }
});

test('K♠Q♦ preflop filters out royal_flush, straight_flush, flush and starts at quads', () => {
  const odds = analyzeHandOdds(['Ks', 'Qd'], []);
  const ids = odds.map((o) => o.id);
  assert.ok(!ids.includes('royal_flush'));
  assert.ok(!ids.includes('straight_flush'));
  assert.ok(!ids.includes('flush'));
  assert.equal(ids[0], 'quads');
  assert.deepEqual(ids, ['quads', 'full_house', 'straight', 'trips', 'two_pair', 'one_pair']);
});

test('bestHandUsingHole ignores board-only 5-card hands on river', () => {
  // Board has a Royal Flush in hearts, player holds Ks Qd (no hearts)
  const cat = bestHandUsingHole(['Ks', 'Qd'], ['Ah', 'Kh', 'Qh', 'Jh', 'Th']);
  // Best hand using at least 1 hole card is straight (using Ks or Qd with broadway) or two_pair, NOT royal_flush (9)
  assert.ok(cat < 5, `expected category < flush(5), got ${cat}`);
});

test('flop analysis marks achieved trips, filters lower pairs, and runs in < 50ms', () => {
  const start = performance.now();
  const odds = analyzeHandOdds(['As', 'Ad'], ['Ac', '7h', '2d']);
  const elapsed = performance.now() - start;

  assert.ok(elapsed < 50, `Flop analysis took ${elapsed.toFixed(2)}ms (>= 50ms)`);

  const ids = odds.map((o) => o.id);
  assert.ok(!ids.includes('two_pair'));
  assert.ok(!ids.includes('one_pair'));

  const trips = odds.find((o) => o.id === 'trips');
  assert.ok(trips);
  assert.equal(trips.achieved, true);
  assert.equal(trips.statusText, '已成');

  const quads = odds.find((o) => o.id === 'quads');
  assert.ok(quads);
  assert.equal(quads.achieved, false);
  assert.equal(quads.nextStreetHits, 1);
  assert.equal(quads.nextStreetTotal, 47);
  assert.equal(quads.riverHits, 46);
  assert.equal(quads.riverTotal, 1081);
});

test('turn analysis computes exact 46 river outcomes, outs <= 20, and runs in < 50ms', () => {
  const start = performance.now();
  const odds = analyzeHandOdds(['Th', '9h'], ['Qh', 'Js', '4h', '2c']);
  const elapsed = performance.now() - start;

  assert.ok(elapsed < 50, `Turn analysis took ${elapsed.toFixed(2)}ms (>= 50ms)`);

  const flush = odds.find((o) => o.id === 'flush');
  assert.ok(flush);
  assert.equal(flush.riverHits, 9);
  assert.equal(flush.riverTotal, 46);
  assert.equal(flush.outs.length, 9);

  const straight = odds.find((o) => o.id === 'straight');
  assert.ok(straight);
  // 8 straight cards (4 K, 4 8), minus Kh and 8h which make a flush (or straight flush)
  assert.equal(straight.riverHits, 6);
  assert.equal(straight.outs.length, 6);
});

test('river analysis returns only the single achieved category', () => {
  const odds = analyzeHandOdds(['As', 'Ks'], ['Qs', 'Js', 'Ts', '2c', '7d']);
  assert.equal(odds.length, 1);
  assert.equal(odds[0].id, 'royal_flush');
  assert.equal(odds[0].achieved, true);
  assert.equal(odds[0].statusText, '已成');

  const highCardOdds = analyzeHandOdds(['7s', '2d'], ['Ac', 'Kh', '9s', '5c', '3h']);
  assert.equal(highCardOdds.length, 0);
});

test('analyzeDraws identifies flush + open-ended straight draw with 15 deduplicated outs on Q♥J♠4♥ + T♥9♥', () => {
  const res = analyzeDraws(['Th', '9h'], ['Qh', 'Js', '4h']);
  assert.equal(res.draws.length, 2);

  const flushDraw = res.draws.find((d) => d.id === 'flush_draw');
  assert.ok(flushDraw);
  assert.equal(flushDraw.label, '同花听牌');
  assert.equal(flushDraw.outsCount, 9);

  const oesd = res.draws.find((d) => d.id === 'open_ended');
  assert.ok(oesd);
  assert.equal(oesd.label, '两头顺听牌');
  assert.equal(oesd.outsCount, 8);

  assert.equal(res.combined.outsCount, 15);
  assert.equal(res.combined.turnPct, 31.91);
  assert.equal(res.combined.riverPct, 54.12);
});

test('analyzeDraws identifies gutshot, double gutshot, and ignores board-only draws', () => {
  // Gutshot: AK on QJ2 needs T (4 outs)
  const gutshot = analyzeDraws(['As', 'Kd'], ['Qc', 'Jh', '2s']);
  assert.equal(gutshot.draws.length, 1);
  assert.equal(gutshot.draws[0].id, 'gutshot');
  assert.equal(gutshot.draws[0].outsCount, 4);

  // Double gutshot: K J on T 9 6 7? Let's use K,7 on J,T,9,6? Wait: K(13),J(11),T(10),9(9),7(7),6(6):
  // Wait: J-T-9-7-6 needs 8 (6-7-8-9-T); K-J-T-9 needs Q (9-T-J-Q-K). That's 8 outs (Q and 8) without 4-consecutive-to-both-ends!
  const dg = analyzeDraws(['Ks', '7d'], ['Jh', 'Tc', '9s', '6c']);
  assert.equal(dg.draws.length, 1);
  assert.equal(dg.draws[0].id, 'double_gutshot');
  assert.equal(dg.draws[0].outsCount, 8);

  // 4 hearts on board, 0 hearts in hand -> no flush draw
  const boardOnlyFlush = analyzeDraws(['As', 'Kd'], ['Qh', 'Jh', '4h', '2h']);
  assert.equal(boardOnlyFlush.draws.find((d) => d.id === 'flush_draw'), undefined);
});

test('board-only pairs/two-pairs/trips/quads do not count as hero made pair/two-pair when hole cards are just kickers', () => {
  const { bestHandUsingHole } = require('../src/games/poker/engine/handOdds');
  // Board has 7-7 and 7-7-2-2 while AK only acts as kicker -> 0 (HIGH_CARD)
  assert.equal(bestHandUsingHole(['As', 'Kd'], ['7c', '7h', '2s']), 0);
  assert.equal(bestHandUsingHole(['As', 'Kd'], ['7c', '7h', '2s', '2d', '9c']), 0);
  assert.equal(bestHandUsingHole(['As', 'Kd'], ['7c', '7h', '7s', '2d', '9c']), 0);

  // When hero pairs only K on paired board 7c 7h Ks -> counts as one pair (1), not two pair
  assert.equal(bestHandUsingHole(['As', 'Kd'], ['7c', '7h', 'Ks']), 1);
  // When both hole cards pair the board -> counts as two pair (2)
  assert.equal(bestHandUsingHole(['As', 'Kd'], ['Ac', 'Ks', '7h']), 2);

  // AKo preflop realistic made-pair / total river odds (not inflated by board pairs)
  const ako = analyzeHandOdds(['As', 'Kd'], []);
  const onePair = ako.find((e) => e.id === 'one_pair');
  assert.ok(onePair.nextStreetPct > 25 && onePair.nextStreetPct < 32, `AKo flop one-pair should be ~29%, got ${onePair.nextStreetPct}`);
  const totalRiver = ako.reduce((sum, e) => sum + e.riverPct, 0);
  assert.ok(totalRiver > 45 && totalRiver < 56, `AKo total river made-hand pct should be ~49%, got ${totalRiver}`);
});
