'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rack}=require('../src/games/pool/table');
const remote=import('../src/games/pool/client/remoteCue.mjs');
const stand={x:-4.9,y:0,z:0};
const aim={uid:'alice',dx:1,dz:0,power:.6};
const view={floorId:1,roundId:4,shots:0,phase:'playing',seats:[{uid:'alice'},{uid:'bob'}],selfSeat:1,turn:0,balls:rack(),aim};
const hit={...view,shots:1,moving:true,aim:null,shot:{...aim,x:-.64,z:0}};

test('opponent and unseated walker see the charged cue touch the original white ball once',async()=>{
  const {createRemoteCue}=await remote;
  const {tipAt,WORLD_R}=await import('../src/games/pool/client/geometry.mjs');
  for(const selfSeat of [1,-1]){
    const r=createRemoteCue();r.receive({...view,selfSeat},0);
    const pose=r.pose('alice',stand,30);
    assert.ok(pose.remote&&pose.aim&&pose.pull>.2);
    assert.equal(r.pose('bob',stand,30),null);
    r.receive({...hit,selfSeat},100);
    r.receive({...hit,selfSeat,balls:hit.balls.map(b=>b.id?b:{...b,x:-.2})},185);
    const strike=r.pose('alice',stand,200);
    assert.ok(strike.stroke&&!strike.aim);assert.equal(strike.pull,0);
    assert.equal(strike.rig.x,pose.rig.x);
    const tip=tipAt(strike.rig,strike.pull);
    assert.ok(Math.abs(Math.hypot(tip.x-strike.rig.x,tip.y-strike.rig.centerY,tip.z-strike.rig.z)-WORLD_R)<1e-7);
    assert.equal(r.pose('alice',stand,481),null);
    r.receive({...hit,selfSeat},510);assert.equal(r.pose('alice',stand,511),null);
  }
});

test('self, stale aim, cancelled aim, pause, floor changes and mid-shot reconnect do not replay',async()=>{
  const {createRemoteCue}=await remote;
  const r=createRemoteCue();r.receive({...view,selfSeat:0},0);assert.equal(r.aim(5),null);
  r.receive(view,10);assert.equal(r.aim(1211),null);
  r.receive({...view,aim:null},1220);assert.equal(r.pose('alice',stand,1230),null);
  r.receive(hit,1300);r.receive({...hit,paused:true},1310);r.receive(hit,1330);
  assert.equal(r.pose('alice',stand,1340),null);
  r.receive({...hit,floorId:2,shots:2},1350);assert.equal(r.pose('alice',stand,1360),null);
  const late=createRemoteCue();late.receive(hit,0);assert.equal(late.pose('alice',stand,1),null);
});
