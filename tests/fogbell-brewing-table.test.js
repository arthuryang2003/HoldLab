'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {FogbellTable}=require('../src/games/fogbell/server/table');
const Brewing=require('../src/games/fogbell/brewing');
const host={clientUid:'owner',nickname:'桌主'};
const guest={clientUid:'friend',nickname:'好友'};
const settings={mode:'brewing',seats:7,test:true};
const official=JSON.stringify([{id:'_meta',name:'暗流涌动'},...Brewing.ids]);
const local=JSON.stringify({title:'本地剧本',roles:Brewing.ids.map(id=>({id,name:Brewing.roles[id].name,ability:Brewing.roles[id].ability}))});
const seedRng=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/0x100000000);
const tableFor=(seed=32,options={})=>new FogbellTable(null,{rng:seedRng(seed),now:()=>1000,setTimer:()=>0,clearTimer(){},...options});
const setup=(source=official,seed=32,options={})=>{
  const t=tableFor(seed,options);assert.ok(t.enter(host,0));assert.ok(t.enter(guest,6));assert.ok(t.setReference(source));return t;
};
const action=(t,kind,targets)=>({roundId:t.roundId,revision:t.revision,kind,targets});

test('official candidate IDs and local descriptions produce identical deals without publishing them',()=>{
  const left=setup(official),right=setup(local);
  assert.ok(left.startNarration(settings));assert.ok(right.startNarration(settings));
  assert.deepEqual(left.exportSave().brewing.plan,right.exportSave().brewing.plan);
  const publicView=left.view(null), own=left.view(host.clientUid), other=left.view(guest.clientUid);
  assert.equal(publicView.role,null);assert.deepEqual(publicView.notes,[]);assert.equal(publicView.brewing.prompt,null);
  assert.equal(publicView.brewing.revealed,null);assert.equal(publicView.roles,undefined);
  assert.deepEqual(publicView.config.script.roles,Brewing.ids);
  assert.equal(own.myIndex,null);assert.equal(other.myIndex,null);
  assert.equal(publicView.seats.filter(s=>s.bot).length,5);
  assert.notEqual(own.role,other.role);
  assert.equal(publicView.brewing.confirmedTargets.length,0);
  assert.equal(Object.hasOwn(publicView.brewing,'plan'),false);
});

test('brewing actions require current round, private receipts restore without redealing',()=>{
  let table,prompt;
  for(let seed=1;seed<=100;seed++){
    table=setup(official,seed);assert.ok(table.startNarration(settings));
    prompt=table.view(host.clientUid).brewing.prompt;
    if(prompt?.count===2)break;
  }
  assert.equal(prompt?.count,2);
  const packet=action(table,prompt.kind,prompt.targets.slice(0,2));
  assert.equal(table.act(host.clientUid,{...packet,revision:packet.revision-1}),false);
  assert.equal(table.act('walk-in',packet),false);
  assert.equal(table.act(host.clientUid,{...packet,targets:[packet.targets[0],packet.targets[0]]}),false);
  assert.ok(table.act(host.clientUid,packet));
  assert.equal(table.act(host.clientUid,packet),false);
  assert.deepEqual(table.view(host.clientUid).brewing.confirmedTargets,packet.targets);
  assert.deepEqual(table.view(guest.clientUid).brewing.confirmedTargets,[]);
  const saved=JSON.parse(JSON.stringify(table.exportSave()));
  const profiles=new Map([[host.clientUid,host],[guest.clientUid,guest]]);
  const restored=tableFor(123);
  assert.ok(restored.restoreSave(saved,profiles));assert.ok(restored.paused);
  assert.equal(restored.view(host.clientUid).role,null);
  assert.ok(restored.setConnected(host.clientUid,true));assert.ok(restored.setConnected(guest.clientUid,true));
  assert.deepEqual(restored.view(host.clientUid).brewing.confirmedTargets,packet.targets);
  assert.deepEqual(restored.exportSave().brewing.plan,saved.brewing.plan);
  assert.ok(restored.pause(false));assert.equal(restored.act(host.clientUid,packet),false);
  assert.ok(restored.stepTest());assert.equal(restored.phase,'day');
  const edited=structuredClone(saved);edited.brewing.plan.roles[0]='not-a-role';
  assert.throws(()=>tableFor().restoreSave(edited,profiles));
});

test('AI practice advances through real nominations, voting and a reveal; end returns to local pool',()=>{
  for(let n=5;n<=9;n++){
    const t=setup(JSON.stringify(Brewing.generate(n,seedRng(n))),n);
    assert.ok(t.startNarration({...settings,seats:n}));
    let ballot=false;
    for(let i=0;i<160&&t.active;i++){
      assert.ok(t.stepTest());ballot ||= t.phase==='vote';
    }
    assert.ok(ballot);assert.equal(t.phase,'finished');assert.ok(['light','fog'].includes(t.winner));
    assert.equal(t.view(null).roles.filter(Boolean).length,n);
    assert.ok(t.end());assert.equal(t.view(null).brewing,undefined);assert.ok(t.reference);
  }
});

test('custom effect imports cannot be silently converted to the base game',()=>{
  const src=JSON.stringify(Brewing.ids.map(id=>({id,...(id==='chef'?{effect:'inspect'}:{})})));
  const t=setup(src);
  assert.equal(t.startNarration(settings),false);assert.equal(t.phase,'waiting');
});

test('all nine seats accept humans on a fresh table, but a tenth seat and a ten-player game are invalid',()=>{
  const t=tableFor();
  const players=Array.from({length:9},(_,i)=>({clientUid:'human-'+i,nickname:'玩家'+i}));
  players.forEach((p,i)=>assert.ok(t.enter(p,i)));
  assert.equal(t.enter({clientUid:'extra'},9),false);
  assert.equal(t.startNarration({mode:'brewing',seats:10,test:false}),false);
  assert.ok(t.startNarration({mode:'brewing',seats:9,test:false}));
  assert.equal(t.view(players[8].clientUid).selfSeat,8);
  assert.equal(t.view(null).seats.filter(p=>p.bot).length,0);
});

test('legacy eight-vector active checkpoint restores an in-flight ballot without redealing',()=>{
  const t=tableFor(77);
  const profiles=new Map(Array.from({length:8},(_,i)=>['human-'+i,{clientUid:'human-'+i,nickname:'玩家'+i}]));
  [...profiles.values()].forEach((p,i)=>assert.ok(t.enter(p,i)));
  assert.ok(t.startNarration({mode:'brewing',seats:8,test:false}));assert.ok(t.advance());
  const target=t.brewing.actual.findIndex((id,i)=>i!==0&&id!=='virgin');
  assert.ok(t.act('human-0',action(t,'nominate',[target])));
  assert.ok(t.act('human-1',action(t,'yes',[])));
  const data=JSON.parse(JSON.stringify(t.exportSave()));
  for(const key of ['seats','roles','moves','done','notes','alive','draw','roleIndices'])data[key].pop();
  for(const key of ['actual','shownAtDusk','alive','publicAlive','ghost','slayClaim','virginUsed','notes','moves'])data.brewing[key].pop();
  data.brewing.day.ballot.votes.pop();
  const restored=tableFor();assert.ok(restored.restoreSave(data,profiles));
  assert.equal(restored.seats[8],null);assert.equal(restored.brewing.day.ballot.votes[8],null);
  assert.equal(restored.brewing.day.ballot.votes[1],true);assert.deepEqual(restored.brewing.plan,data.brewing.plan);
  const mixed=structuredClone(data);mixed.brewing.day.ballot.votes.push(null);
  assert.throws(()=>tableFor().restoreSave(mixed,profiles),/存档无效/);
});
