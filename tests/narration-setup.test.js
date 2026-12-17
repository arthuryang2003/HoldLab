'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compile,fromEffects,exportSetup}=require('../src/games/fogbell/narration');
const reference=require('../src/games/fogbell/reference');
const {presets}=require('../src/games/fogbell/scripts');
const roster=reference.forTable('["a","b","c","d","e","f"]');
const plan={test:true,indices:[3,2,4,0,1],keys:['blade','keeper','sounder','watcher','watcher']};

test('export preserves explicit effects and the selected order, with no ID or text guessing',()=>{
  assert.equal(fromEffects(roster),null);
  assert.equal(fromEffects(reference.forTable('["blade","keeper","sounder","watcher","watcher"]')),null);
  const source=exportSetup(roster,plan);
  const shared=reference.forTable(source);
  assert.deepEqual(shared.roles.map(r=>r.id),['d','c','e','a','b']);
  const mapped=fromEffects(shared);
  assert.deepEqual(mapped.keys,plan.keys);
  assert.equal(compile(shared,{...mapped,test:false},presets[0]).ok,true);
  assert.equal(compile(shared,{...mapped,test:false,keys:['blade','sounder','keeper','watcher','watcher']},presets[0]).ok,false);
  const merged=reference.attachRoles(reference.parse(roster.source).script,source);
  assert.equal(merged.script.roles[3].effect,'strike');
  assert.equal(roster.roles[3].effect,undefined);
  assert.deepEqual(compile(roster,plan,presets[0]).script.phaseSeconds,{night:5,discussion:10,vote:5});
  assert.match(compile(roster,{...plan,test:false},presets[1]).error,/未配置/);
  assert.deepEqual(compile(shared,{...mapped,test:false},presets[1]).script.phaseSeconds,presets[1].phaseSeconds);
  assert.equal(exportSetup(roster,{...plan,test:false}),source);
});
test('only public role indices and supported, explicit skill choices can be scheduled',()=>{
  for(const override of [{test:1},{test:false,player:2},{indices:[1,2,3,4,1]},{indices:[0,1,2,3,9]},
    {keys:['blade']},{keys:['blade','blade','watcher','watcher','watcher']},
    {keys:['blade','constructor','keeper','watcher','watcher']},{indices:null}]){
    assert.equal(compile(roster,{...plan,...override},presets[0]).ok,false);
  }
  assert.equal(compile(null,{test:true},presets[0]).ok,true);
  assert.equal(compile(null,{test:false},presets[0]).ok,false);
  const unsupported=reference.forTable('[{"id":"a","effect":"bogus"},"b","c","d","e"]');
  assert.equal(compile(unsupported,plan,presets[0]).ok,false);
  assert.equal(reference.parse('[{"id":"a","effect":{"code":"run"}}]').ok,false);
});

test('automatic seat selection uses explicit effects only, skips unavailable records and preserves order',()=>{
  const {autoPlan}=require('../src/games/fogbell/narration');
  assert.equal(autoPlan(roster),null);
  const roles=['unknown','mask','covert','strike','none','track','guard','inspect','none','none','none'].map((effect,i)=>({id:'custom'+i,effect}));
  const selected=autoPlan({roles});
  assert.equal(selected.indices.length,9);
  assert.equal(compile({roles},{...selected,test:false}).ok,true);
  assert.deepEqual(autoPlan({roles},5,5).indices,[1,3,4,5,6]);
  assert.equal(autoPlan({roles},6,5),null);
  roles[3].activeNights=[1];
  assert.equal(autoPlan({roles}),null);
});
