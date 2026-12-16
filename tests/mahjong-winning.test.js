'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('@kobalab/majiang-core');
const {MahjongTable}=require('../src/games/mahjong/table');

function fixture(t){
  const desk=new MahjongTable(()=>{},0);
  const uid='person';desk.enter({clientUid:uid,nickname:'玩家'},0);
  desk.configure({ai:3,red:true,open:true,clock:'off'});
  assert.ok(desk.start());t.after(()=>desk.reset());
  const game=desk.game, model=game.model;
  for(let i=1;i<4;i++)model.shoupai[i]=M.Shoupai.fromString('m147p147s147z3456');
  const stop=()=>{clearTimeout(desk.timer);desk.timer=null;};
  const next=()=>{stop();game.next();};
  const view=()=>desk.view(uid);
  const act=(action,index)=>{
    const v=view();const choice=v.choices.find(c=>c.action===action&&c.index===index);
    assert.ok(choice,'expected legal '+action);return desk.act(uid,{...choice,roundId:v.roundId,revision:v.revision});
  };
  function draw(text){
    stop();model.lunban=desk.windFor(0);model.shoupai[model.lunban]=M.Shoupai.fromString(text);
    game._diyizimo=false;game._status='zimo';game._reply=[{},{},{},{}];desk.event('zimo');
  }
  function offer(text='m123456p123s123z1',wind=3){
    stop();model.shoupai[desk.windFor(0)]=M.Shoupai.fromString(text);
    model.shoupai[wind]=M.Shoupai.fromString('m234567p456s456z12');
    model.lunban=wind;game._diyizimo=false;game._status='zimo';game.dapai('z1');
  }
  return {desk,game,model,view,act,draw,offer,next};
}

test('private tenpai and riichi deposit survive removal of strategy advice',t=>{
  const {desk,model,view,act,draw,next}=fixture(t);
  draw('m123456p123s123z12');
  const declared=view().choices.find(c=>c.action==='riichi'&&c.index===13);
  assert.deepEqual(declared.waits,['z1']);
  assert.equal(Object.hasOwn(view(),'advice'),false);
  const spectator=desk.view(null);
  assert.deepEqual([spectator.waits,spectator.hand,spectator.choices],[[],[],[]]);
  assert.equal(Object.hasOwn(spectator,'advice'),false);
  assert.ok(act('riichi',13));next();
  assert.deepEqual(view().waits,['z1']);assert.equal(view().seats[0].riichi,true);
  next();assert.equal(model.lizhibang,1);assert.equal(model.defen[0],24000);
});
test('pause is unavailable before the first hand, then blocks actions until resumed',t=>{
  let now=0;
  const desk=new MahjongTable(()=>{},0,()=>now), uid='host';
  t.after(()=>desk.reset());
  desk.enter({clientUid:uid,nickname:'玩家'},0);
  desk.configure({ai:3,red:true,open:true,clock:'standard'});
  assert.equal(desk.pause(true),false);
  assert.equal(desk.view(uid).paused,false);
  assert.ok(desk.start());
  const initial=desk.view(uid), choice=initial.choices.find(c=>c.action==='discard');
  assert.ok(choice);
  now=700;
  assert.ok(desk.pause(true));
  const paused=desk.view(uid);
  now=50_000;
  assert.deepEqual(desk.view(uid).clock,paused.clock);
  assert.equal(desk.view(uid).revision,initial.revision);
  assert.deepEqual(desk.view(uid).choices,[]);
  const move={roundId:initial.roundId,revision:initial.revision,...choice};
  assert.equal(desk.act(uid,move),false);
  assert.ok(desk.pause(false));
  assert.deepEqual(desk.view(uid).clock,paused.clock);
  assert.ok(desk.act(uid,move));
  assert.equal(desk.act(uid,move),false);
});

test('native tsumo settles once, remains private, and can be stopped between hands',t=>{
  const {desk,game,view,act,draw,next}=fixture(t);
  draw('m123456p123s123z11');assert.ok(act('tsumo'));next();
  const settled=view();assert.equal(settled.settling,true);assert.equal(settled.result[0].winner,0);
  assert.equal(settled.result[0].from,null);assert.ok(settled.result[0].defen>0);
  assert.deepEqual(settled.hand,[]);assert.equal(settled.seats.reduce((n,s)=>n+s.points,0),100000);
  next();assert.deepEqual(game.model.defen,settled.seats.map(s=>s.points));
  assert.ok(desk.end());assert.equal(view().phase,'waiting');assert.deepEqual(view().waits,[]);
  assert.equal(view().selfSeat,0);assert.equal(view().roundId,1);
  assert.ok(desk.act('person',{...view(),action:'start'}));assert.equal(view().roundId,2);
});
test('native ron charges the discarder with no spectator options',t=>{
  const {desk,view,act,offer,next}=fixture(t);offer();
  assert.deepEqual(desk.view(null).choices,[]);assert.ok(act('ron'));next();
  const score=view().result[0];assert.equal(score.winner,0);assert.equal(score.from,3);
  assert.ok(score.delta[0]>0);assert.equal(score.delta[0],-score.delta[3]);
});
test('passing a win sets temporary furiten and rejects another ron',t=>{
  const {game,view,act,offer,next}=fixture(t);offer('m123456p123s123z1',2);assert.ok(act('skip'));next();
  assert.equal(game._neng_rong[0],false);
  offer();assert.ok(!view().choices.some(c=>c.action==='ron'));
});
test('a closed hand with no yaku cannot claim an otherwise completing discard',t=>{
  const {desk,view,offer}=fixture(t);offer('m123456p234s345z1');
  const v=view();assert.deepEqual(v.waits,['z1']);assert.ok(!v.choices.some(c=>c.action==='ron'));
  assert.ok(!desk.act('person',{roundId:v.roundId,revision:v.revision,action:'ron'}));
});
