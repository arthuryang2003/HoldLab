'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const app=fs.readFileSync(path.join(__dirname,'../src/client/app.js'),'utf8');

// Exercise the actual app switch branch and projection/command helpers without
// introducing a browser-only test bridge that exposes the private view.
function fixture(){
  const helpers=app.slice(app.indexOf('  function acceptsFogView('),app.indexOf('  function syncFloorScene('));
  const dispatch=app.slice(app.indexOf('        case protocol.SERVER_MSG.FOG_STATE:'),app.indexOf('        case protocol.SERVER_MSG.POOL_STATE:'));
  const sent=[],shown=[],rendered=[];
  const env={socialFloor:3,socialGame:'fogbell',clubSeated:true,liftTravelling:false,
    fogView:null,fogUi:{update:view=>shown.push(view)},state:{welcome:{clientUid:'self'}},clientUid:'fallback',
    worldPanel:{open:false},worldPanelState:{game:'fogbell'},renderWorldPanel(){},syncFloorScene(){rendered.push(env.fogSceneView(env.fogView));},
    voice:{update(){}},$(){return {};},isWsOpen:()=>true,sendWs:p=>{sent.push(p);return true;},
    protocol:{CLIENT_MSG:{FOG_CONFIG:'fog_config'},SERVER_MSG:{FOG_STATE:'fog_state'}}};
  vm.createContext(env);
  vm.runInContext(helpers+';function receive(msg){switch(msg.type){'+dispatch+'}}',env);
  return {env,sent,shown,rendered};
}
function packet(extra={}){return {type:'fog_state',floorId:3,roundId:2,revision:4,phase:'night',selfSeat:2,canManage:true,
  seats:[{uid:'other',name:'访客',avatar:'fox',role:'secret',connected:true},null,{uid:'self',name:'我',avatar:'bear',bot:false,connected:true}],
  role:'sounder',team:'light',messages:[{text:'绝不进入场景'}],notes:[{text:'本人调查'}],...extra};}

test('Fogbell dispatcher rejects other floors, missing identity, and packets from the former seat',()=>{
  const {env,shown}=fixture();
  env.receive(packet({floorId:4}));env.receive(packet({selfSeat:0}));env.receive(packet({selfSeat:-1}));
  assert.equal(shown.length,0);
  const current=packet();env.receive(current);assert.equal(shown[0],current);
  env.clubSeated=false;
  env.receive(packet());assert.equal(shown.length,1);
  env.receive(packet({selfSeat:-1,role:null,messages:[],notes:[]}));assert.equal(shown.length,2);
  env.socialGame='riichi';env.receive(packet({selfSeat:-1}));assert.equal(shown.length,2);
});

test('Fogbell HUD receives its private projection while scene sees only public identities',()=>{
  const {env,shown,rendered}=fixture();
  env.receive(packet());
  assert.equal(shown[0].role,'sounder');assert.equal(shown[0].messages.length,1);
  const scene=JSON.parse(JSON.stringify(rendered[0]));
  assert.deepEqual(Object.keys(scene),['selfSeat','phase','seats']);assert.equal(scene.selfSeat,2);
  assert.deepEqual(scene.seats[0],{uid:'other',name:'访客',avatar:'fox',connected:true,away:false});
  assert.equal(scene.seats[1],null);assert.equal(scene.seats[0].role,undefined);
});

test('only current manager can send terminal commands with the current round/revision and floor',()=>{
  const {env,sent}=fixture();
  assert.equal(env.fogConfig({start:true}),false);
  env.receive(packet());
  assert.equal(env.fogConfig({start:true,floorId:99,type:'wrong'},{roundId:2,revision:3}),false);
  assert.equal(env.fogConfig({start:true,floorId:99,type:'wrong'},{roundId:2,revision:4}),true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])),{start:true,floorId:3,type:'fog_config',roundId:2,revision:4});
  env.liftTravelling=true;assert.equal(env.fogConfig({paused:true}),false);
  env.liftTravelling=false;env.receive(packet({canManage:false}));
  assert.equal(env.fogConfig({end:true}),false);assert.equal(sent.length,1);
});


test('brewing whispers, two-seat receipts, and grimoire never enter 3D presentation',()=>{
  const {env,shown,rendered}=fixture();
  const brewing={role:'spy',confirmedTargets:[0,4],notes:[{text:'魔典仅供本人查阅'}]};
  env.receive(packet({role:'spy',brewing}));
  assert.equal(shown[0].brewing,brewing);
  assert.ok(!JSON.stringify(rendered[0]).includes('魔典'));
  assert.equal(rendered[0].role,undefined);assert.equal(rendered[0].brewing,undefined);
});
