'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const WebSocket=require('ws');
const {RoomServer}=require('../src/server/roomServer');
const {presets}=require('../src/games/fogbell/scripts');
const defaults={host:'127.0.0.1',port:0,disableLanDiscovery:true,walkEnabled:true};

async function join(t,info,uid,auth={}){
  const ws=new WebSocket(info.localUrl),frames=[];
  ws.on('message',data=>frames.push(JSON.parse(data)));
  t.after(()=>ws.terminate());await once(ws,'open');
  function send(type,args={}){ws.send(JSON.stringify({type,...args}));}
  async function next(type,match=()=>true,from=0){
    const signal=AbortSignal.timeout(3500);
    for(;;){
      const seen=frames.slice(from).find(m=>m.type===type&&match(m));if(seen)return seen;
      try{await once(ws,'message',{signal});}catch(error){throw new Error(`${uid} waiting for ${type}: ${match}`,{cause:error});}
    }
  }
  async function sync(){const mark=frames.length;send('ping');return next('pong',undefined,mark);}
  send('join',{roomCode:info.roomCode,clientUid:uid,nickname:uid,walk:true,...auth});
  return {ws,uid,frames,send,next,sync};
}
const version=view=>({floorId:view.floorId,roundId:view.roundId,revision:view.revision});
async function sit(room,client,seat){
  const f=room.social.floors.get(1),a=[...f.walk.actors.values()].find(p=>p.clientUid===client.uid),q=f.walk.seats[seat];
  assert.ok(a);assert.ok(q);const scale=1+1.72/Math.hypot(q.x,q.z);
  Object.assign(a,{x:q.x*scale,z:q.z*scale,y:0,dx:0,dz:0,expires:0});
  const mark=client.frames.length;client.send('world_interact',{floorId:1});
  const seated=await client.next('floor_state',m=>m.floor===1&&m.game==='fogbell'&&m.seated,mark);
  const view=await client.next('fog_state',m=>m.floorId===1&&m.selfSeat===seat,mark);
  assert.ok(client.frames.indexOf(seated)<client.frames.indexOf(view));
  return view;
}

test('real WebSockets: Fogbell checkpoint resumes the same private seat and stage without persisting whispers',async t=>{
  const room=new RoomServer({...defaults,startGame:'empty'}),info=await room.start();t.after(()=>room.stop());
  const host=await join(t,info,'fog-save-host',{hostKey:info.hostKey}),peer=await join(t,info,'fog-save-peer');
  const owner=await host.next('welcome'),visitor=await peer.next('welcome');
  await Promise.all([host.next('walk_state'),peer.next('walk_state')]);
  host.send('floor_assign',{floorId:1,game:'fogbell'});
  await host.next('floor_state',m=>m.game==='fogbell');
  const floor=room.social.floors.get(1);
  assert.equal(floor.capacity,9);assert.equal(floor.walk.seats.length,9);assert.equal(floor.walk.square,false);
  const seated=await sit(room,host,0);
  assert.equal(seated.canStart,false);
  await sit(room,peer,2);
  const ready=await host.next('fog_state',m=>m.canStart);
  assert.equal(ready.selfSeat,0);
  let mark=peer.frames.length;
  peer.send('fog_config',{...version(ready),start:true});
  await peer.next('floor_notice',m=>/桌主/.test(m.message),mark);
  assert.equal(floor.table.phase,'waiting');
  const script={...presets[0],roles:['blade','sounder','shrouder','watcher','keeper']};
  floor.table.rng=()=>.9999;
  host.send('fog_config',{...version(ready),config:{script},start:true});
  const live=await host.next('fog_state',m=>m.phase==='night');
  assert.equal(live.team,'fog');assert.deepEqual(live.whisperTargets.filter(i=>!live.seats[i].bot),[2]);
  const firstPeer=await peer.next('fog_state',m=>m.phase==='night'&&m.selfSeat===2);
  assert.equal(firstPeer.role,'sounder');assert.equal(firstPeer.team,'light');
  assert.equal(live.seats.filter(s=>s.bot).length,3);
  const secret='蓝灯编号·仅本局双向私聊';
  host.send('fog_action',{...version(live),kind:'whisper',target:2,text:secret});
  await peer.next('fog_state',m=>m.messages.some(row=>row.text===secret));
  peer.ws.close();await once(peer.ws,'close');
  await host.next('fog_state',m=>m.phase==='night'&&!m.seats[2].connected);
  const impostor=await join(t,info,peer.uid);await impostor.next('error');
  const returning=await join(t,info,peer.uid,{playerToken:visitor.playerToken});
  const reconnected=await returning.next('fog_state',m=>m.selfSeat===2&&m.messages.some(row=>row.text===secret));
  assert.equal(reconnected.role,firstPeer.role);
  host.send('fog_config',{...version(live),paused:true});
  const paused=await host.next('fog_state',m=>m.phase==='night'&&m.paused);
  assert.ok(paused.remainingMs>0&&paused.endsAt===null);
  const save=JSON.parse(JSON.stringify(room.exportSave(host.uid)));
  const game=save.club.floors[0].table;
  assert.equal(save.summary.phase,'night');assert.equal(save.summary.game,'fogbell');
  assert.equal(game.remainingMs,paused.remainingMs);
  assert.deepEqual(game.botSeats,live.seats.flatMap((seat,i)=>seat.bot?[i]:[]));assert.ok(!JSON.stringify(save).includes(secret));
  assert.equal(Object.hasOwn(game,'messages'),false);
  const invalid=structuredClone(save);invalid.club.floors[0].table.seats[0]='forged';
  assert.throws(()=>RoomServer.fromSave(invalid,defaults),/血染钟楼/);
  await room.stop();

  const restored=RoomServer.fromSave(save,defaults);t.after(()=>restored.stop());
  const reopened=await restored.start();
  const a=await join(t,reopened,host.uid,{hostKey:reopened.hostKey,playerToken:owner.playerToken});
  const saved=await a.next('fog_state',m=>m.selfSeat===0&&m.paused);
  assert.equal(saved.role,live.role);assert.deepEqual(saved.messages,[]);
  assert.equal(saved.remainingMs,game.remainingMs);
  mark=a.frames.length;a.send('fog_config',{...version(saved),paused:false});
  await a.next('floor_notice',m=>/存档/.test(m.message),mark);
  const spectator=await join(t,reopened,'fog-observer');
  const observer=await spectator.next('fog_state',m=>m.selfSeat===-1&&m.phase==='night');
  assert.equal(observer.role,null);assert.equal(observer.team,null);assert.equal(Object.hasOwn(observer,'roles'),false);
  assert.deepEqual([observer.messages,observer.notes,observer.whisperTargets],[[],[],[]]);
  const b=await join(t,reopened,peer.uid,{playerToken:visitor.playerToken});
  const recovered=await b.next('fog_state',m=>m.selfSeat===2&&m.paused);
  assert.equal(recovered.role,firstPeer.role);assert.deepEqual(recovered.messages,[]);
  a.send('fog_config',{...version(saved),paused:false});
  const continued=await b.next('fog_state',m=>!m.paused&&m.phase==='night');
  assert.ok(continued.endsAt>Date.now());assert.equal(continued.roundId,live.roundId);
  assert.deepEqual(continued.whisperTargets.filter(i=>!continued.seats[i].bot),[0]);
  a.send('fog_config',{...version(continued),end:true});
  const done=await a.next('fog_state',m=>m.phase==='waiting'&&m.roundId===live.roundId&&m.selfSeat===0);
  assert.equal(done.seats.filter(s=>s.bot).length,0);
  mark=a.frames.length;a.send('fog_action',{...version(done),kind:'stand'});
  await a.next('floor_state',m=>!m.seated,mark);
  await a.next('fog_state',m=>m.selfSeat===-1,mark);
  await a.next('walk_state',m=>m.players.some(p=>p.clientUid===a.uid),mark);
});

for(const direct of [true,false])test(`single-player Fogbell ${direct?'direct practice':'empty club practice'} fills AI seats`,async t=>{
  const room=new RoomServer({...defaults,...(direct?{practiceGame:'fogbell'}:{startGame:'empty',clubPractice:true})});
  const info=await room.start();t.after(()=>room.stop());
  const host=await join(t,info,'fog-practice',{hostKey:info.hostKey});
  let waiting;
  if(direct)waiting=await host.next('fog_state',m=>m.selfSeat===0&&m.canStart);
  else{
    await host.next('walk_state');host.send('floor_assign',{floorId:1,game:'fogbell'});
    await host.next('floor_state',m=>m.game==='fogbell');
    waiting=await sit(room,host,7);assert.equal(waiting.canStart,true);
  }
  host.send('fog_config',{...version(waiting),start:true});
  const started=await host.next('fog_state',m=>m.phase==='night');
  assert.equal(started.selfSeat,direct?0:7);assert.equal(started.seats.filter(s=>s.bot).length,4);
  assert.ok(started.role);assert.equal(typeof started.endsAt,'number');
});

test('private messages cross factions without notifying another seated player or the rail',async t=>{
  const room=new RoomServer({...defaults,startGame:'fogbell'});
  const info=await room.start();
  t.after(()=>room.stop());
  const a=await join(t,info,'chair-zero',{hostKey:info.hostKey});
  const b=await join(t,info,'chair-two'),c=await join(t,info,'chair-four'),rail=await join(t,info,'rail');
  for(const p of [a,b,c,rail])await p.next('welcome');
  for(const [player,index] of [[a,0],[b,4],[c,8]])await sit(room,player,index);
  const f=room.social.floors.get(1);
  f.table.rng=()=>.9999;
  const ready=await a.next('fog_state',m=>m.seats[8]?.uid==='chair-four'&&m.canStart);
  a.send('fog_config',{...version(ready),start:true});
  const [source,target,third,observer]=await Promise.all([a,b,c,rail].map(p=>p.next('fog_state',m=>m.phase==='night')));
  assert.notEqual(source.team,target.team);
  assert.deepEqual(source.whisperTargets.filter(i=>!source.seats[i].bot),[4,8]);
  assert.equal(third.selfSeat,8);
  assert.equal(observer.selfSeat,-1);
  const marks=[c.frames.length,rail.frames.length];
  const text='只给二号座位的线索';
  a.send('fog_action',{...version(source),kind:'whisper',target:4,text});
  for(const p of [a,b])await p.next('fog_state',m=>m.messages.some(item=>item.text===text));
  await Promise.all([c.sync(),rail.sync()]);
  for(const [i,p] of [c,rail].entries()){
    assert.ok(!JSON.stringify(p.frames).includes(text));
    assert.equal(p.frames.slice(marks[i]).filter(m=>m.type==='fog_state').length,0);
  }
  rail.send('fog_action',{...version(source),kind:'whisper',target:4,text:'fraud'});
  await rail.sync();await b.sync();
  assert.ok(!JSON.stringify(b.frames).includes('fraud'));
});

test('imported id list rejects manual draws and old eight-seat draws restore as an unlocked shared list',async t=>{
  const room=new RoomServer({...defaults,startGame:'fogbell'});
  const info=await room.start();t.after(()=>room.stop());
  const a=await join(t,info,'author',{hostKey:info.hostKey}),b=await join(t,info,'player'),c=await join(t,info,'spectator');
  for(const p of [a,b,c])await p.next('welcome');
  await sit(room,a,0);await sit(room,b,4);
  const ready=await a.next('fog_state',v=>v.canStart);
  const reference=JSON.stringify(Array.from({length:25},(_,i)=>({id:'reader-'+i,privateRecord:'never included'})));
  b.send('fog_config',{...version(ready),reference});await b.sync();
  const table=room.social.floors.get(1).table;
  assert.equal(table.reference,null);
  a.send('fog_config',{...version(ready),reference});
  const shared=await b.next('fog_state',v=>v.reference);
  assert.equal(JSON.parse(shared.reference).roles.length,25);
  assert.ok(!shared.reference.includes('never included'));
  assert.equal(shared.canStart,false);assert.equal(table.start(),false);
  a.send('fog_config',{...version(shared),draw:true});
  await a.next('floor_notice',m=>/不再单独分配/.test(m.message));
  for(const p of [a,b,c]){
    const v=table.view(p.uid);
    assert.equal(v.drawn,false);assert.equal(v.myIndex,null);assert.equal(v.role,null);
    assert.equal(v.draw,undefined);assert.ok(v.seats.every(s=>s.myIndex===undefined));
  }
  const saved=table.exportSave();
  for(const key of ['seats','roles','moves','done','notes','alive','draw'])saved[key].pop();
  saved.draw[0]=0;saved.draw[4]=1;
  const restored=new (require('../src/games/fogbell/server').FogbellTable)(()=>{});
  restored.restoreSave(saved,table.members);restored.setConnected(a.uid,true);
  assert.equal(restored.view(a.uid).myIndex,null);
  assert.equal(restored.seats.length,9);
  assert.equal(restored.setReference(null),true);
  const mixed={...saved,alive:[...saved.alive,false]};
  assert.throws(()=>restored.restoreSave(mixed,table.members),/存档无效/);
  a.send('fog_config',{...version(shared),reference:null});
  await b.next('fog_state',v=>!v.reference&&v.revision>shared.revision);
  assert.ok(table.ready);
});

test('real WebSockets: only the manager can start or step a test and stale requests do not skip a phase',async t=>{
  const room=new RoomServer({...defaults,startGame:'empty'}),info=await room.start();t.after(()=>room.stop());
  const host=await join(t,info,'test-host',{hostKey:info.hostKey}),peer=await join(t,info,'test-peer');
  await Promise.all([host.next('walk_state'),peer.next('walk_state')]);
  host.send('floor_assign',{floorId:1,game:'fogbell'});
  await host.next('floor_state',m=>m.game==='fogbell');
  const seated=await sit(room,host,3);
  host.send('fog_config',{...version(seated),reference:'["r1","r2","r3","r4","r5","r6"]'});
  const shared=await host.next('fog_state',m=>!!m.reference);
  const narration={indices:[3,2,4,0,1],keys:['blade','keeper','sounder','watcher','watcher'],test:true};
  const request={...version(shared),narration};
  let mark=peer.frames.length;
  peer.send('fog_config',request);
  await peer.next('floor_notice',m=>/桌主/.test(m.message),mark);
  host.send('fog_config',request);
  const night=await host.next('fog_state',m=>m.phase==='night');
  const visitor=await peer.next('fog_state',m=>m.phase==='night');
  assert.ok(night.narration.test&&night.seats.filter(s=>s.bot).length===4);
  assert.ok(narration.indices.includes(night.myIndex));
  assert.equal(visitor.myIndex,null);assert.equal(visitor.role,null);assert.equal(visitor.revealedIndices,undefined);
  const step={...version(night),stepTest:true};
  mark=peer.frames.length;
  peer.send('fog_config',step);
  await peer.next('floor_notice',m=>/桌主/.test(m.message),mark);
  host.send('fog_config',step);
  const day=await host.next('fog_state',m=>m.phase==='day');
  mark=host.frames.length;
  host.send('fog_config',step);
  await host.next('floor_notice',m=>/已变化/.test(m.message),mark);
  assert.equal(room.social.floors.get(1).table.phase,'day');
  host.send('fog_config',{...version(day),end:true});
  const back=await host.next('fog_state',m=>m.phase==='waiting'&&m.roundId===night.roundId);
  assert.equal(back.reference,shared.reference);
  assert.equal(back.seats.filter(s=>s.bot).length,0);
  await sit(room,peer,0);
  const ready=await host.next('fog_state',m=>m.roundId===night.roundId&&m.seats[0]?.uid===peer.uid);
  const config=require('../src/games/fogbell/narration').exportSetup(JSON.parse(shared.reference),narration);
  host.send('fog_config',{...version(ready),reference:config});
  const configured=await host.next('fog_state',m=>m.revision>ready.revision&&m.reference?.includes('strike'));
  host.send('fog_config',{...version(configured),narration:{...narration,indices:[0,1,2,3,4],test:false}});
  const regular=await host.next('fog_state',m=>m.roundId>night.roundId&&m.phase==='night');
  assert.equal(regular.narration.test,false);
  assert.ok(regular.remainingMs>5000);
  mark=host.frames.length;
  host.send('fog_config',{...version(regular),stepTest:true});
  await host.next('floor_notice',m=>/测试局/.test(m.message),mark);
  assert.equal(room.social.floors.get(1).table.phase,'night');
});


test('nine-seat default storyteller: whispers and night receipts stay private, reconnect and nomination work',async t=>{
  const {ids,plan}=require('../src/games/fogbell/brewing');
  const room=new RoomServer({...defaults,startGame:'fogbell'});
  const info=await room.start();t.after(()=>room.stop());
  const a=await join(t,info,'brew-owner',{hostKey:info.hostKey});
  const b=await join(t,info,'brew-friend'),rail=await join(t,info,'brew-rail');
  const auth=await a.next('welcome');await b.next('welcome');await rail.next('welcome');
  await sit(room,a,0);await sit(room,b,8);
  const waiting=await a.next('fog_state',m=>m.selfSeat===0&&m.seats[8]?.uid===b.uid);
  assert.equal(waiting.reference,undefined);
  const table=room.social.floors.get(1).table;
  const rng=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/0x100000000);
  let seed=1;
  const wanted=seed=>{const deal=plan(ids,9,rng(seed)).roles;return deal[0]==='fortune_teller'&&deal[8]!=='virgin';};
  while(seed<1000&&!wanted(seed))seed++;
  assert.ok(seed<1000);table.rng=rng(seed);
  const request={...version(waiting),narration:{mode:'brewing',seats:9,test:false}};
  b.send('fog_config',request);await b.next('floor_notice',m=>/桌主/.test(m.message));
  a.send('fog_config',request);
  const own=await a.next('fog_state',m=>m.brewing?.prompt?.count===2);
  const peer=await b.next('fog_state',m=>m.brewing),observer=await rail.next('fog_state',m=>m.brewing);
  assert.equal(own.role,'fortune_teller');assert.equal(observer.brewing.role,null);
  assert.deepEqual(observer.config.script.roles,ids);assert.equal(observer.brewing.revealed,null);
  assert.equal(peer.selfSeat,8);assert.equal(observer.seats.filter(p=>p.uid).length,9);
  const whisper='给九号位的私聊';
  const watching=rail.frames.length;
  a.send('fog_action',{...version(own),kind:'whisper',target:8,text:whisper});
  for(const p of [a,b])await p.next('fog_state',m=>m.messages.some(row=>row.text===whisper));
  await rail.sync();assert.equal(rail.frames.slice(watching).filter(m=>m.type==='fog_state').length,0);
  const targets=[0,8],mark=a.frames.length;
  a.send('fog_action',{...version(own),floorId:2,kind:own.brewing.prompt.kind,targets});await a.sync();
  assert.equal(table.view(a.uid).brewing.submitted,false);
  a.send('fog_action',{...version(own),revision:own.revision-1,kind:own.brewing.prompt.kind,targets});await a.sync();
  assert.equal(table.view(a.uid).brewing.submitted,false);
  a.send('fog_action',{...version(own),kind:own.brewing.prompt.kind,targets});
  const receipt=await a.next('fog_state',m=>m.brewing?.submitted,mark);
  assert.deepEqual(receipt.brewing.confirmedTargets,targets);
  assert.deepEqual(peer.brewing.confirmedTargets,[]);assert.deepEqual(observer.brewing.confirmedTargets,[]);
  await Promise.all([b.sync(),rail.sync()]);
  for(const client of [b,rail])assert.ok(client.frames.filter(m=>m.brewing).every(m=>!m.brewing.confirmedTargets.length));
  a.ws.close();await once(a.ws,'close');
  const reconnected=await join(t,info,a.uid,{hostKey:info.hostKey,playerToken:auth.playerToken});
  const again=await reconnected.next('fog_state',m=>m.selfSeat===0&&m.brewing?.submitted);
  assert.deepEqual(again.brewing.confirmedTargets,targets);assert.equal(again.role,own.role);
  assert.ok(table.advance());
  const day=await reconnected.next('fog_state',m=>m.phase==='day');
  const clue=day.notes.find(n=>n.round===1&&/^1号与9号中(有|没有)恶魔。$/.test(n.text));
  assert.ok(clue,'the reconnected Fortune Teller must receive the adjudicated clue');
  await Promise.all([b,rail].map(async p=>{
    const otherDay=await p.next('fog_state',m=>m.phase==='day');
    assert.ok(!otherDay.notes.some(n=>n.text===clue.text)&&!otherDay.history.some(n=>n.text.includes(clue.text)));
  }));
  assert.ok(day.brewing.choices.find(c=>c.kind==='nominate').targets.includes(8));
  reconnected.send('fog_action',{...version(day),kind:'nominate',targets:[8]});
  const [hostVote,peerVote,railVote]=await Promise.all([reconnected,b,rail].map(p=>p.next('fog_state',m=>m.phase==='vote')));
  for(const v of [hostVote,peerVote,railVote])assert.deepEqual(v.brewing.ballot,{nominee:8,nominator:0,threshold:5});
  const bot=day.seats.findIndex(s=>s.bot), chatMark=reconnected.frames.length;
  const otherMarks=[b.frames.length,rail.frames.length];
  reconnected.send('fog_action',{...version(hostVote),kind:'whisper',target:bot,text:'这轮怎么投？'});
  const answer=await reconnected.next('fog_state',m=>m.messages.some(row=>row.from===bot&&row.to===0),chatMark);
  assert.equal(answer.revision,hostVote.revision);assert.equal(answer.phase,'vote');
  assert.match(answer.messages.at(-1).text,/9号.*5票/);
  await Promise.all([b.sync(),rail.sync()]);
  for(const [i,p] of [b,rail].entries())assert.equal(p.frames.slice(otherMarks[i]).filter(m=>m.type==='fog_state').length,0);
  const marks=[b.frames.length,rail.frames.length];
  reconnected.send('fog_action',{...version(hostVote),kind:'yes',targets:[]});
  await reconnected.next('fog_state',m=>m.phase==='vote'&&m.brewing.submitted);
  await Promise.all([b.sync(),rail.sync()]);
  for(const [i,p] of [b,rail].entries())assert.equal(p.frames.slice(marks[i]).filter(m=>m.type==='fog_state').length,0);
  const restored=new (require('../src/games/fogbell/server').FogbellTable)(()=>{});
  const saved=table.exportSave();restored.restoreSave(saved,table.members);
  assert.equal(restored.brewing.day.ballot.threshold,5);
  assert.equal(restored.brewing.day.ballot.votes[0],true);
  b.send('fog_action',{...version(peerVote),kind:'no',targets:[]});
  const next=await reconnected.next('fog_state',m=>m.phase==='day'&&m.brewing.standings.length===1);
  assert.equal(next.brewing.nominationStatus,'used');
  assert.ok(!next.brewing.choices.some(c=>c.kind==='nominate'));
  assert.ok(rail.frames.every(m=>!m.messages?.some(row=>row.text===whisper)));
});
