'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const FogScripts=require('../src/games/fogbell/scripts');
const {roles,presets,limits,roleIcon,validate,importJson,exportJson,randomScript}=FogScripts;
const json=value=>JSON.parse(JSON.stringify(value));
const seeded=(seed=17)=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);

function assertPlayable(script) {
  const checked=validate(script);
  assert.equal(checked.ok,true,checked.errors.join(' '));
  assert.ok(checked.script.roles.includes('blade'));
  const fog=checked.script.roles.filter(key=>roles[key].team==='fog');
  assert.ok(fog.length>=1&&fog.length*2<checked.script.seats);
  assert.equal(checked.script.version,2);
  return checked.script;
}

test('three distinct original presets round-trip all public scenario fields',()=>{
  assert.deepEqual(presets.map(p=>p.seats),[5,6,8]);
  assert.equal(new Set(presets.map(p=>p.id)).size,3);
  assert.equal(new Set(presets.map(p=>p.title)).size,3);
  for(const script of presets){
    const canonical=assertPlayable(script);
    const encoded=exportJson(script);
    assert.equal(encoded,exportJson(canonical));
    assert.deepEqual(importJson('\uFEFF'+encoded),{ok:true,errors:[],script:canonical});
    assert.notEqual(canonical.roles,script.roles);
    assert.notEqual(canonical.phaseSeconds,script.phaseSeconds);
    assert.equal(Object.isFrozen(script.roles),true);
    assert.equal(Object.isFrozen(script.phaseSeconds),true);
    assert.ok(!/uid|whisper|history/.test(encoded),'not a runtime room-state export');
  }
  const custom={...json(presets[0]),title:'  堤灯  ',description:'  新一班值守  '};
  const result=importJson(exportJson(custom));
  assert.equal(result.script.title,'堤灯');
  assert.equal(result.script.description,'新一班值守');
});

test('roles are fixed original vector strokes, with no configurable role metadata',()=>{
  assert.equal(Object.values(roles).length,7);
  assert.equal(roles.sounder.ability,'inspect');
  assert.equal(roles.keeper.ability,'guard');
  assert.equal(roles.shrouder.ability,'covert');
  assert.equal(roles.ringer.ability,'mask');
  assert.equal(new Set(Object.values(roles).map(r=>r.icon)).size,7);
  for(const [key,value] of Object.entries(roles)){
    assert.equal(value.id,key);
    assert.ok(Object.isFrozen(value));
    assert.equal(roleIcon(key),value.icon);
    assert.match(value.icon,/^M[AMLCHVSQTZamlchvsqtz\-\.\d,\s]+$/);
    assert.ok(value.description.length>10);
  }
  assert.equal(roleIcon('constructor'),null);
  assert.equal(roleIcon('https://example.org/other.svg'),null);
  const config=json(presets[0]);
  config.roles[0]={id:'watcher',team:'fog',ability:'inspect',icon:'<svg onload=foo>'};
  const result=validate(config);
  assert.equal(result.ok,false);
  assert.equal(result.script,null);
  assert.throws(()=>exportJson(config),TypeError);
});

test('malformed, oversized, polluted, and unfair scenarios fail validation together',()=>{
  for(const bad of [null,'null','[]','{','1','{ "__proto__": { "evil": true } }',' '.repeat(limits.jsonBytes+1),'中'.repeat(1400)]){
    const rejected=importJson(bad);
    assert.equal(rejected.ok,false);
    assert.ok(rejected.errors.length>0);
  }
  const bad=json(presets[0]);
  bad.id='Made in 港';bad.title='x'.repeat(limits.title+1);bad.description='伪造\u202e';
  bad.winLights=1;bad.openTeam='true';bad.phaseSeconds={night:4,discussion:301,vote:1.5,extra:-1};
  bad.roles=['watcher','ringer','drifter','shrouder','keeper'];
  bad.secretData=['who-is-fog'];
  const result=validate(bad);
  assert.equal(result.ok,false);
  for(const field of ['剧本编号','剧本名','剧本说明','夜间','讨论','投票','未知角色'])assert.ok(result.errors.some(e=>e.includes(field)),field);
  assert.equal(result.script,null);
  for(const illegal of [
    {...presets[0],version:1}, {...presets[0],seats:4}, {...presets[0],roles:new Array(5)},
    {...presets[0],roles:['watcher','watcher','watcher','keeper','sounder']},
    {...presets[0],roles:['drifter','watcher','toString','ringer','sounder']},
    {...presets[0],phaseSeconds:Object.create({night:20,discussion:60,vote:20})}
  ])assert.equal(validate(illegal).ok,false);
});

test('random generation is reproducible when seeded and remains valid at all supported sizes',()=>{
  for(let seats=limits.minSeats;seats<=limits.maxSeats;seats++){
    const rng=seeded(); const seen=new Set();
    for(let i=0;i<100;i++){
      const result=assertPlayable(randomScript(seats,{rng}));
      assert.equal(result.roles.length,seats);
      seen.add(result.title);
    }
    assert.ok(seen.size>10);
    assert.deepEqual(randomScript(seats,{rng:seeded(42)}),randomScript(seats,{rng:seeded(42)}));
  }
  assert.throws(()=>randomScript(10),RangeError);
  assert.throws(()=>randomScript(4.5),RangeError);
  assert.throws(()=>randomScript(5,{rng:()=>NaN}),RangeError);
  const draft=randomScript(5,{rng:()=>0}),first=draft.roles[0];draft.roles[0]='invalid';
  assert.equal(randomScript(5,{rng:()=>0}).roles[0],first);
});

test('standalone browser script exposes the same API without a module loader',()=>{
  const source=fs.readFileSync(require.resolve('../src/games/fogbell/scripts'),'utf8');
  const realm=vm.createContext({TextEncoder});
  vm.runInContext(source,realm);
  assert.deepEqual(Object.keys(realm.FogScripts),Object.keys(FogScripts));
  const code=vm.runInContext('FogScripts.exportJson(FogScripts.presets[0])',realm);
  assert.equal(code,exportJson(presets[0]));
  const imported=vm.runInContext(`FogScripts.importJson(${JSON.stringify(code)})`,realm);
  assert.deepEqual(json(imported),importJson(code));
});
