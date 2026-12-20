'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), {once}=require('node:events');
const WebSocket=require('ws');
const {RoomServer}=require('../src/server/roomServer');
const {SocialFloors}=require('../src/server/socialFloors');
const {validVoiceFrame,MAX_VOICE_BACKLOG}=require('../src/server/voicePacket');
const {CLUB_LAYOUT:L}=require('../src/shared/protocol');

const opus=Buffer.from([72,0xf5,0x09,0x25]).toString('base64');
const pcm=Buffer.alloc(640,128).toString('base64');

test('voice validation bounds canonical PCM and single mono 20 ms Opus frames',()=>{
  assert.equal(validVoiceFrame(pcm),true);
  assert.equal(validVoiceFrame(pcm.slice(0,-3)+'R=='),false);
  assert.equal(validVoiceFrame(opus,'opus'),true);
  for(const codec of ['pcm',{},null,'AAC'])assert.equal(validVoiceFrame(pcm,codec),false);
  for(const config of [1,5,9,13,15,19,23,27,31]){
    assert.equal(validVoiceFrame(Buffer.from([config<<3,0]).toString('base64'),'opus'),true);
  }
  for(const bad of [Buffer.from([72]),Buffer.alloc(257,72),Buffer.from([76,1]),Buffer.from([75,1]),Buffer.from([80,1]),Buffer.from([64,1])]){
    assert.equal(validVoiceFrame(bad.toString('base64'),'opus'),false);
  }
  for(const bad of ['SAA!','SAB=','AAAA\n',{},null])assert.equal(validVoiceFrame(bad,'opus'),false);
});

test('voice routing drops only backlogged recipients and rate-limits a burst',t=>{
  const now=Date.now(), sender={}, congested={bufferedAmount:MAX_VOICE_BACKLOG}, ready={bufferedAmount:0};
  t.mock.method(Date,'now',()=>now);
  const a={floor:1,voiceOpus:true,tokens:2,last:now,player:{clientUid:'sender'},micOn:true};
  const delivered=[];
  const floors=Object.assign(Object.create(SocialFloors.prototype),{
    members:new Map([[sender,a],[congested,{floor:1,voiceOpus:true}],[ready,{floor:1,voiceOpus:true}]]),
    floors:new Map(),send:(socket,packet)=>delivered.push([socket,packet]),crossFloor:false
  });
  for(let i=0;i<6;i++)floors.handle(sender,{type:'voice_frame',floorId:1,audio:opus,codec:'opus'});
  assert.equal(delivered.length,2);
  assert.ok(delivered.every(([ws,p])=>ws===ready&&p.codec==='opus'&&p.speaker==='sender'));
  assert.ok(a.tokens<1);
});

async function join(t, info, uid, extra={}) {
  const ws=new WebSocket(info.localUrl), history=[];
  t.after(()=>ws.terminate());
  ws.on('message',raw=>history.push(JSON.parse(raw)));
  await once(ws,'open');
  const send=(type,msg)=>ws.send(JSON.stringify({type,...msg}));
  async function next(type,where=()=>true,from=0) {
    const signal=AbortSignal.timeout(3500);
    for(;;) {
      const found=history.slice(from).find(m=>m.type===type&&where(m));
      if(found)return found;
      try{await once(ws,'message',{signal});}catch(error){throw new Error(`${uid}: timeout for ${type}`,{cause:error});}
    }
  }
  send('join',{roomCode:info.roomCode,clientUid:uid,nickname:uid,walk:true,...extra});
  await next('welcome');
  return {ws,history,send,next,async barrier(){const mark=history.length;send('ping');return next('pong',undefined,mark);}};
}

test('real WebSockets negotiate per scope, relay PCM to old clients, validate voice identity and stop upon scope changes',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,walkEnabled:true,liftTimes:{open:10,close:20,travel:25}});
  const info=await room.start();t.after(()=>room.stop());
  const host=await join(t,info,'voice-host',{hostKey:info.hostKey});
  const peer=await join(t,info,'voice-peer');
  const old=await join(t,info,'voice-legacy');
  const frame={floorId:1,audio:opus,codec:'opus',speaker:'forged'};
  const mic=(m,uid)=>m.members.some(p=>p.uid===uid&&p.micOn);
  assert.equal((await host.next('floor_state')).voiceOpus,false);
  host.send('voice_presence',{floorId:1,opus:true});await host.barrier();
  peer.send('voice_presence',{floorId:1,opus:true});await peer.barrier();
  const mark=host.history.length;
  peer.send('voice_frame',frame); // no permission to send before mic presence
  peer.send('voice_presence',{floorId:1,enabled:true});
  await host.next('floor_state',m=>mic(m,'voice-peer'),mark);
  peer.send('voice_frame',frame); // legacy listener prevents Opus
  peer.send('voice_frame',{floorId:1,audio:pcm});
  assert.deepEqual(await old.next('voice_frame'),{type:'voice_frame',speaker:'voice-peer',floor:1,audio:pcm});
  assert.equal((await host.next('voice_frame',undefined,mark)).codec,undefined);
  assert.equal(host.history.slice(mark).some(m=>m.codec==='opus'),false);

  const social=room.social, uid='voice-legacy';
  const actor=[...social.world(1).actors.values()].find(a=>a.clientUid===uid);
  Object.assign(actor,{x:L.lifts[0]+L.doorHalf*.55,z:L.doorZ-1,y:0,dx:0,dz:0,expires:0});
  old.send('world_interact');await old.next('walk_state',m=>m.lifts?.[0].phase==='open');
  Object.assign(actor,{x:L.lifts[0]+L.keypadOffset-.35,z:L.doorZ+L.keypadDepth-1.6});
  old.send('lift_select',{floorId:1,create:true,lift:0});
  await old.next('lift_ride',m=>m.phase==='arrived');
  await host.next('floor_state',m=>m.voiceOpus===true);
  const remote=old.history.length;
  peer.send('voice_frame',{...frame,floorId:2}); // wrong floor even with valid payload
  peer.send('voice_frame',{...frame,audio:'!' + opus.slice(1)});
  peer.send('voice_frame',{...frame,crossFloor:true}); // server remains local
  assert.deepEqual(await host.next('voice_frame',m=>m.codec==='opus'),{type:'voice_frame',speaker:'voice-peer',floor:1,audio:opus,codec:'opus'});
  await old.barrier();assert.equal(old.history.slice(remote).some(m=>m.type==='voice_frame'),false);

  const scope=host.history.length;
  host.send('set_voice_scope',{floorId:1,crossFloor:true});
  const wide=await host.next('floor_state',m=>m.crossFloor,scope);
  assert.equal(wide.voiceOpus,false);assert.equal(mic(wide,'voice-peer'),false);
  // A packet queued before the scope acknowledgement cannot cross floors.
  peer.send('voice_frame',{floorId:1,audio:pcm,crossFloor:true});
  await peer.barrier();await old.barrier();assert.equal(old.history.slice(remote).some(m=>m.type==='voice_frame'),false);
  peer.send('voice_presence',{floorId:1,enabled:true});
  peer.send('voice_frame',{floorId:1,audio:pcm,crossFloor:true});
  await old.next('voice_frame',m=>m.audio===pcm,remote);
  old.send('voice_presence',{floorId:2,opus:true});
  await host.next('floor_state',m=>m.crossFloor&&m.voiceOpus,scope);
  peer.send('voice_frame',{...frame,crossFloor:true});
  assert.equal((await old.next('voice_frame',m=>m.codec==='opus',remote)).speaker,'voice-peer');

  const downgraded=host.history.length;
  peer.send('voice_presence',{floorId:1,opus:false});
  await host.next('floor_state',m=>m.crossFloor&&!m.voiceOpus,downgraded);
  peer.send('voice_presence',{floorId:1,opus:true});await peer.barrier();
  assert.equal([...social.members.values()].find(e=>e.player.clientUid==='voice-peer').voiceOpus,false);

  const reconnect=host.history.length, {playerToken}=await peer.next('welcome');
  peer.ws.close();await once(peer.ws,'close');
  await host.next('floor_state',m=>m.voiceOpus&&!m.members.some(p=>p.uid==='voice-peer'),reconnect);
  const returning=await join(t,info,'voice-peer',{playerToken});
  const restored=await returning.next('floor_state');
  assert.equal(restored.voiceOpus,false);assert.equal(mic(restored,'voice-peer'),false);
  const newConnection=old.history.length;
  returning.send('voice_presence',{floorId:1,opus:true});
  await returning.next('floor_state',m=>m.voiceOpus);
  returning.send('voice_frame',{...frame,crossFloor:true});
  await returning.barrier();await old.barrier();
  assert.equal(old.history.slice(newConnection).some(m=>m.type==='voice_frame'),false);
  returning.send('voice_presence',{floorId:1,enabled:true});
  returning.send('voice_frame',{...frame,crossFloor:true});
  assert.equal((await old.next('voice_frame',m=>m.codec==='opus',newConnection)).speaker,'voice-peer');
});
