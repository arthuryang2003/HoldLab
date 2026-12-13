const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTournament, blindLevel } = require('../src/shared/protocol');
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
