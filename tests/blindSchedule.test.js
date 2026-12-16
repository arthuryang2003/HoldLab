const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTournament, blindLevel } = require('../src/shared/protocol');
const { SitAndGo } = require('../src/games/poker/sng');
test('SNG presets stay anchored to opening BB through migration and use even blinds', () => {
  for(const speed of ['slow','standard','fast']){
    const c = normalizeTournament({ mode:'sng', bigBlind:100, sng:{speed} });
    assert.equal(blindLevel({...c,bigBlind:800},2).bb,{slow:120,standard:150,fast:200}[speed]);
    const tiny = {bigBlind:2, sng:{speed}};
    let last = 0;
    for(let i=1;i<30;i++){
      const {bb} = blindLevel(tiny,i);
      assert.ok(bb>last && bb%2===0);
      last=bb;
    }
  }
});
test('SNG custom schedule normalizes first blind and drops invalid levels; doubles after last',()=>{
  const c = normalizeTournament({mode:'sng',bigBlind:100,sng:{entries:12,speed:'custom',levels:[{bb:80,minutes:4},{bb:120,minutes:3},{bb:121},{bb:100},{bb:200,minutes:1}]}});
  assert.equal(c.sng.entries,3);
  assert.deepEqual([1,2,3,4].map(i=>blindLevel(c,i)),[{bb:100,minutes:4},{bb:120,minutes:3},{bb:200,minutes:1},{bb:400,minutes:5}]);
});

test('SNG caps time-based blinds at the configured level or keeps increasing when uncapped', () => {
  const settings = { mode: 'sng', bigBlind: 20, sng: { minutes: 1, maxLevel: 2 } };
  const capped = new SitAndGo(normalizeTournament(settings));
  capped.start([], [], 1000);
  const later = capped.blinds(121000);
  assert.equal(later.level, 2);
  assert.equal(later.bb, 30);
  assert.equal(later.nextBB, null);
  assert.equal(later.maxLevel, 2);
  assert.equal(later.perHand, false);

  const uncapped = new SitAndGo(normalizeTournament({
    ...settings, sng: { minutes: 1, maxLevel: null }
  }));
  uncapped.start([], [], 1000);
  assert.equal(uncapped.blinds(121000).level, 3);
  assert.equal(uncapped.blinds(121000).nextBB, 60);
});

test('SNG per-hand mode advances only on a new deal and restores the active level from its snapshot', () => {
  const config = normalizeTournament({
    mode: 'sng', bigBlind: 20, sng: { perHand: true, maxLevel: 3 }
  });
  const tournament = new SitAndGo(config);
  tournament.start([], [], 1000);
  assert.equal(tournament.blinds(2000, true).bb, 20);
  tournament.handDealt();
  assert.equal(tournament.blinds(600000).level, 1);
  assert.equal(tournament.blinds(600000).remainingMs, 0);
  assert.equal(tournament.blinds(600000, true).bb, 30);
  tournament.handDealt();

  const restored = new SitAndGo(config, tournament.snapshot(600000));
  assert.equal(restored.blinds(700000).level, 2);
  assert.equal(restored.blinds(700000, true).bb, 40);
  restored.handDealt();
  restored.handDealt();
  assert.equal(restored.blinds(700000).level, 3);
  assert.equal(restored.blinds(700000).nextBB, null);
  assert.equal(restored.blinds(700000, true).bb, 40);
  assert.equal(new SitAndGo(config).blinds(700000, true).bb, 20);
});

test('SNG per-hand mode honors custom levels and continues doubling when uncapped', () => {
  const settings = { mode: 'sng', bigBlind: 20, sng: {
    perHand: true,
    speed: 'custom',
    levels: [{ bb: 20, minutes: 10 }, { bb: 60, minutes: 20 }, { bb: 90, minutes: 30 }]
  } };
  const config = normalizeTournament(settings);
  const restored = normalizeTournament({ ...config, bigBlind: 90 });
  assert.equal(restored.sng.initialBB, 20);
  const tournament = new SitAndGo(restored);
  for (const [level, bb, nextBB] of [[1, 20, 60], [2, 60, 90], [3, 90, 180], [4, 180, 360]]) {
    assert.equal(tournament.blinds(1000, true).bb, bb);
    tournament.handDealt();
    const current = tournament.blinds(1000);
    assert.equal(current.level, level);
    assert.equal(current.nextBB, nextBB);
    assert.equal(current.maxLevel, null);
  }
  const capped = normalizeTournament({ ...settings, sng: { ...settings.sng, maxLevel: 2 } });
  assert.deepEqual(blindLevel(capped, 3), { bb: 60, minutes: 20 });
  assert.equal(normalizeTournament({ ...settings, sng: { maxLevel: 0 } }).sng.maxLevel, null);
});

test('Fast blinds use round multiples of the opener and preserve every tenfold milestone', () => {
  for (const bigBlind of [2, 10, 20, 30, 50, 80, 100, 198, 200, 250, 1280, 2000]) {
    const fast = { bigBlind, sng: { speed: 'fast', minutes: 3 } };
    const levels = Array.from({ length: 64 }, (_, i) => blindLevel(fast, i + 1).bb);
    for (let bb = bigBlind; bb <= 1e12; bb *= 10) {
      assert.ok(levels.includes(bb), 'missing ' + bb / 2 + '/' + bb);
    }
    assert.ok(levels.slice(1).every((bb, i) => bb > levels[i] || levels[i] === 1e12));
    assert.equal(levels.at(-1), 1e12);
  }
  const thirty = normalizeTournament({ mode: 'sng', bigBlind: 30, sng: { speed: 'fast' } });
  const moved = normalizeTournament({ ...thirty, bigBlind: 900 });
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => blindLevel(moved, i + 1).bb),
    [30, 60, 90, 150, 300, 600, 900, 1500, 3000]);
  const config = normalizeTournament({
    mode: 'sng', bigBlind: 20, sng: { speed: 'fast', minutes: 1, maxLevel: 8 }
  });
  const table = new SitAndGo(config);
  table.start([], [], 0);
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => table.blinds(i * 60000).bb),
    [20, 40, 60, 100, 200, 400, 600, 1000, 1000]);
  assert.equal(table.blinds(480000).nextBB, null);
});
