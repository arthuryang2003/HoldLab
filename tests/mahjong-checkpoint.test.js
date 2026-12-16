'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('@kobalab/majiang-core');
const {MahjongTable}=require('../src/games/mahjong/table');
const {ShanghaiTable,createWall}=require('../src/games/shanghai/table');

const east={clientUid:'east',nickname:'东家',avatar:'fox',playerToken:'not-in-table-snapshot-east'};
const south={clientUid:'south',nickname:'南家',avatar:'bear',playerToken:'not-in-table-snapshot-south'};
const identities=new Map([[east.clientUid,east],[south.clientUid,south]]);
const json=x=>JSON.parse(JSON.stringify(x));
const save=desk=>json(desk.exportSave());
const act=(desk,id,choice)=>desk.act(id,{roundId:desk.roundId,revision:desk.revision,...choice});
function step(desk){clearTimeout(desk.timer);desk.timer=null;desk.advanceDeadline=null;desk.game.next();}
function harness(t,Type=MahjongTable,wall){
  let now=0;
  const instantiate=changed=>{
    const desk=new Type(changed??(()=>{}),4000,()=>now,...(wall?[()=>wall]:[]));
    t.after(()=>desk.reset());return desk;
  };
  const desk=instantiate();desk.enter(east,0);desk.enter(south,1);
  assert.ok(desk.configure({...desk.config,ai:2,clock:'standard'}));
  return {desk,instantiate,clock:n=>{now=n;}};
}
function comparison(view){const {paused,choices,clock,...rest}=view;return rest;}
function assertNoPrivate(desk,secret){
  const masked=desk.view(null);
  assert.deepEqual([masked.hand,masked.choices,masked.waits],[[],[],[]]);
  assert.equal(masked.clock,null);
  assert.ok(masked.seats.every(s=>!Object.hasOwn(s,'hand')));
  if(secret)assert.ok(!masked.result.some(r=>r.hand?.includes(secret)));
}

function openingWall(){
  const deck=createWall(limit=>limit-1);
  for(const p of ['f5','f1','m5','s9'])deck.splice(deck.indexOf(p),1);
  const opening=Array.from({length:52},()=>deck.splice(deck.findIndex(p=>!p.startsWith('f')&&p!=='m5'),1)[0]);
  return [...opening,'f5','s9',...deck,'m5','f1'];
}

test('Riichi JSON checkpoint freezes the clock, preserves an answered declaration and pending pon, then charges the deposit once',t=>{
  const {desk,instantiate,clock}=harness(t);
  assert.ok(desk.start());
  const g=desk.game,m=g.model;
  m.shoupai[0]=M.Shoupai.fromString('m123456p123s123z12');
  m.shoupai[1]=M.Shoupai.fromString('m147p147s147z2234');
  for(let i=2;i<4;i++)m.shoupai[i]=M.Shoupai.fromString('m147p147s147z3456');
  g._diyizimo=false;desk.event('zimo');
  clock(4200);
  const original=desk.view('east'),payload=save(desk);
  assert.equal(JSON.stringify(payload).includes(east.playerToken),false);
  assert.ok(!Object.hasOwn(payload.game,'next')&&!Object.hasOwn(payload,'timer'));
  let published=0;
  const restored=instantiate(()=>published++);clock(100000);
  assert.ok(restored.restoreSave(payload,identities));
  assert.equal(published,0);
  assert.equal(restored.timer,null);assert.equal(restored.clocks.get(0).timer,null);
  assert.ok(restored.game.model.shan instanceof M.Shan);
  assert.ok(restored.game.model.shoupai.every(h=>h instanceof M.Shoupai));
  assert.ok(restored.game.model.he.every(h=>h instanceof M.He));
  assert.equal(restored.paused,true);
  assert.deepEqual(comparison(restored.view('east')),comparison(original));
  assert.deepEqual(restored.view('east').clock,original.clock);
  assert.deepEqual(restored.game.model.shan._pai,m.shan._pai);
  assert.notEqual(restored.game.model.shan._pai,payload.game.model.shan.tiles);
  assertNoPrivate(restored);
  assert.equal(restored.pause(false),true);
  const declared=restored.view('east').choices.find(c=>c.action==='riichi'&&c.index===13);
  assert.deepEqual(declared.waits,['z1']);
  assert.ok(act(restored,'east',declared));
  assert.equal(act(restored,'east',declared),false);
  clock(100700);
  const queued=save(restored);
  assert.deepEqual(queued.game.reply[0],{dapai:'z2_*'});
  assert.ok(queued.advanceMs>0&&queued.advanceMs<4000);
  const queuedTable=instantiate();clock(900000);queuedTable.restoreSave(queued,identities);
  assert.equal(queuedTable.advanceRemaining(),queued.advanceMs);
  assert.ok(queuedTable.pause(false));step(queuedTable);
  assert.equal(queuedTable.view('east').seats[0].river[0],'z2_*');
  const offer=queuedTable.view('south');
  assert.ok(offer.choices.some(c=>c.action==='pon'));
  clock(900600);
  const response=save(queuedTable),claim=instantiate();clock(2000000);claim.restoreSave(response,identities);
  assert.equal(claim.view('south').clock.baseMs,4400);
  assert.ok(claim.pause(false));
  assert.deepEqual(claim.view('south').choices,offer.choices);
  const skip=claim.view('south').choices.find(c=>c.action==='skip');
  assert.ok(act(claim,'south',skip));
  const next=claim.game.model.shan._pai.at(-1);
  step(claim);
  assert.equal(claim.game.model.defen[0],24000);
  assert.equal(claim.game.model.lizhibang,1);
  assert.equal(claim.view('south').hand.at(-1),next);
  assert.equal(claim.view('east').seats[0].river.length,1);
  assert.equal(claim.game.model.he[0].find('z2'),true);
  assert.equal(act(claim,'other',claim.view('south').choices[0]),false);
  assertNoPrivate(claim);
});

test('Shanghai both variants restore public flowers and keep the supplement private while preserving the following head draw',t=>{
  for(const variant of ['qiao','qing']){
    const {desk,instantiate,clock}=harness(t,ShanghaiTable,openingWall());
    assert.ok(desk.configure({variant}));assert.ok(desk.start());
    for(const i of [1,2,3])desk.game.hands[i]=M.Shoupai.fromString('m147p147s147z1234');
    const live=desk.view('east');clock(650);
    const raw=save(desk),target=instantiate();clock(500000);target.restoreSave(raw,identities);
    assert.equal(target.paused,true);assert.equal(target.timer,null);
    assert.deepEqual(target.view('east').seats[0].flowers,['f5','f1']);
    assert.equal(target.view('east').remaining,89);
    assert.equal(target.view('east').hand.at(-1),'m5');
    assert.ok(!target.view('south').hand.includes('m5'));
    assert.ok(!Object.hasOwn(target.view(null),'wall'));
    assertNoPrivate(target,'m5');
    assert.ok(target.game.hands.every(h=>h instanceof M.Shoupai));
    assert.deepEqual(target.game.wall,desk.game.wall);
    assert.deepEqual(target.view('east').clock,{baseMs:4350,reserveMs:20000});
    assert.ok(target.pause(false));assert.deepEqual(target.view('east').choices,live.choices);
    const discard=target.view('east').choices.find(c=>c.action==='discard'&&c.index===target.view('east').hand.length-1);
    assert.ok(act(target,'east',discard));step(target);step(target);
    assert.equal(target.view('east').seats[0].river[0],'m5');
    assert.equal(target.view('south').hand.at(-1),'s9');
    assert.equal(target.view('south').remaining,88);
  }
});

test('Shanghai restores the added-kong robbery window and tail flower chain without consuming the wall head',t=>{
  const {desk,instantiate}=harness(t,ShanghaiTable,openingWall());assert.ok(desk.start());
  const game=desk.game;
  game.hands[0]=M.Shoupai.fromString('m123p123s123z15,z555-');
  game.hands[1]=M.Shoupai.fromString('m123456p123s123z5');
  game.knock[1]=true;game.flowers=[[],['f5'],[],[]];
  game.wall=['s9','s6','f1'];
  desk.openWindow('draw');
  const kan=desk.view('east').choices.find(c=>c.action==='kan');
  assert.equal(kan.meld,'z555-5');
  assert.ok(act(desk,'east',kan));step(desk);
  assert.equal(game.stage,'rob');
  assert.ok(desk.view('south').choices.some(c=>c.action==='ron'));
  const raw=save(desk),target=instantiate();target.restoreSave(raw,identities);
  assert.deepEqual(target.game.pendingKan,{meld:'z555-5',tile:'z5'});
  assert.ok(target.pause(false));assert.deepEqual(target.view('south').choices,desk.view('south').choices);
  assert.ok(act(target,'south',{action:'skip'}));step(target);
  assert.equal(target.view('east').hand.at(-1),'s6');
  assert.deepEqual(target.view('south').seats[0].flowers,['f1']);
  assert.deepEqual(target.game.wall,['s9']);
  assert.deepEqual(target.game.hands[0]._fulou,['z555-5']);
  assert.equal(target.game.lockedWin[1],true);
});

test('settling and finished checkpoints do not pay a Riichi winner twice; wait-only checkpoints have no timers',t=>{
  const {desk,instantiate}=harness(t);
  desk.configure({...desk.config,length:'single',clock:'off'});
  const waiting=instantiate();waiting.restoreSave(save(desk),identities);
  assert.equal(waiting.phase,'waiting');assert.equal(waiting.game,null);
  assert.equal(waiting.paused,false);assert.equal(waiting.timer,null);
  assert.ok(desk.start());
  desk.game.model.shoupai[0]=M.Shoupai.fromString('m123456p123s123z11');
  desk.game._diyizimo=false;desk.event('zimo');assert.ok(act(desk,'east',{action:'tsumo'}));step(desk);
  const settled=desk.view(null),restored=instantiate(),raw=save(desk);
  raw.game.results[0].privateOtherSeats=['m5'];
  raw.game.next='unexpected from file';
  restored.restoreSave(raw,identities);
  assert.equal(typeof restored.game.next,'function');
  assert.equal(Object.hasOwn(restored.view(null).result[0],'privateOtherSeats'),false);
  assert.deepEqual(json(comparison(restored.view(null))),json(comparison(settled)));
  assert.ok(restored.pause(false));step(restored);
  assert.equal(restored.phase,'finished');
  assert.deepEqual(restored.view(null).seats.map(s=>s.points),settled.seats.map(s=>s.points));
  const finished=instantiate();finished.restoreSave(save(restored),identities);
  assert.equal(finished.phase,'finished');assert.equal(finished.pause(false),false);
  assert.deepEqual(finished.view(null).ranking,restored.view(null).ranking);
  assert.deepEqual(finished.game.model.defen,restored.game.model.defen);
});

test('Shanghai preserves paid scores and final rank, and advances a saved Huang fan draw only once',t=>{
  const {desk,instantiate}=harness(t,ShanghaiTable,openingWall());
  desk.huang=2;assert.ok(desk.start());
  desk.game.hands[0]=M.Shoupai.fromString('m123456p123s123z11');
  desk.game.knock[0]=true;desk.openWindow('draw');
  assert.ok(act(desk,'east',{action:'tsumo'}));step(desk);
  const paid=desk.view(null);assert.equal(paid.result[0].winner,0);
  const target=instantiate();target.restoreSave(save(desk),identities);
  assert.deepEqual(json(comparison(target.view(null))),json(comparison(paid)));
  target.pause(false);step(target);
  assert.equal(target.phase,'finished');assert.equal(target.huang,0);
  assert.deepEqual(target.game.points,desk.game.points);
  const final=instantiate();final.restoreSave(save(target),identities);
  assert.deepEqual(final.view(null).ranking,target.view(null).ranking);
  desk.finishDraw();
  const drawn=instantiate();drawn.restoreSave(save(desk),identities);
  assert.equal(drawn.huang,2);drawn.pause(false);step(drawn);
  assert.equal(drawn.huang,3);
  const afterDraw=instantiate();afterDraw.restoreSave(save(drawn),identities);
  assert.equal(afterDraw.phase,'finished');assert.equal(afterDraw.huang,3);assert.equal(afterDraw.pause(false),false);
});

test('rejects bad identities, invalid wall data and forged choice before mutating the current table',t=>{
  const {desk,instantiate}=harness(t);assert.ok(desk.start());
  const target=instantiate();target.enter(east,2);const before=save(target);
  assert.throws(()=>target.restoreSave(save(desk),new Map([[east.clientUid,east]])),/保留玩家档案/);
  const wall=save(desk);wall.game.model.shan.tiles[5]='unknown';
  assert.throws(()=>target.restoreSave(wall,identities),/牌墙/);
  const action=save(desk);
  action.pending[0][1][0].reply={dapai:'z7'};
  assert.throws(()=>target.restoreSave(action,identities),/未答动作与牌面不符/);
  assert.deepEqual(save(target),before);
});
