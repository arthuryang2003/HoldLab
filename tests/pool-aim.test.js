'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PoolTable}=require('../src/games/pool/table');

function duel(t,changed=()=>{}){
  const table=new PoolTable(changed);
  const profiles=new Map(['a','b'].map(clientUid=>[clientUid,{clientUid}]));
  for(const [seat,uid] of ['a','b'].entries())assert.ok(table.enter(profiles.get(uid),seat));
  assert.ok(table.start());
  t.after(()=>table.reset());
  return {table,profiles};
}
const send=(table,uid,action,fields)=>table.act(uid,{roundId:table.roundId,revision:table.revision,action,...fields});
const aim=(table,uid='a',fields)=>send(table,uid,'aim',{dx:1,dz:0,power:.6,...fields});
const cancel=(table,uid='a',fields)=>send(table,uid,'aim',{cancel:true,...fields});

test('pool publishes a short-lived normalized aim to players and spectators without changing the save',t=>{
  t.mock.timers.enable({apis:['Date'],now:2_000});
  let updates=0;
  const {table}=duel(t,()=>updates++);
  const save=table.exportSave(), before=updates;
  assert.equal(aim(table,'a',{dx:3,dz:4}),true);
  for(const uid of ['a','b','spectator'])assert.deepEqual(table.view(uid).aim,{uid:'a',dx:.6,dz:.8,power:.6});
  assert.equal(updates,before);
  assert.deepEqual(table.exportSave(),save);
  t.mock.timers.tick(1199);
  assert.equal(table.view('b').aim.power,.6);
  assert.equal(aim(table,'a',{dx:Number.MIN_VALUE,power:0}),true);
  t.mock.timers.tick(1199);
  assert.deepEqual(table.view('spectator').aim,{uid:'a',dx:1,dz:0,power:0});
  t.mock.timers.tick(1);
  assert.equal(table.view('spectator').aim,null);
  assert.equal(cancel(table),false);
  assert.equal(updates,before);
  assert.deepEqual(table.exportSave(),save);
});

test('pool rejects malformed, unauthorized and stale aim actions without replacing the live preview',t=>{
  const {table}=duel(t);
  assert.equal(aim(table,'a',{dx:Number.MAX_VALUE,dz:Number.MAX_VALUE,power:1}),true);
  const expected=table.view('b').aim;
  assert.ok(Math.abs(Math.hypot(expected.dx,expected.dz)-1)<1e-15);
  for(const uid of ['b','spectator']){
    assert.equal(aim(table,uid),false);
    assert.equal(cancel(table,uid),false);
  }
  for(const patch of [{dx:0},{dx:NaN},{dz:Infinity},{dx:'1'},{power:Infinity},{power:-.1},{power:1.1},
    {roundId:table.roundId-1},{revision:table.revision-1}])assert.equal(aim(table,'a',patch),false);
  assert.equal(cancel(table,'a',{revision:table.revision-1}),false);
  assert.deepEqual(table.view('spectator').aim,expected);
  assert.equal(cancel(table),true);
  assert.equal(table.view('b').aim,null);
  assert.equal(cancel(table),false);
});

test('pause, disconnection and a new rack discard the previous aim',t=>{
  const {table}=duel(t);
  assert.ok(aim(table));
  const old={roundId:table.roundId,revision:table.revision};
  assert.ok(table.pause(true));
  assert.equal(table.view('b').aim,null);
  assert.equal(aim(table),false);
  assert.ok(table.pause(false));
  assert.equal(table.view('b').aim,null);
  assert.equal(aim(table,'a',old),false);
  assert.ok(aim(table));
  assert.ok(table.setConnected('b',false));
  assert.equal(table.view('b').aim,null);
  assert.equal(aim(table),false);
  assert.ok(table.setConnected('b',true));
  assert.equal(table.view('b').aim,null);
  assert.ok(aim(table));
  assert.ok(table.end());
  assert.equal(table.view('b').aim,null);
  assert.ok(table.start());
  assert.equal(table.view('spectator').aim,null);
  assert.equal(aim(table,'a',old),false);
});

test('pool release clears aim, labels the shooter and reports contact only during the stroke',t=>{
  const {table,profiles}=duel(t);
  const x=table.balls[0].x;
  assert.equal(x,-.64);
  assert.ok(aim(table));
  const expected={uid:'a',dx:1,dz:0,power:.6};
  for(const uid of ['a','b','spectator'])assert.deepEqual(table.view(uid).aim,expected);
  assert.equal(send(table,'a','shoot',{dx:1,dz:0,power:0}),false);
  assert.deepEqual(table.view('b').aim,expected);
  assert.ok(send(table,'a','shoot',{dx:1,dz:0,power:.6}));
  clearInterval(table.timer);
  for(const uid of ['a','b','spectator']){
    assert.equal(table.view(uid).aim,null);
    assert.deepEqual(table.view(uid).shot,{...expected,x,z:0});
  }
  assert.equal(aim(table),false);
  table.advance(23);
  assert.equal(table.balls[0].x,x);
  table.advance(1);
  assert.ok(table.balls[0].x>x);
  assert.equal(table.view('b').shot.first,undefined);
  for(let i=0;i<400&&!Number.isInteger(table.view('b').shot.first);i++)table.advance(1);
  assert.equal(table.view('spectator').shot.first,1);
  table.advance(4000);
  assert.equal(table.moving,false);
  assert.equal(table.view('b').shot.first,undefined);
  const snapshot=table.exportSave();
  assert.equal(snapshot.shot.first,undefined);
  assert.ok(aim(table,table.seats[table.turn]));
  assert.ok(table.restoreSave(snapshot,profiles));
  assert.equal(table.view('b').aim,null);
  assert.equal(table.view('b').shot.uid,'a');
  delete snapshot.shot.uid;
  assert.ok(table.restoreSave(snapshot,profiles));
  assert.deepEqual(table.view('b').shot,snapshot.shot);
});
