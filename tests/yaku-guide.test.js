const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const core = require('@kobalab/majiang-core');

test('Japanese guide covers engine yaku and uses legal example tiles', async () => {
  const { yaku } = await import('../src/games/mahjong/client/yaku.js');
  const engine = fs.readFileSync(require('node:path').join(require('node:path').dirname(require.resolve('@kobalab/majiang-core')), 'hule.js'), 'utf8');
  const names = new Set(engine.matchAll(/\{\s*name:\s*'([^']+)'/g).map(match => match[1]));
  assert.equal(yaku.length, names.size - 3 - 2);
  assert.equal(new Set(yaku.map(entry => entry.name)).size, yaku.length);
  for (const entry of yaku) {
    assert.ok(entry.description);
    const counts = new Map();
    for (const group of entry.example.split(' ').filter(Boolean)) {
      assert.match(group, /^(?:[mps][1-9]+|z[1-7]+)$/);
      for (const digit of group.slice(1)) {
        const code = group[0] + digit;
        counts.set(code, 1 + (counts.get(code) || 0));
        assert.ok(counts.get(code) <= 4, entry.name);
      }
    }
  }
  const tripleSequence = yaku.find(entry => entry.name === '三色同顺');
  assert.deepEqual([tripleSequence.closed, tripleSequence.open], ['2', '1']);
  const hand = core.Shoupai.fromString(tripleSequence.example.replaceAll(' ', ''));
  assert.equal(core.Util.xiangting(hand), -1);
});
