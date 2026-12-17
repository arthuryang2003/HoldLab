'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {FogbellTable}=require('../src/games/fogbell/server/table');

const host={clientUid:'host',nickname:'Host'};
const guest={clientUid:'guest',nickname:'Guest'};
const source=JSON.stringify(['alpha','beta','gamma','delta','epsilon','zeta','eta']);
const plan={indices:[3,2,4,0,1],keys:['blade','shrouder','sounder','keeper','watcher'],test:true};

function setup(){
  const table=new FogbellTable(null,{rng:()=>.999,now:()=>1000,setTimer:()=>0,clearTimer:()=>{}});
  assert.equal(table.enter(host,0),true);
  return table;
}

test('a test game runs the confirmed bindings with AI while keeping dealt labels private',()=>{
  const table=setup();
  const builtin=structuredClone(table.config.script);
  assert.equal(table.setReference(source),true);
  assert.equal(table.startNarration({...plan,test:false}),false);
  assert.equal(table.startNarration(plan),true);
  assert.equal(table.view('host').role,'blade');
  assert.equal(table.view('host').myIndex,3);
  assert.equal(table.view(null).myIndex,null);
  assert.equal(table.view(null).role,null);
  assert.equal(table.view(null).revealedIndices,undefined);
  assert.deepEqual(table.view(null).narration,plan);
  assert.equal(table.view(null).seats.filter(s=>s.bot).length,4);
  assert.equal(table.view(null).remainingMs,5000);
  assert.equal(table.pause(true),true);
  assert.equal(table.stepTest(),false);
  assert.equal(table.pause(false),true);
  for(let i=0;i<16&&table.active;i++)assert.equal(table.stepTest(),true);
  assert.equal(table.phase,'finished');
  assert.equal(table.stepTest(),false);
  assert.ok(table.history.some(h=>h.text.includes('天亮了')));
  assert.ok(table.history.length>=2);
  assert.equal(table.view(null).revealedIndices[0],3);
  assert.equal(table.end(),true);
  assert.equal(table.view(null).narration,undefined);
  assert.deepEqual(table.config.script,builtin);
  assert.ok(table.view(null).reference);
  const priorRound=table.roundId;
  assert.equal(table.startNarration(plan),true);
  assert.equal(table.roundId,priorRound+1);
  assert.equal(table.view('host').myIndex,3);
  table.end();
});

test('active narrator saves restore bindings and reject index substitutions',()=>{
  const table=setup();
  table.setReference(source);
  table.startNarration(plan);
  const save=table.exportSave(),profiles=new Map([[host.clientUid,host]]);
  const restored=setup();
  assert.equal(restored.restoreSave(save,profiles),true);
  assert.equal(restored.paused,true);
  assert.equal(restored.view(null).myIndex,null);
  restored.setConnected(host.clientUid,true);
  assert.equal(restored.view(host.clientUid).myIndex,3);
  assert.equal(restored.pause(false),true);
  assert.equal(restored.stepTest(),true);
  save.roleIndices[0]=plan.indices[1];
  assert.throws(()=>setup().restoreSave(save,profiles));
});

test('the original game supports a solo AI test and regular narration still requires a second person',()=>{
  const table=setup();
  assert.equal(table.startNarration({test:true}),true);
  assert.deepEqual(table.view(null).narration.indices,[]);
  table.end();
  table.setReference(source);
  table.enter(guest,2);
  assert.equal(table.startNarration({...plan,test:false}),false);
  const configured=require('../src/games/fogbell/narration').exportSetup(table.reference,plan);
  assert.equal(table.setReference(configured),true);
  assert.equal(table.startNarration({...plan,indices:[0,1,2,3,4],test:false}),true);
  assert.equal(table.stepTest(),false);
});

test('a timer can play for an idle tester and only that tester receives the investigation',()=>{
  let clock=1000,expire;
  const table=new FogbellTable(null,{
    rng:()=>.999,now:()=>clock,
    setTimer:callback=>{expire=callback;return 0;},clearTimer:()=>{}
  });
  assert.equal(table.enter(host,0),true);
  assert.equal(table.setReference(source),true);
  const inspectPlan={...plan,indices:[4,2,3,0,1],keys:['sounder','shrouder','blade','keeper','watcher']};
  assert.equal(table.startNarration(inspectPlan),true);
  assert.equal(table.view(host.clientUid).role,'sounder');
  clock+=5000;
  expire();
  assert.equal(table.phase,'day');
  assert.equal(table.view(host.clientUid).notes.length,1);
  assert.deepEqual(table.view(null).notes,[]);
  assert.equal(table.view(null).remainingMs,10000);
  table.end();
});

test('active nights restrict targets, AI and restored private tasks without changing night order metadata',()=>{
  const table=setup();
  const roles=[{id:'probe',effect:'inspect',activeNights:[4,2],firstNight:1},
    {id:'lead',effect:'strike'},{id:'helper',effect:'guard'},{id:'r',effect:'none'},{id:'s',effect:'none'}];
  const config={indices:[0,1,2,3,4],keys:['sounder','blade','keeper','watcher','watcher'],test:true};
  for(const invalid of [[],[1,1],[0],[6],['1'],false]) {
    assert.equal(table.setReference(JSON.stringify([{...roles[0],activeNights:invalid}])),false);
  }
  assert.equal(table.setReference(JSON.stringify(roles)),true);
  assert.deepEqual(table.reference.roles[0].activeNights,[2,4]);
  assert.equal(table.startNarration(config),true);
  assert.equal(table.view('host').role,'sounder');
  assert.equal(table.aiTarget(0),null);
  assert.equal(table.view('host').choices.length,1);
  assert.equal(table.act('host',{roundId:table.roundId,revision:table.revision,kind:'night',target:1}),false);
  const saved=table.exportSave();
  const profiles=new Map([['host',host]]);
  const restored=setup();
  assert.ok(restored.restoreSave(saved,profiles));
  restored.setConnected('host',true);
  restored.pause(false);
  assert.equal(restored.view('host').choices.length,1);
  assert.ok(restored.stepTest());
  assert.equal(restored.view('host').notes.length,0);
  assert.ok(restored.stepTest());
  restored.advance(false);
  assert.equal(restored.round,2);
  assert.ok(restored.view('host').choices.some(c=>c.target!=null));
  assert.equal(restored.view(null).choices.length,0);
  saved.moves[0]=saved.seats.findIndex((uid,i)=>i>0&&!!uid);
  saved.done[0]=true;
  assert.throws(()=>setup().restoreSave(saved,profiles));
});

test('legacy confirmed bindings survive restore and a regular rematch',()=>{
  const table=setup();
  table.enter(guest,2);
  const {exportSetup}=require('../src/games/fogbell/narration');
  const roster=require('../src/games/fogbell/reference').forTable(source);
  table.setReference(exportSetup(roster,plan));
  const request={...plan,indices:[0,1,2,3,4],test:false};
  assert.ok(table.startNarration(request));
  const save=table.exportSave();
  save.reference=JSON.stringify(JSON.parse(save.reference).roles.map(role=>role.id));
  const restored=setup();
  assert.ok(restored.restoreSave(save,new Map([['host',host],['guest',guest]])));
  restored.setConnected('host',true);restored.setConnected('guest',true);
  assert.equal(restored.reference.roles[0].effect,'strike');
  restored.end();
  assert.ok(restored.startNarration(request));
});

test('server may choose a configured lineup on its own, never substituting for a bare list',()=>{
  const table=setup();
  table.enter(guest,2);
  table.setReference(source);
  assert.equal(table.startNarration({test:false}),false);
  assert.equal(table.startNarration({test:true}),false);
  const configured=require('../src/games/fogbell/narration').exportSetup(table.reference,plan);
  table.setReference(configured);
  assert.equal(table.startNarration({test:false}),true);
  assert.deepEqual(table.view(null).narration.keys,plan.keys);
  assert.equal(table.view(null).myIndex,null);
});
