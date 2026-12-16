'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PoolTable}=require('../src/games/pool/table');
const {createTable}=require('../src/games/pool/server');

function start(duel=false){
  const table=new PoolTable(()=>{},!duel);
  table.enter({clientUid:'a'},0);
  if(duel)table.enter({clientUid:'b'},1);
  assert.ok(table.start());
  return table;
}
function shoot(d,dx,dz,power=.64){
  const msg={revision:d.revision,roundId:d.roundId,action:'shoot',dx,dz,power};
  const ok=d.act('a',msg);
  clearInterval(d.timer);
  return ok;
}
test('pool break waits for cue, freezes on pause and settles deterministically',()=>{
  const a=start(),b=start();
  for(const d of [a,b]){
    assert.equal(shoot(d,NaN,1),false);
    assert.equal(shoot(d,0,0),false);
    assert.equal(shoot(d,1,0,1.1),false);
    const x=d.balls[0].x;
    assert.ok(shoot(d,1,0,1));
    assert.equal(shoot(d,1,0),false);
    d.advance(22);
    assert.equal(d.balls[0].x,x);
    d.pause(true);d.advance(50);assert.equal(d.balls[0].x,x);
    d.pause(false);clearInterval(d.timer);
    d.advance(4);assert.ok(d.balls[0].x>x);
    d.advance(4000);
    assert.equal(d.moving,false);
    assert.equal(d.stroke.first,1);
    assert.equal(d.shots,1);
    assert.ok(d.balls.every(b=>b.vx===0&&b.vz===0));
  }
  assert.deepEqual(a.balls,b.balls);
});
test('side pocket scratch returns cue and hands turn to opponent',()=>{
  const d=start(true);d.balls[0].x=0;
  assert.ok(shoot(d,0,-1));
  d.advance(4000);
  assert.deepEqual(d.potted,[0]);assert.equal(d.balls[0].pocketed,false);
  assert.equal(d.foul,true);assert.equal(d.turn,1);assert.equal(d.canShoot('a'),false);
  assert.equal(d.canShoot('b'),true);
});
function pot(d,id){
  for(const b of d.balls)if(!b.pocketed)Object.assign(b,{x:-.8,z:(b.id-8)*.066});
  Object.assign(d.balls[0],{x:0,z:0});
  Object.assign(d.balls[id],{x:0,z:.32});
  assert.ok(shoot(d,0,1,.19));d.advance(4000);
  assert.equal(d.stroke.first,id);
  assert.ok(d.potted.includes(id));
}
test('early black is respotted in practice, last black clears table',()=>{
  const d=start();pot(d,8);
  assert.equal(d.phase,'playing');assert.equal(d.balls[8].pocketed,false);
  for(const b of d.balls)if(b.id!==0&&b.id!==8)b.pocketed=true;
  pot(d,8);assert.equal(d.phase,'finished');assert.equal(d.winner,0);
});
test('duel assigns groups, retains turn and penalizes early black',()=>{
  const d=start(true);pot(d,12);
  assert.deepEqual(d.groups,['stripe','solid']);assert.equal(d.turn,0);
  pot(d,8);assert.equal(d.phase,'finished');assert.equal(d.winner,1);
});


test('empty clubhouse practice preserves local two-player with either rack slot',()=>{
  const d=createTable(()=>{},{practice:false,clubPractice:true});
  assert.equal(d.config.mode,'solo');
  assert.equal(d.configure({mode:'duel'}),true);
  assert.equal(d.enter({clientUid:'a'},1),true);
  assert.equal(d.enter({clientUid:'b'},0),false);
  assert.equal(d.ready,true);
  assert.equal(d.start(),true);
  assert.equal(d.turn,0);
  assert.equal(d.view('a').selfSeat,1);
  assert.equal(d.view('a').localDuel,true);
  // A scratch passes from logical player 1 to player 2 without another socket.
  d.balls[0].x=0;
  assert.equal(shoot(d,0,-1),true);
  d.advance(4000);
  assert.equal(d.turn,1);
  assert.equal(d.canShoot('a'),true);
});

const current=d=>({roundId:d.roundId,revision:d.revision,confirmRestart:false});

test('held mode changes are waiting-only, versioned, and do not implicitly start a round',()=>{
  let updates=0;
  const d=new PoolTable(()=>updates++);
  assert.ok(d.configure({mode:'solo'}));
  const user={clientUid:'a',nickname:'甲'};
  assert.ok(d.enter(user,1));assert.ok(d.start());
  d.balls[0].x=-.37;
  const playing=d.view('a'),activeToken=current(d),activeChanges=updates;
  for(const confirmRestart of [false,true])assert.equal(d.configureHeld({mode:'duel'},{...activeToken,confirmRestart}),false);
  assert.deepEqual(d.view('a'),playing);assert.equal(updates,activeChanges);
  assert.ok(d.end());
  const previous=d.view('a'),token=current(d),changes=updates;
  const checks=[
    [{mode:'duel'},{...token,confirmRestart:true}],
    [{mode:'duel'},{...token,confirmRestart:'false'}],
    [{mode:'duel'},{...token,roundId:token.roundId-1}],
    [{mode:'duel'},{...token,revision:token.revision-1}],
    [{mode:'duel'},{...token,revision:String(token.revision)}],
    [{mode:'solo'},token],[{mode:'practice'},token],[null,token],[{mode:'duel'},null],
  ];
  for(const [rule,expected] of checks){
    assert.equal(d.configureHeld(rule,expected),false);
    assert.deepEqual(d.view('a'),previous);assert.equal(updates,changes);
  }
  const slots=d.seats, members=d.members;
  assert.equal(d.configureHeld({mode:'duel'},token),true);
  assert.equal(d.phase,'waiting');assert.equal(d.roundId,token.roundId);
  assert.equal(d.balls[0].x,-.64);assert.equal(d.revision,token.revision+1);
  assert.equal(d.seats,slots);assert.equal(d.members,members);assert.equal(d.members.get('a'),user);
  assert.equal(d.configureHeld({mode:'solo'},token),false);assert.equal(updates,changes+1);
  assert.equal(d.configureHeld({mode:'solo'},current(d)),true);
  assert.equal(d.phase,'waiting');assert.equal(d.roundId,token.roundId);assert.equal(d.canShoot('a'),false);
  assert.deepEqual(d.seats,[null,'a']);assert.ok(d.start());assert.equal(d.turn,1);assert.equal(d.canShoot('a'),true);
});

test('held changes cannot kick another holder or reset moving or paused-moving balls',()=>{
  const duel=start(true);assert.ok(duel.end());const old=duel.view('a');
  assert.equal(duel.configureHeld({mode:'solo'},current(duel)),false);
  assert.deepEqual(duel.view('a'),old);assert.deepEqual(duel.seats,['a','b']);
  const d=start();assert.ok(shoot(d,1,0));
  assert.equal(d.configureHeld({mode:'duel'},current(d)),false);
  assert.equal(d.pause(true),true);const photo=d.view('a');
  assert.equal(d.configureHeld({mode:'duel'},current(d)),false);
  assert.deepEqual(d.view('a'),photo);
});

test('one same-device holder can select duel but must explicitly begin it',()=>{
  const d=createTable(()=>{},{clubPractice:true});
  assert.ok(d.enter({clientUid:'a'},1));
  const token=current(d);
  assert.equal(d.configureHeld({mode:'duel'},token),true);
  assert.equal(d.phase,'waiting');assert.equal(d.roundId,token.roundId);
  assert.deepEqual(d.seats,[null,'a']);assert.equal(d.canShoot('a'),false);
  assert.ok(d.start());assert.equal(d.turn,0);assert.equal(d.roundId,token.roundId+1);assert.equal(d.canShoot('a'),true);
  assert.equal(d.configureHeld({mode:'solo'},token),false);
});
