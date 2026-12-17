'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { CLUB_LAYOUT: L } = require('../src/shared/protocol');

const options={host:'127.0.0.1',port:0,disableLanDiscovery:true,liftTimes:{close:25,travel:30,open:15}};
async function connect(t,info,uid,auth={}) {
  const ws=new WebSocket(info.localUrl),history=[];
  ws.on('message',packet=>history.push(JSON.parse(packet)));
  t.after(()=>ws.terminate());
  await once(ws,'open');
  const send=(type,fields={})=>ws.send(JSON.stringify({type,...fields}));
  const next=async(type,check=()=>true,from=0)=>{
    const signal=AbortSignal.timeout(6000);
    for(;;){const result=history.slice(from).find(msg=>msg.type===type&&check(msg));if(result)return result;await once(ws,'message',{signal});}
  };
  const sync=async()=>{const from=history.length;send('ping');return next('pong',undefined,from);};
  send('join',{roomCode:info.roomCode,clientUid:uid,nickname:uid,walk:true,...auth});
  return {uid,ws,history,send,next,sync};
}
const actor=(room,floor,c)=>[...room.social.world(floor).actors.values()].find(p=>p.clientUid===c.uid);
const place=(room,floor,c,x,z,yaw=Math.PI)=>{
  const p=actor(room,floor,c);assert.ok(p,`missing ${c.uid} in floor ${floor}`);
  Object.assign(p,{x,z,yaw,y:0,dx:0,dz:0,aimYaw:null,expires:0});return p;
};
function action(view,floorId,action,other={}){return {floorId,roundId:view.roundId,revision:view.revision,action,...other};}
async function travel(room,c,from,to,during=()=>{}) {
  let i=c.history.length;
  if(room.social.floors.get(from).lifts[0].phase!=='open'){
    place(room,from,c,L.liftCalls[0],L.doorZ-1.05);
    c.send('world_interact',{floorId:from,liftCall:0});
    await c.next('walk_state',m=>m.floor===from&&m.lifts[0].phase==='open',i);
  }
  place(room,from,c,L.lifts[0]+L.keypadOffset-.35,L.doorZ+L.keypadDepth-1.6);
  i=c.history.length;c.send('lift_select',{floorId:from,floor:to,lift:0});
  await c.next('lift_ride',m=>m.to===to&&m.phase==='closing',i);during();
  await c.next('lift_ride',m=>m.to===to&&m.phase==='arrived',i);
}
async function sit(room,floor,c,seat,type) {
  const q=room.social.world(floor).seats[seat],scale=1+1.72/Math.hypot(q.x,q.z);
  place(room,floor,c,q.x*scale,q.z*scale);
  const from=c.history.length;c.send('world_interact',{floorId:floor});
  return c.next(type,m=>m.floorId===floor&&(m.view?.viewerSeat??m.selfSeat)===seat,from);
}
async function startMahjong(c,floor,v,table={}){
  const from=c.history.length;
  c.send('mahjong_config',{floorId:floor,config:{...v.config,...table,clock:'off'}});
  const ready=await c.next('mahjong_state',m=>m.floorId===floor&&m.config.clock==='off',from);
  c.send('mahjong_action',action(ready,floor,'start'));
  return c.next('mahjong_state',m=>m.floorId===floor&&m.phase==='playing'&&m.hand.length===14,from);
}

test('real WebSockets: four-floor JSON checkpoint preserves private tables, active seats, stable numbering and a cue pose',async t=>{
  const room=new RoomServer({...options,startGame:'empty',walkEnabled:true});
  const info=await room.start();t.after(()=>room.stop());
  const [a,b,c,d,e]=await Promise.all(['save-host','save-bigblind','save-button','save-shanghai','save-cue'].map((uid,i)=>connect(t,info,uid,i===0?{hostKey:info.hostKey}:{})));
  const byUid=new Map();
  for(const p of [a,b,c,d,e]){byUid.set(p.uid,await p.next('welcome'));await p.next('walk_state');}
  const social=room.social;
  a.send('floor_assign',{floorId:1,game:'riichi'});
  await a.next('floor_state',m=>m.game==='riichi');
  const p=social.addFloor(null,'poker'),s=social.addFloor(null,'shanghai'),dummy=social.addFloor();
  const gone=a.history.length;a.send('floor_delete',{floorId:1,targetFloor:dummy.id,instance:dummy.instance});
  await a.next('floor_notice',m=>m.message.includes('已删除'),gone);
  const pool=social.addFloor(e.uid,'pool');
  assert.deepEqual(social.descriptors().map(f=>[f.id,f.number]),[[1,1],[2,2],[3,3],[5,4]]);

  const r=await sit(room,1,a,0,'mahjong_state');
  const riichi=await startMahjong(a,1,r);
  await travel(room,c,1,p.id,()=>assert.throws(()=>room.exportSave(a.uid),/电梯/));
  await sit(room,p.id,c,0,'state'); // First seated becomes this table's owner.
  await travel(room,b,1,p.id);
  await sit(room,p.id,b,1,'state');
  c.send('start_hand',{floorId:p.id});
  const first=(await c.next('state',v=>v.floorId===p.id&&v.view.actingSeat===0&&v.view.handId===1)).view;
  c.send('action',{floorId:p.id,handId:first.handId,actionId:'before-save-call',actionType:'call'});
  const big=(await b.next('state',v=>v.floorId===p.id&&v.view.actingSeat===1&&v.view.seats[1]?.streetBet===20)).view;
  assert.equal(big.seats[0].holeCards,null);assert.equal(big.seats[1].holeCards.length,2);

  await travel(room,d,1,s.id);
  const sh=await sit(room,s.id,d,0,'mahjong_state');
  const shanghai=await startMahjong(d,s.id,sh,{variant:'qiao'});
  d.send('mahjong_seat',{floorId:s.id,stand:true,pauseFirst:true});
  await d.next('mahjong_state',m=>m.floorId===s.id&&m.paused&&m.selfSeat===-1&&m.reserved);
  await d.next('walk_state',m=>m.floor===s.id&&m.players.some(p=>p.clientUid===d.uid));
  const dPose={x:-3.2,z:5.8,yaw:-.9};place(room,s.id,d,dPose.x,dPose.z,dPose.yaw);
  await travel(room,e,1,pool.id);
  e.send('mahjong_config',{floorId:pool.id,config:{mode:'solo'}});
  await e.next('pool_state',m=>m.floorId===pool.id&&m.config.mode==='solo');
  place(room,pool.id,e,L.poolCueRack.x-.81,L.poolCueRack.z+1.1);
  e.send('world_interact',{floorId:pool.id,poolCue:true});
  const took=await e.next('pool_state',m=>m.floorId===pool.id&&m.phase==='waiting'&&m.selfSeat===0);
  place(room,pool.id,e,L.terminalMahjong.x,L.terminalMahjong.z-1.1);
  e.send('pool_action',action(took,pool.id,'start'));
  const billiards=await e.next('pool_state',m=>m.floorId===pool.id&&m.phase==='playing');
  const pose={x:2,z:6.4,yaw:.73};place(room,pool.id,e,pose.x,pose.z,pose.yaw);
  e.send('pool_action',action(billiards,pool.id,'shoot',{dx:-1,dz:0,power:.055}));
  await e.next('pool_state',m=>m.floorId===pool.id&&m.moving);
  assert.throws(()=>room.exportSave(a.uid),/停稳/);
  const rolled=await e.next('pool_state',m=>m.floorId===pool.id&&m.shots===1&&!m.moving);
  assert.notDeepEqual(rolled.balls,billiards.balls);

  const save=JSON.parse(JSON.stringify(room.exportSave(a.uid)));
  const layout=save.club.floors.map(f=>[f.id,f.instance,f.number,f.game]);
  assert.deepEqual(save.club.cabins,[{floor:pool.id,phase:'open'},{floor:1,phase:'idle'}]);
  assert.equal(save.club.floors[0].lifts[0],'away');
  assert.throws(()=>RoomServer.fromSave({...save,club:{...save.club,cabins:[{floor:999,phase:'open'},save.club.cabins[1]]}},options),/轿厢/);
  assert.equal(save.club.members.find(m=>m.clientUid===e.uid).holdingCue,true);
  assert.deepEqual(save.club.members.find(m=>m.clientUid===e.uid).walk,pose);
  assert.equal(save.club.members.find(m=>m.clientUid===b.uid).seat,1);
  assert.ok(save.club.members.every(m=>!Object.hasOwn(m,'playerToken')&&!Object.hasOwn(m,'ws')));
  assert.throws(()=>RoomServer.fromSave({...save,club:{...save.club,nextFloorId:3}},options),/楼层|会所/);
  assert.throws(()=>RoomServer.fromSave({...save,club:{...save.club,members:[...save.club.members.slice(0,-1),save.club.members[0]]}},options),/玩家|会所/);
  await room.stop();
  // Older v0.53 files only recorded a held cue as the current floor's seat.
  for(const m of save.club.members){delete m.cueFloor;delete m.cueSlot;delete m.cueInstance;}

  const loaded=RoomServer.fromSave(save,options);t.after(()=>loaded.stop());
  assert.equal(loaded.wss,null);assert.equal(loaded.social.isBasePoker(1),false);
  assert.equal(loaded.social.floors.get(1).lifts[0].phase,'away');
  assert.equal(loaded.social.floors.get(pool.id).lifts[0].here,true);
  const bound=await loaded.start();assert.equal(bound.roomCode,info.roomCode);assert.notEqual(bound.roomId,info.roomId);
  assert.deepEqual(loaded.social.descriptors().map(f=>[f.id,f.instance,f.number,f.game]),layout);
  const newFloor=loaded.social.addFloor();assert.deepEqual([newFloor.id,newFloor.number],[6,5]);
  const impostor=await connect(t,bound,b.uid);await impostor.next('error');
  const mismatch=await connect(t,bound,'wrong-uid',{playerToken:byUid.get(b.uid).playerToken});await mismatch.next('error');
  assert.equal(loaded.social.savedMembers.has(b.uid),true);
  const watch=await connect(t,bound,'new-spectator');await watch.next('welcome');
  const masked=await watch.next('mahjong_state',m=>m.floorId===1&&m.paused);
  assert.deepEqual(masked.hand,[]);assert.equal(masked.selfSeat,-1);
  const retake=(prior,extra={})=>connect(t,bound,prior.uid,{playerToken:byUid.get(prior.uid).playerToken,...extra});
  const na=await retake(a,{hostKey:bound.hostKey}),nc=await retake(c);
  const east=await na.next('mahjong_state',m=>m.paused&&m.selfSeat===0&&m.floorId===1);
  assert.deepEqual(east.hand,riichi.hand);assert.equal(east.roundId,riichi.roundId);
  const cb=await nc.next('state',m=>m.floorId===p.id&&m.view.paused&&m.view.viewerSeat===0);
  assert.equal(cb.view.seats[1].holeCards,null);
  const pending=nc.history.length;nc.send('set_paused',{floorId:p.id,paused:false});
  await nc.next('floor_notice',m=>m.message.includes('存档'),pending);
  assert.equal(loaded.social.floors.get(p.id).table.paused,true);

  const nb=await retake(b),nd=await retake(d),ne=await retake(e);
  const again=(await nb.next('state',m=>m.floorId===p.id&&m.view.paused&&m.view.viewerSeat===1)).view;
  assert.deepEqual(again.seats[1].holeCards,big.seats[1].holeCards);assert.equal(again.actingSeat,big.actingSeat);
  assert.equal(again.seats[1].streetBet,20);assert.equal(again.seats[1].stack,big.seats[1].stack);
  const dAway=await nd.next('mahjong_state',m=>m.floorId===s.id&&m.selfSeat===-1&&m.paused&&m.reserved);
  assert.deepEqual(dAway.hand,[]);
  const shFrame=await nd.next('walk_state',m=>m.floor===s.id&&m.players.some(p=>p.clientUid===d.uid&&p.z===dPose.z));
  const dWalker=shFrame.players.find(p=>p.clientUid===d.uid);
  assert.deepEqual({x:dWalker.x,z:dWalker.z,yaw:dWalker.yaw},dPose);
  const dHand=await sit(loaded,s.id,nd,0,'mahjong_state');
  assert.equal(dHand.paused,true);assert.deepEqual(dHand.hand,shanghai.hand);assert.deepEqual(dHand.seats[0].flowers,shanghai.seats[0].flowers);
  assert.equal(dHand.remaining,shanghai.remaining);
  const cueState=await ne.next('floor_state',m=>m.floor===pool.id&&m.holdingCue);assert.equal(cueState.seated,true);
  const cueFrame=await ne.next('walk_state',m=>m.floor===pool.id&&m.players.some(p=>p.clientUid===e.uid&&p.poolCue&&p.z===pose.z));
  const cueActor=cueFrame.players.find(p=>p.clientUid===e.uid);
  assert.deepEqual({x:cueActor.x,z:cueActor.z,yaw:cueActor.yaw},pose);
  const stopped=await ne.next('pool_state',m=>m.floorId===pool.id&&m.paused&&m.selfSeat===0);
  assert.deepEqual(stopped.balls,rolled.balls);assert.equal(stopped.shots,1);

  nc.send('set_paused',{floorId:p.id,paused:false});
  await nb.next('state',m=>m.floorId===p.id&&!m.view.paused&&m.view.actingSeat===1);
  const raise={floorId:p.id,handId:again.handId,actionId:'after-save-raise',actionType:'raise',targetStreetBet:80};
  nb.send('action',raise);nb.send('action',raise);
  const after=(await nc.next('state',m=>m.floorId===p.id&&m.view.currentBet===80)).view;
  assert.equal(after.seats[1].stack,again.seats[1].stack-60);assert.equal(after.seats[1].holeCards,null);
  assert.equal(loaded.social.floors.get(1).table.paused,true);
  assert.equal(loaded.social.floors.get(s.id).table.paused,true);
  nd.send('mahjong_config',{floorId:s.id,paused:false});
  const shPlay=await nd.next('mahjong_state',m=>m.floorId===s.id&&!m.paused&&m.choices.length>0);
  const discard=shPlay.choices.find(choice=>choice.action==='discard');assert.ok(discard);
  nd.send('mahjong_action',action(shPlay,s.id,'discard',{index:discard.index}));
  await nd.next('mahjong_state',m=>m.floorId===s.id&&m.seats[0].river.length===1);
  assert.equal(loaded.social.floors.get(1).table.paused,true);
});


test('real WebSocket: a walker restored at a stationary lift keeps the pose and can ride out',async t=>{
  const room=new RoomServer({...options,startGame:'empty',walkEnabled:true});
  const info=await room.start();t.after(()=>room.stop());
  const player=await connect(t,info,'saved-cabin',{hostKey:info.hostKey});
  const oldWelcome=await player.next('welcome');await player.next('walk_state');
  const target=room.social.addFloor(null,'pool'),lift=1;
  place(room,1,player,L.liftCalls[lift],L.doorZ-1.05);
  player.send('world_interact',{floorId:1,liftCall:lift});
  await player.next('walk_state',m=>m.lifts[lift].phase==='open');
  const at={x:L.lifts[lift]+L.keypadOffset-.35,z:L.doorZ+L.keypadDepth-1.6,yaw:1.2};
  place(room,1,player,at.x,at.z,at.yaw);room.social.world(1).send();
  await player.next('walk_state',m=>m.atKeypad&&m.nearLift===lift);
  const save=JSON.parse(JSON.stringify(room.exportSave(player.uid)));
  assert.equal(save.club.floors[0].lifts[lift],'open');
  assert.deepEqual(save.club.members[0].walk,at);
  // If a stationary cabin had been marked idle, the saved occupant still
  // needs an open door; a closing/moving lift is never a legal checkpoint.
  delete save.club.cabins;
  for(const f of save.club.floors)f.lifts=f.lifts.map(phase=>phase==='away'?'idle':phase);
  save.club.floors[0].lifts[lift]='idle';
  save.snapshot.walkRules={batCost:24,jumpCost:5,punchCost:8,pickupDelayMs:800};
  await room.stop();
  const restored=RoomServer.fromSave(save,options);t.after(()=>restored.stop());
  assert.deepEqual(restored.walkRules,{...save.snapshot.walkRules,maxStamina:100,sprintCostPerSec:20});
  const bound=await restored.start();
  const local=await connect(t,bound,player.uid,{hostKey:bound.hostKey,playerToken:oldWelcome.playerToken});
  const frame=await local.next('walk_state',m=>m.insideLift&&m.atKeypad&&m.nearLift===lift);
  assert.equal(frame.lifts[lift].phase,'open');
  const p=frame.players.find(p=>p.clientUid===player.uid);assert.deepEqual({x:p.x,z:p.z,yaw:p.yaw},at);
  local.send('lift_select',{floorId:1,floor:target.id,lift});
  await local.next('lift_ride',m=>m.phase==='arrived'&&m.to===target.id);
  const table=await local.next('pool_state',m=>m.floorId===target.id);
  assert.equal(table.phase,'waiting');assert.equal(table.selfSeat,-1);assert.equal(table.shots,0);
});


test('real WebSockets: a cue stays attached through floors, a fresh room, and back to its original rack',async t=>{
  const room=new RoomServer({...options,startGame:'poker',walkEnabled:true});
  const info=await room.start();t.after(()=>room.stop());
  const h=await connect(t,info,'terminal-host',{hostKey:info.hostKey}),p=await connect(t,info,'cue-traveler'),w=await connect(t,info,'ground-watcher');
  const known=new Map();
  for(const c of [h,p,w]){known.set(c.uid,await c.next('welcome'));await c.next('walk_state');}
  const pool=room.social.addFloor(null,'pool'),mahjong=room.social.addFloor(null,'riichi');
  const terminal={x:L.terminalMahjong.x,z:L.terminalMahjong.z-1.1};
  await travel(room,h,1,pool.id);place(room,pool.id,h,terminal.x,terminal.z);
  h.send('mahjong_config',{floorId:pool.id,config:{mode:'solo'}});
  await h.next('pool_state',m=>m.floorId===pool.id&&m.config.mode==='solo');
  await travel(room,p,1,pool.id);
  const body=place(room,pool.id,p,L.poolCueRack.x-.81,L.poolCueRack.z+1.1);
  p.send('world_interact',{floorId:pool.id,poolCue:true});
  const ready=await h.next('pool_state',m=>m.floorId===pool.id&&m.canStart&&m.phase==='waiting');
  assert.equal(ready.selfSeat,-1);assert.equal(ready.shots,0);
  h.send('pool_action',action(ready,pool.id,'start'));
  const play=await p.next('pool_state',m=>m.floorId===pool.id&&m.phase==='playing'&&m.canShoot);
  assert.equal(play.selfSeat,0);
  await travel(room,p,pool.id,mahjong.id,()=>{
    assert.equal(pool.table.paused,true);assert.equal(pool.table.seats[0],p.uid);assert.equal(pool.table.canResume(),false);
  });
  const hall=await p.next('floor_state',m=>m.floor===mahjong.id&&m.holdingCue&&m.cueFloor===pool.id);
  assert.equal(hall.seated,false);assert.equal(actor(room,mahjong.id,p),body);
  const chair=room.social.world(mahjong.id).seats[0];
  place(room,mahjong.id,p,chair.x,chair.z+1.72);
  const from=p.history.length;
  p.send('world_interact',{floorId:mahjong.id});p.send('mahjong_seat',{floorId:mahjong.id});await p.sync();
  assert.deepEqual(mahjong.table.seats,[null,null,null,null]);assert.equal(actor(room,mahjong.id,p),body);
  p.send('world_interact',{floorId:mahjong.id,poolCue:false});
  await p.next('floor_notice',m=>m.message.includes('球杆架'),from);
  await travel(room,p,mahjong.id,1);
  const watchFrom=w.history.length;
  const pose={x:5.4,z:7.2,yaw:1.2};place(room,1,p,pose.x,pose.z,pose.yaw);room.social.world(1).send();
  const seen=await w.next('walk_state',m=>m.floor===1&&m.players.some(q=>q.clientUid===p.uid&&q.poolCue&&q.z===pose.z),watchFrom);
  assert.equal(seen.nearPoolReturn,undefined);
  h.send('mahjong_config',{floorId:pool.id,paused:false});
  await h.next('floor_notice',m=>m.message.includes('持杆者回到'));
  assert.equal(pool.table.paused,true);

  const save=JSON.parse(JSON.stringify(room.exportSave(h.uid)));
  const entry=save.club.members.find(m=>m.clientUid===p.uid);
  assert.deepEqual([entry.floor,entry.seat,entry.cueFloor,entry.cueSlot,entry.cueInstance],[1,null,pool.id,0,pool.instance]);
  assert.deepEqual(entry.walk,pose);
  await room.stop();
  const loaded=RoomServer.fromSave(save,options);t.after(()=>loaded.stop());
  const bound=await loaded.start();
  const rejoin=(prior,extra={})=>connect(t,bound,prior.uid,{playerToken:known.get(prior.uid).playerToken,...extra});
  const nh=await rejoin(h,{hostKey:bound.hostKey}),np=await rejoin(p);
  const ground=await np.next('floor_state',m=>m.floor===1&&m.holdingCue&&m.cueFloor===pool.id);
  assert.equal(ground.seated,false);
  const at=await np.next('walk_state',m=>m.floor===1&&m.players.some(q=>q.clientUid===p.uid&&q.poolCue&&q.z===pose.z));
  const physical=at.players.find(q=>q.clientUid===p.uid);assert.deepEqual({x:physical.x,z:physical.z,yaw:physical.yaw},pose);
  const resumedActor=actor(loaded,1,np);
  const chair0=loaded.walk.seats[0],chairScale=1+1.72/Math.hypot(chair0.x,chair0.z);
  place(loaded,1,np,chair0.x*chairScale,chair0.z*chairScale);
  np.send('take_seat',{floorId:1,seatIndex:0});await np.sync();
  assert.equal(loaded.players.has(0),false);
  const loadedPool=loaded.social.floors.get(pool.id);
  await nh.next('pool_state',m=>m.floorId===pool.id&&m.paused&&m.seats[0].away);
  nh.send('mahjong_config',{floorId:pool.id,paused:false});
  await nh.next('floor_notice',m=>m.message.includes('持杆者回到'));
  assert.equal(loadedPool.table.paused,true);
  await travel(loaded,np,1,pool.id);
  assert.equal(actor(loaded,pool.id,np),resumedActor);
  const onHome=await np.next('pool_state',m=>m.floorId===pool.id&&m.selfSeat===0&&m.paused&&m.roundId===play.roundId);
  assert.equal(loadedPool.table.paused,true);assert.deepEqual(onHome.balls,play.balls);
  nh.send('mahjong_config',{floorId:pool.id,paused:false});
  await np.next('pool_state',m=>m.floorId===pool.id&&!m.paused&&m.canShoot);
  place(loaded,pool.id,np,L.poolCueRack.x-.81,L.poolCueRack.z+1.1);
  np.send('world_interact',{floorId:pool.id,poolCue:false});
  await np.next('floor_state',m=>m.floor===pool.id&&!m.holdingCue&&m.cueFloor===null);
  assert.equal(loadedPool.table.occupied,0);

  const grabbed=np.history.length;np.send('world_interact',{floorId:pool.id,poolCue:true});
  await np.next('floor_state',m=>m.floor===pool.id&&m.holdingCue,grabbed);
  await travel(loaded,np,pool.id,mahjong.id);
  const gone=nh.history.length;np.ws.close();await once(np.ws,'close');
  await nh.next('pool_state',m=>m.floorId===pool.id&&m.phase==='waiting'&&m.seats.every(s=>!s.uid),gone);
  assert.equal(loadedPool.table.occupied,0);
});


test('real WebSockets: floor all-in pause and room restore keep the flop and runout clock',async t=>{
  const room=new RoomServer({...options,startGame:'empty',walkEnabled:true,allInRunoutDelayMs:1500});
  const info=await room.start();t.after(()=>room.stop());
  const host=await connect(t,info,'allin-host',{hostKey:info.hostKey}),peer=await connect(t,info,'allin-peer');
  const hostAuth=await host.next('welcome'),peerAuth=await peer.next('welcome');
  await Promise.all([host.next('walk_state'),peer.next('walk_state')]);
  host.send('floor_assign',{floorId:1,game:'poker'});
  await host.next('floor_state',m=>m.game==='poker'&&!m.basePoker);
  await sit(room,1,host,0,'state');await sit(room,1,peer,1,'state');
  host.send('configure_game',{floorId:1,config:{mode:'cash',bigBlind:20,startingStack:80},start:true});
  const live=await host.next('state',m=>m.view.phase==='preflop'&&m.view.actingSeat===0);
  const move=(p,actionType,actionId,more={})=>p.send('action',{floorId:1,handId:live.view.handId,actionType,actionId,...more});
  move(host,'call','real-place20');
  const paid=await peer.next('state',m=>m.view.actingSeat===1&&m.view.seats[1].streetBet===20);
  move(peer,'raise','real-place80',{targetStreetBet:80});
  move(peer,'raise','real-place80',{targetStreetBet:80});
  const raised=await host.next('state',m=>m.view.currentBet===80);
  assert.equal(raised.view.seats[1].stack,paid.view.seats[1].stack-60);
  assert.equal(raised.view.seats[1].holeCards,null);assert.equal(Boolean(raised.view.allInRunout),false);
  move(host,'call','real-lockAllIn');
  const locked=await peer.next('state',m=>m.view.allInRunout&&m.view.board.length===0);
  assert.equal(locked.view.seats[0].holeCards.length,2);
  assert.equal(typeof locked.view.allInEquities[0].equityPct,'number');
  const flop=await host.next('state',m=>m.view.allInRunout&&m.view.board.length===3);
  host.send('set_paused',{floorId:1,paused:true});
  await peer.next('state',m=>m.view.paused&&m.view.board.length===3);
  const checkpoint=JSON.parse(JSON.stringify(room.exportSave(host.uid)));
  const table=checkpoint.club.floors[0].table;
  assert.deepEqual(table.engine.board,flop.view.board);assert.ok(table.runoutMs>0&&table.runoutMs<=1500);
  await room.stop();

  const loaded=RoomServer.fromSave(checkpoint,options);t.after(()=>loaded.stop());
  const savedInfo=await loaded.start();
  const a=await connect(t,savedInfo,host.uid,{hostKey:savedInfo.hostKey,playerToken:hostAuth.playerToken});
  const held=await a.next('state',m=>m.view.paused&&m.view.viewerSeat===0);
  assert.deepEqual(held.view.board,flop.view.board);
  a.send('set_paused',{floorId:1,paused:false});
  await a.next('floor_notice',m=>/存档/.test(m.message));
  const b=await connect(t,savedInfo,peer.uid,{playerToken:peerAuth.playerToken});
  await b.next('state',m=>m.view.paused&&m.view.viewerSeat===1);
  a.send('set_paused',{floorId:1,paused:false});
  await b.next('state',m=>!m.view.paused&&m.view.allInRunout&&m.view.board.length===3);
  const turn=await b.next('state',m=>m.view.allInRunout&&m.view.board.length===4);
  const river=await b.next('state',m=>m.view.allInRunout&&m.view.board.length===5);
  const settled=await b.next('state',m=>m.view.phase==='hand_over'&&m.view.settlement!=null);
  assert.deepEqual(turn.view.board.slice(0,3),held.view.board);
  assert.deepEqual(river.view.board.slice(0,4),turn.view.board);
  assert.equal(settled.view.seats.reduce((sum,p)=>sum+(p?.stack??0),0),160);
  assert.ok(b.history.indexOf(turn)<b.history.indexOf(river)&&b.history.indexOf(river)<b.history.indexOf(settled));
});


test('parked cabins survive disk and a disconnected passenger reconnects outside a departed car',async t=>{
  const room=new RoomServer({...options,startGame:'empty',walkEnabled:true});
  const info=await room.start();t.after(()=>room.stop());
  const host=await connect(t,info,'car-host',{hostKey:info.hostKey}),guest=await connect(t,info,'car-guest');
  const welcomeA=await host.next('welcome'),welcomeB=await guest.next('welcome');
  await Promise.all([host.next('walk_state'),guest.next('walk_state')]);
  const up=room.social.addFloor();
  await travel(room,guest,1,up.id);
  assert.equal(room.social.floors.get(1).lifts[0].phase,'away');
  guest.ws.close();await once(guest.ws,'close');
  await host.next('floor_state',m=>!m.members.some(p=>p.uid===guest.uid)&&m.floors.some(f=>f.id===up.id));
  place(room,1,host,L.liftCalls[0],L.doorZ-1.05);
  const mark=host.history.length;
  host.send('world_interact',{floorId:1,liftCall:0});
  await host.next('walk_state',m=>m.lifts[0].here&&m.lifts[0].phase==='open',mark);
  const save=JSON.parse(JSON.stringify(room.exportSave(host.uid)));
  assert.equal(save.club.cabins[0].floor,1);
  assert.equal(save.club.members.find(m=>m.clientUid===guest.uid).walk.z,L.doorZ-1.1);
  await room.stop();
  const loaded=RoomServer.fromSave(save,options);t.after(()=>loaded.stop());
  const bound=await loaded.start();
  await connect(t,bound,host.uid,{hostKey:bound.hostKey,playerToken:welcomeA.playerToken});
  const returned=await connect(t,bound,guest.uid,{playerToken:welcomeB.playerToken});
  const frame=await returned.next('walk_state',m=>m.floor===up.id&&m.players.some(p=>p.clientUid===guest.uid&&p.z===L.doorZ-1.1));
  assert.equal(frame.lifts[0].phase,'away');assert.equal(frame.insideLift,false);
});
