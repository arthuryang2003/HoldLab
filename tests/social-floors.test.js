'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { MahjongTable, tiles } = require('../src/games/mahjong/table');

async function session(t, info, uid, auth = {}) {
  const ws = new WebSocket(info.localUrl);
  const history = [];
  ws.on('message', data => history.push(JSON.parse(data)));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  function send(type, args = {}) { ws.send(JSON.stringify({ type, ...args })); }
  async function next(type, check = () => true, from = 0) {
    const signal = AbortSignal.timeout(3500);
    for (;;) {
      const value = history.slice(from).find(m => m.type === type && check(m));
      if (value) return value;
      try{await once(ws, 'message', { signal });}catch(error){
        if(error.code!=='ABORT_ERR')throw error;
        throw new Error(`${uid}: timeout waiting for ${type} (${check})`);
      }
    }
  }
  async function barrier() {
    const from = history.length;
    send('ping');
    return next('pong', undefined, from);
  }
  if (uid) send('join', { roomCode: info.roomCode, clientUid: uid, nickname: uid, walk: true, ...auth });
  return { ws, history, send, next, barrier };
}

test('real WebSockets: walk into cabin, move together and isolate independently opened mahjong floors', async t => {
  const room=new RoomServer({host:'127.0.0.1',port:0,walkEnabled:true,mahjongDelayMs:12,liftTimes:{close:35,travel:40}});
  const info=await room.start(); t.after(()=>room.stop());
  const a=await session(t,info,'east',{hostKey:info.hostKey}),b=await session(t,info,'south'),c=await session(t,info,'poker');
  await a.next('welcome');const wb=await b.next('welcome');await c.next('welcome');
  const ss=room.social, L=require('../src/shared/protocol').CLUB_LAYOUT;
  function locate(uid,id,x,z){const p=[...ss.world(id).actors.values()].find(p=>p.clientUid===uid);assert.ok(p);Object.assign(p,{x,z,y:0,dx:0,dz:0,expires:0});}
  a.send('floor_change',{floor:2});await a.next('floor_notice',m=>m.message.includes('电梯'));
  a.send('lift_select',{floorId:1,floor:2,lift:0});await a.next('floor_notice',m=>m.message.includes('走进'));
  assert.equal(ss.blocks(1,{x:L.lifts[0],z:L.doorZ},.45),true);
  locate('east',1,L.lifts[0]+L.doorHalf*.55,L.doorZ-1);a.send('world_interact');
  await a.next('walk_state',m=>m.lifts?.[0].phase==='open');
  assert.equal(ss.blocks(1,{x:L.lifts[0],z:L.doorZ},.45),false);
  locate('east',1,L.lifts[0]+L.keypadOffset-.35,L.doorZ+L.keypadDepth-1.6);locate('south',1,L.lifts[0]-.65,L.cabinCenter);a.send('world_interact');
  await a.barrier();assert.equal(a.history.some(m=>m.type==='world_panel'&&m.panel==='lift'),false);a.send('lift_select',{floorId:1,create:true,lift:0});
  await Promise.all([a.next('lift_ride',m=>m.phase==='arrived'),b.next('lift_ride',m=>m.phase==='arrived')]);
  assert.equal(ss.world(1).actors.size,1);
  assert.equal(ss.world(2).actors.size,2);
  assert.equal(ss.floors.get(2).game,'empty');
  b.send('floor_assign',{floorId:2,game:'poker'});await b.barrier();
  assert.equal(ss.floors.get(2).game,'empty');
  a.send('floor_assign',{floorId:2,game:'riichi'});
  await a.next('floor_state',m=>m.floor===2&&m.game==='riichi');
  a.send('floor_assign',{floorId:2,game:'poker'});await a.barrier();
  assert.equal(ss.floors.get(2).game,'riichi');
  assert.equal(c.history.some(m=>m.type==='mahjong_state'),false);
  assert.deepEqual((await b.next('mahjong_state')).hand,[]);
  const seatApproach=ss.world(2).seats[0].z+1.72;
  locate('east',2,0,seatApproach);
  assert.equal(ss.world(2).blocked({x:0,z:seatApproach},0),false);
  a.send('world_interact');
  const waiting=await a.next('mahjong_state',m=>m.selfSeat===0);
  a.send('mahjong_action',{floorId:2,roundId:waiting.roundId,revision:waiting.revision,action:'start'});
  const turn=await a.next('mahjong_state',m=>m.hand.length===14);
  const masked=await b.next('mahjong_state',m=>m.phase==='playing');
  assert.equal(masked.selfSeat,-1);assert.deepEqual(masked.hand,[]);assert.equal(masked.seats[0].hand,undefined);
  for(const v of [turn,masked]){
    assert.equal(Object.hasOwn(v,'advice'),false);
    assert.equal(Object.hasOwn(v,'allowCoach'),false);
  }
  const action=turn.choices.find(x=>x.action==='discard');
  b.send('mahjong_action',{floorId:2,roundId:turn.roundId,revision:turn.revision,...action});
  a.send('mahjong_action',{floorId:3,roundId:turn.roundId,revision:turn.revision,...action});
  await a.barrier();await b.barrier();assert.equal(ss.floors.get(2).table.view('east').seats[0].river.length,0);
  a.send('mahjong_action',{floorId:2,roundId:turn.roundId,revision:turn.revision,...action});
  const discarded=await b.next('mahjong_state',m=>m.seats[0].river.length===1);
  assert.equal(discarded.seats[0].river[0].slice(0,2),turn.hand[action.index]);
  const avatarStart=a.history.length;
  a.send('set_avatar',{floorId:1,avatar:'fox'});await a.barrier();
  assert.notEqual(ss.floors.get(2).table.members.get('east').avatar,'fox');
  a.send('set_avatar',{floorId:2,avatar:'fox'});
  await b.next('mahjong_state',m=>m.seats[0].avatar==='fox');
  assert.equal((await a.next('mahjong_state',m=>m.seats[0].avatar==='fox',avatarStart)).selfSeat,0);
  const hasMic=(m,uid)=>m.members.some(p=>p.uid===uid&&p.micOn);
  let micStart=a.history.length;
  b.send('voice_presence',{floorId:3,enabled:true});await b.barrier();
  assert.ok(![...ss.members.values()].find(e=>e.player.clientUid==='south').micOn);
  b.send('voice_presence',{floorId:2,enabled:true,uid:'east'});
  const localRoster=await a.next('floor_state',m=>hasMic(m,'south'),micStart);
  assert.equal(hasMic(localRoster,'east'),false);
  await c.barrier();assert.equal(hasMic(c.history.filter(m=>m.type==='floor_state').at(-1),'south'),false);
  const cap=Buffer.alloc(640,10).toString('base64');
  const remote=c.history.length;b.send('voice_frame',{audio:cap,crossFloor:true,speaker:'forged'});
  assert.equal((await a.next('voice_frame')).speaker,'south');
  await c.barrier();assert.equal(c.history.slice(remote).some(m=>m.type==='voice_frame'),false);
  b.send('set_voice_scope',{crossFloor:true});await b.barrier();assert.equal(ss.crossFloor,false);
  a.send('set_voice_scope',{crossFloor:true});assert.equal(hasMic(await c.next('floor_state',m=>m.crossFloor),'south'),false);
  micStart=c.history.length;b.send('voice_presence',{floorId:2,enabled:true});
  await c.next('floor_state',m=>m.crossFloor&&hasMic(m,'south'),micStart);
  b.send('voice_frame',{audio:cap,crossFloor:false});await b.barrier();await c.barrier();assert.equal(c.history.slice(remote).some(m=>m.type==='voice_frame'),false);
  b.send('voice_frame',{audio:cap,crossFloor:true});assert.equal((await c.next('voice_frame')).floor,2);
  a.send('set_voice_scope',{crossFloor:false});await c.next('floor_state',m=>!m.crossFloor,remote);
  locate('south',2,L.lifts[0]+L.keypadOffset-.35,L.doorZ+L.keypadDepth-1.6);b.send('lift_select',{floorId:2,lift:0,create:true});
  await b.next('lift_ride',m=>m.to===3&&m.phase==='arrived');
  assert.equal(hasMic(await b.next('floor_state',m=>m.floor===3),'south'),false);
  b.send('floor_assign',{floorId:3,game:'riichi'});await b.next('floor_state',m=>m.floor===3&&m.game==='riichi');
  assert.notEqual(ss.floors.get(2).table,ss.floors.get(3).table);
  assert.equal(ss.floors.get(3).table.phase,'waiting');
  locate('south',3,L.terminalMahjong.x,L.terminalMahjong.z-1.1);
  const panelFrom=b.history.length;
  b.send('world_interact',{floorId:3,liftCall:0});await b.barrier();
  assert.equal(b.history.slice(panelFrom).some(m=>m.type==='world_panel'),false);
  b.send('world_interact');await b.next('world_panel',m=>m.panel==='table',panelFrom);
  b.send('mahjong_config',{floorId:3,config:{ai:2,red:false,open:false}});
  await b.next('mahjong_state',m=>m.floorId===3&&m.config.ai===2);
  assert.equal(ss.floors.get(2).table.config.ai,3);
  b.ws.close();await once(b.ws,'close');
  const wrong=await session(t,info,'south');await wrong.next('error',m=>m.message.includes('连接凭据'));
  const restored=await session(t,info,'south',{playerToken:wb.playerToken});
  await restored.next('floor_state',m=>m.floor===3);
  assert.equal((await restored.next('mahjong_state')).selfSeat,-1);
});
test('host deletes idle floors and compacts display numbers without recycling room identities',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,walkEnabled:true,liftTimes:{open:20,close:110,travel:100}});
  const info=await room.start();t.after(()=>room.stop());
  const ss=room.social,f2=ss.addFloor(),f3=ss.addFloor(null,'riichi'),f4=ss.addFloor(null,'poker');
  const main=await session(t,info,'host-delete',{hostKey:info.hostKey});
  let guest=await session(t,info,'guest-delete');
  const welcome=await guest.next('welcome');
  await main.next('floor_state',m=>m.canManageFloors);assert.equal((await guest.next('floor_state')).canManageFloors,false);
  const L=require('../src/shared/protocol').CLUB_LAYOUT;
  const set=(f,uid,x,z)=>{
    const p=[...ss.world(f).actors.values()].find(a=>a.clientUid===uid);assert.ok(p);
    Object.assign(p,{x,z,y:0,dx:0,dz:0,expires:0});
  };
  const reject=async (s,f,reason,source=1)=>{
    const from=s.history.length;s.send('floor_delete',{floorId:source,targetFloor:f.id,instance:f.instance});
    await s.next('floor_notice',m=>m.message.includes(reason),from);
  };
  await reject(guest,f3,'只有联机房主');
  await reject(main,ss.floors.get(1),'首层不能删除');
  const call=(s,f,uid)=>{set(f,uid,L.liftCalls[0],L.doorZ-1);s.send('world_interact');};
  const board=(s,f,uid,params)=>{
    set(f,uid,L.lifts[0],L.doorZ+L.keypadDepth-1.6);const from=s.history.length;
    s.send('lift_select',{floorId:f,lift:0,...params});return from;
  };
  call(guest,1,'guest-delete');await guest.next('walk_state',m=>m.lifts?.[0].phase==='open');
  const ride=board(guest,1,'guest-delete',{floor:3});
  await guest.next('lift_ride',m=>m.phase==='closing',ride);
  await reject(main,f3,'乘客');
  await guest.next('lift_ride',m=>m.phase==='arrived',ride);
  await reject(main,f3,'玩家在本层');
  const disconnected=main.history.length;
  guest.ws.close();await once(guest.ws,'close');
  await main.next('floor_state',m=>m.floors.find(f=>f.id===3)?.deleteBlocked?.includes('重连'),disconnected);
  await reject(main,f3,'等待断线玩家重连');
  guest=await session(t,info,'guest-delete',{playerToken:welcome.playerToken});await guest.next('floor_state',m=>m.floor===3);
  const back=board(guest,3,'guest-delete',{floor:1});
  await guest.next('lift_ride',m=>m.to===1&&m.phase==='arrived',back);
  const before=guest.history.length;main.send('floor_delete',{floorId:1,targetFloor:3,instance:f3.instance});
  const changed=await guest.next('floor_state',m=>!m.floors.some(f=>f.id===3),before);
  assert.deepEqual(changed.floors.map(f=>[f.id,f.number]),[[1,1],[2,2],[4,3]]);
  assert.equal(changed.floors[2].instance,f4.instance);assert.equal(ss.floors.get(4),f4);
  assert.equal(f3.walk.timer,null);assert.equal(f3.table.game,null);
  set(1,'guest-delete',0,5);
  const stale=board(main,1,'host-delete',{floor:3,instance:f3.instance});
  await main.next('floor_notice',m=>m.message.includes('无法新建或前往'),stale);
  const newer=board(main,1,'host-delete',{create:true});await main.next('lift_ride',m=>m.to===5&&m.phase==='arrived',newer);
  const added=ss.floors.get(5);assert.equal(added.number,4);assert.equal(added.game,'empty');
  await reject(main,f3,'楼层已变化',5);assert.equal(ss.floors.get(2),f2);assert.equal(ss.floors.get(4),f4);
  assert.equal(room.exportSnapshot().nextFloorId,6);
});

test('Mahjong host can pause and stand, retain AI seats, end the match and restart',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,walkEnabled:true,startGame:'riichi'});
  const info=await room.start();t.after(()=>room.stop());
  const host=await session(t,info,'mahjong-host',{hostKey:info.hostKey});
  const visitor=await session(t,info,'mahjong-visitor');
  const world=room.social.world(1), floor=room.social.floors.get(1);
  const goToSeat=()=>{
    const actor=[...world.actors.values()].find(p=>p.clientUid==='mahjong-host');
    assert.ok(actor);Object.assign(actor,{x:0,z:world.seats[0].z+1.72,y:0,dx:0,dz:0,expires:0});
    host.send('world_interact');
  };
  await host.next('mahjong_state');await visitor.next('mahjong_state');goToSeat();
  const ready=await host.next('mahjong_state',s=>s.selfSeat===0);
  host.send('mahjong_action',{floorId:1,roundId:ready.roundId,revision:ready.revision,action:'start'});
  const turn=await host.next('mahjong_state',s=>s.phase==='playing'&&s.hand.length===14);
  visitor.send('mahjong_config',{floorId:1,end:true,roundId:turn.roundId,revision:turn.revision});
  await visitor.next('floor_notice',m=>m.message.includes('只有房主'));
  assert.equal(floor.table.phase,'playing');
  host.send('mahjong_seat',{floorId:1,stand:true,pauseFirst:true});
  const walking=await host.next('mahjong_state',s=>s.paused&&s.selfSeat===-1);
  assert.equal(walking.seats.filter(s=>s.bot&&s.avatar).length,3);
  assert.equal(walking.seats[0].away,true);
  assert.deepEqual([walking.hand,walking.choices],[[],[]]);
  const futureFrom=host.history.length;
  host.send('mahjong_config',{floorId:1,end:true,roundId:walking.roundId,revision:walking.revision+1});
  await host.next('floor_notice',m=>m.message.includes('牌局已变化'),futureFrom);
  assert.equal(floor.table.phase,'playing');
  host.send('mahjong_config',{floorId:1,end:true,roundId:walking.roundId,revision:walking.revision-1});
  const ended=await host.next('mahjong_state',s=>s.phase==='waiting'&&s.revision>walking.revision);
  assert.equal(ended.roundId,walking.roundId);assert.equal(ended.reserved,false);assert.equal(ended.ranking,null);
  assert.equal(floor.table.timer,null);assert.equal(floor.table.clocks.size,0);
  await host.next('walk_state',s=>s.players.some(p=>p.clientUid==='mahjong-host'));goToSeat();
  const reseated=await host.next('mahjong_state',s=>s.phase==='waiting'&&s.selfSeat===0&&s.revision>=ended.revision);
  host.send('mahjong_action',{floorId:1,roundId:reseated.roundId,revision:reseated.revision,action:'start'});
  const restarted=await host.next('mahjong_state',s=>s.phase==='playing'&&s.roundId>walking.roundId);
  const from=host.history.length;
  host.send('mahjong_config',{floorId:1,end:true,roundId:walking.roundId,revision:restarted.revision});
  await host.next('floor_notice',m=>m.message.includes('牌局已变化'),from);
  assert.equal(floor.table.phase,'playing');
});

test('complete East match keeps player identity through hand rotation, shows results and restarts', t => {
  // Seed the native wall shuffle without changing gameplay or injecting scoring.
  let seed=45;
  t.mock.method(Math,'random',()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32));
  const desk=new MahjongTable(()=>{},0);
  desk.enter({clientUid:'solo',nickname:'Player'});
  assert.ok(desk.configure({ai:3,red:true,open:true,clock:'off',targetPoints:25000}));
  assert.ok(desk.act('solo',{...desk.view('solo'),action:'start'}));
  const hands=new Set();let lastAction, checkedRotation=false;
  try {
    const first=desk.view('solo');
    desk.game.pingju('九種九牌');
    assert.equal(desk.view('solo').settling,true);
    clearTimeout(desk.timer);desk.timer=null;desk.game.next();
    assert.equal(desk.view('solo').handNumber,1);assert.equal(desk.view('solo').honba,1);
    assert.ok(!desk.act('solo',{...first,action:'discard',index:13}));
    for(let n=0;n<4000&&desk.phase==='playing';n++){
      const v=desk.view('solo',false);hands.add(v.handNumber);
      assert.equal(v.selfSeat,0);assert.deepEqual(desk.view(null).hand,[]);
      if(v.handNumber>1&&v.hand.length&&v.seats[0].wind!==0){checkedRotation=true;assert.deepEqual(v.hand,tiles(desk.game.model.shoupai[v.seats[0].wind]));}
      if(v.choices.length){
        const move=v.choices.find(c=>c.action==='skip')||v.choices.find(c=>c.action==='discard')||v.choices[0];
        lastAction={...v,...move};assert.ok(desk.act('solo',lastAction));assert.ok(!desk.act('solo',lastAction));
      }
      if(desk.timer){clearTimeout(desk.timer);desk.timer=null;desk.game.next();}
    }
    assert.equal(desk.phase,'finished');assert.equal(desk.game.model.zhuangfeng,1);
    assert.deepEqual([...hands],[1,2,3,4]);assert.ok(checkedRotation);
    const done=desk.view('solo');assert.deepEqual([...done.ranking].sort(),[1,2,3,4]);
    assert.equal(done.seats.reduce((sum,p)=>sum+p.points,0),100000);
    assert.ok(done.result.length&&done.result[0].delta.length===4);
    assert.ok(desk.act('solo',{...done,action:'start'}));assert.equal(desk.view('solo').roundId,2);
  }finally{desk.reset();}
});

test('voice client stops capture on scope expansion and floor transition without touching hardware', async () => {
  const ui = { append(...nodes) { this.nodes = nodes; } };
  let captureCount = 0, stopCount = 0;
  const track = { stop() { stopCount++; }, addEventListener() {} };
  const makeNode = () => ({ connect() {}, disconnect() {}, gain: {} });
  class Context {
    constructor() { this.state = 'running'; this.sampleRate = 48000; }
    async resume() {}
    async close() { this.state = 'closed'; }
    createGain = makeNode;
    createMediaStreamSource = makeNode;
    createScriptProcessor = makeNode;
  }
  const window = {};
  vm.runInNewContext(readFileSync(path.join(__dirname, '../src/client/voice.js'), 'utf8'), {
    window, AudioContext:Context, clearTimeout, setTimeout,
    document:{ createElement(){return { setAttribute() {} };} },
    navigator:{ mediaDevices:{ async getUserMedia() { captureCount++; return {getTracks:()=>[track],getAudioTracks:()=>[track]}; } } }
  });
  const voice = window.HoldLabVoice({ transmit(){}, spatial(){return {gain:1,pan:0};}, changeScope(){} });
  voice.attach(ui); voice.changeFloor(1);
  await ui.nodes[0].onclick();
  assert.equal(captureCount, 0);
  await ui.nodes[1].onclick();
  assert.equal(captureCount, 1);
  assert.equal(ui.nodes[1].textContent, '关闭麦克风');
  voice.setScope(true, true);
  assert.equal(stopCount, 1);
  assert.equal(ui.nodes[1].textContent, '打开麦克风');
  await ui.nodes[1].onclick();
  assert.equal(captureCount, 2);
  voice.changeFloor(2);
  assert.equal(stopCount, 2);
  voice.changeFloor(0);
});

test('voice HUD shows simultaneous named speakers, then clears them on scope or floor change', async () => {
  const ui={append(...nodes){this.nodes=nodes;}},hud={hidden:true};
  const make=()=>({gain:{setTargetAtTime(){}},pan:{setTargetAtTime(){}}, connect(){},disconnect(){},start(){},stop(){}});
  class Context {
    state='running'; currentTime=1; destination={};
    async resume(){} async close(){};
    createGain=make; createStereoPanner=make; createBufferSource=make;
    createBuffer(){return {getChannelData:()=>new Float32Array(320)};}
  }
  const window={};
  vm.runInNewContext(readFileSync(path.join(__dirname,'../src/client/voice.js'),'utf8'),{window,AudioContext:Context,atob,setTimeout,clearTimeout,document:{createElement(){return {setAttribute(){}};}}});
  const voice=window.HoldLabVoice({transmit(){},spatial:()=>({gain:.9,pan:0}),identify:id=>({l:'小林',w:'小王'}[id]),changeScope(){}});
  voice.attach(ui);voice.bindHud(hud);voice.changeFloor(2);
  try {
    await ui.nodes[0].onclick();
    const audio=Buffer.alloc(640,1).toString('base64');
    voice.receive({floor:2,speaker:'l',audio});voice.receive({floor:2,speaker:'w',audio});
    assert.match(hud.textContent,/小林.+小王/);
    voice.setScope(true,false);assert.equal(hud.hidden,true);
    voice.receive({floor:1,speaker:'w',audio});assert.match(hud.textContent,/小王 · 1F/);
    voice.changeFloor(3);assert.equal(hud.hidden,true);
  } finally {voice.changeFloor(0);}
});

test('mahjong-first room and independent poker floor with private projections', async t => {
  const room = new RoomServer({host:'127.0.0.1',port:0,startGame:'riichi',walkEnabled:false,liftTimes:{close:20,travel:30}});
  const info=await room.start(); t.after(()=>room.stop());
  const a=await session(t,info,'owner',{hostKey:info.hostKey,walk:false}), b=await session(t,info,'visitor');
  const wb=await b.next('welcome'); assert.equal((await a.next('welcome')).walk,true);
  await Promise.all([a.next('floor_state',m=>m.floor===1&&!m.seated&&m.game==='riichi'&&m.floors.length===1),b.next('floor_state',m=>m.floor===1&&!m.seated&&m.game==='riichi'&&m.floors.length===1)]);
  const social=room.social, L=require('../src/shared/protocol').CLUB_LAYOUT;
  function actor(uid,id){return [...social.world(id).actors.values()].find(p=>p.clientUid===uid);}
  Object.assign(actor('owner',1),{x:L.liftCalls[1],z:L.doorZ-.9});
  a.send('world_interact',{floorId:1}); await a.next('walk_state',m=>m.lifts[1].phase==='open');
  Object.assign(actor('owner',1),{x:L.lifts[1]+L.keypadOffset-.35,z:L.doorZ+L.keypadDepth-1.6});
  Object.assign(actor('visitor',1),{x:L.lifts[1]+.48,z:L.cabinCenter});
  a.send('lift_select',{lift:1,create:true,game:'constructor',floorId:1});
  await a.barrier(); assert.equal(social.floors.size,1);
  a.send('lift_select',{lift:1,create:true,floorId:1});
  await Promise.all([a.next('floor_state',m=>m.floor===2&&m.game==='empty'),b.next('floor_state',m=>m.floor===2)]);
  await a.next('lift_ride',m=>m.phase==='arrived'); await b.next('lift_ride',m=>m.phase==='arrived');
  a.send('floor_assign',{floorId:2,game:'poker'});await a.next('floor_state',m=>m.floor===2&&m.game==='poker');
  const table=social.floors.get(2).table;
  function approach(uid,seat){const q=social.world(2).seats[seat], k=1+1.72/Math.hypot(q.x,q.z);Object.assign(actor(uid,2),{x:q.x*k,z:q.z*k});}
  approach('owner',0); a.send('world_interact',{floorId:2});await a.next('state',m=>m.floorId===2&&m.view.viewerSeat===0);
  const visitorSeat=table.config.maxSeats-1;
  approach('visitor',visitorSeat);b.send('world_interact',{floorId:2});
  await b.next('state',m=>m.floorId===2&&m.view.viewerSeat===visitorSeat);
  b.send('start_hand',{floorId:2}); a.send('start_hand',{floorId:1});
  await b.barrier(); await a.barrier(); assert.equal(table.engine.handId,0);
  a.send('start_hand',{floorId:2});
  const v=(await a.next('state',m=>m.floorId===2&&m.view.handId===1)).view;
  assert.equal(v.seats[0].holeCards.length,2);assert.equal(v.seats[visitorSeat].holeCards,null);
  assert.equal(v.actingSeat,0);
  a.send('desk_config',{floorId:2,maxSeats:2,allowCoach:true});
  const queued=(await b.next('state',m=>m.floorId===2&&m.view.pendingDeskSettings?.maxSeats===2)).view;
  assert.equal(queued.viewerSeat,visitorSeat);assert.equal(queued.seats.length,visitorSeat+1);
  a.send('action',{floorId:2,handId:1,actionId:'isolated-call-20',actionType:'call'});
  await b.next('state',m=>m.floorId===2&&m.view.actingSeat===visitorSeat);
  const pre=table.engine.seats[visitorSeat].stack;
  assert.equal(table.engine.seats[visitorSeat].streetBet,20);
  const raise={floorId:2,handId:1,actionId:'isolated-raise-80',actionType:'raise',targetStreetBet:80};
  b.send('action',raise);
  const after=(await a.next('state',m=>m.floorId===2&&m.view.currentBet===80)).view;
  assert.equal(after.seats[visitorSeat].stack,pre-60);
  assert.equal(after.seats[visitorSeat].holeCards,null);
  assert.equal(room.engine.handId,0);assert.equal(social.floors.get(1).table.phase,'waiting');
  assert.equal(a.history.filter(m=>m.type==='state').every(m=>m.floorId===2),true);
  b.ws.close();await once(b.ws,'close');
  const restored=await session(t,info,'visitor',{playerToken:wb.playerToken});
  await restored.next('floor_state',m=>m.floor===2&&m.seated);
  const original=(await restored.next('state',m=>m.floorId===2&&m.view.viewerSeat===visitorSeat)).view;
  assert.equal(original.currentBet,80);assert.equal(original.seats[visitorSeat].stack,pre-60);
  assert.equal(original.seats[visitorSeat].holeCards.length,2);assert.equal(original.seats[0].holeCards,null);
  restored.send('action',raise);await restored.barrier();
  assert.equal(table.engine.seats[visitorSeat].stack,pre-60);
  a.send('action',{floorId:2,handId:1,actionId:'isolated-fold',actionType:'fold'});
  const resized=(await restored.next('state',m=>m.floorId===2&&m.view.seats.length===2)).view;
  assert.equal(resized.viewerSeat,1);assert.equal(resized.pendingDeskSettings,null);
  assert.equal(table.engine.seats[1].clientUid,'visitor');
  const floorState=await a.next('floor_state',m=>m.floors.find(f=>f.id===2)?.capacity===2&&m.members.some(p=>p.uid==='visitor'&&p.seat===1));
  assert.equal(floorState.floors.find(f=>f.id===2).occupied,2);
});


test('embedded elevator keeps four riders at distinct positions and preserves held prop identity on a round trip', async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,walkEnabled:true,liftTimes:{open:12,close:25,travel:35}});
  const info=await room.start();t.after(()=>room.stop());
  const sessions=[];
  for(let i=0;i<4;i++)sessions.push(await session(t,info,`rider${i}`,i===0?{hostKey:info.hostKey}:{}));
  await Promise.all(sessions.map(s=>s.next('floor_state',m=>m.floor===1)));
  const ss=room.social,L=require('../src/shared/protocol').CLUB_LAYOUT, x=L.lifts[1];
  const source=ss.world(1);let other;
  const riders=Array.from({length:4},(_,i)=>[...source.actors.values()].find(a=>a.clientUid===`rider${i}`));
  Object.assign(riders[0],{x:L.liftCalls[1],z:L.doorZ-1,yaw:Math.PI/3});
  source.move(riders[0],0,1);assert.ok(riders[0].z<L.doorZ);
  assert.equal(ss.blocks(1,{x:0,z:L.doorZ+1},.45),true);
  sessions[0].send('world_interact',{floorId:1});await sessions[0].next('walk_state',m=>m.lifts[1].phase==='open');
  for(let i=0;i<15;i++)source.move(riders[0],.21,0);
  for(let i=0;i<10;i++)source.move(riders[0],0,.22);
  assert.ok(riders[0].z>L.doorZ+.62);
  assert.equal(sessions[0].history.some(m=>m.type==='world_panel'&&m.panel==='lift'),false);
  const points=[[L.keypadOffset-.2,L.keypadDepth-1.6],[-2.35,1.7],[-2.1,3.3],[.4,3.0]];
  for(let i=0;i<4;i++)Object.assign(riders[i],{x:x+points[i][0],z:L.doorZ+points[i][1],y:0});
  const prop=source.bats[0];prop.owner=riders[0];riders[0].bat=prop;
  const travel=async (from,to)=>{
    const marks=sessions.map(s=>s.history.length);
    assert.equal(ss.projection(from,sessions[0].ws,riders[0]).atKeypad,true);
    assert.equal(ss.projection(from,sessions[1].ws,riders[1]).atKeypad,false);
    sessions[0].send('world_interact',{floorId:from});
    sessions[0].send('lift_select',{floorId:to,lift:1,floor:to});
    sessions[1].send('lift_select',{floorId:from,lift:1,floor:to});
    await Promise.all([sessions[0].barrier(),sessions[1].barrier()]);
    assert.equal(ss.floors.get(from).lifts[1].phase,'open');
    assert.equal(sessions[0].history.slice(marks[0]).some(m=>m.type==='world_panel'||m.type==='lift_ride'),false);
    sessions[0].send('lift_select',{floorId:from,lift:1,...(to===2?{create:true}:{floor:to})});
    await Promise.all(sessions.map((s,i)=>s.next('lift_ride',m=>m.to===to&&m.phase==='arrived',marks[i])));
    for(let i=0;i<4;i++){
      const a=[...ss.world(to).actors.values()].find(a=>a.clientUid===`rider${i}`);
      assert.equal(a,riders[i]);assert.equal(a.x,x+points[i][0]);assert.equal(a.z,L.doorZ+points[i][1]);
    }
  };
  await travel(1,2);other=ss.world(2);assert.equal(source.bats.includes(prop),false);assert.equal(other.bats.includes(prop),true);
  assert.equal(riders[0].bat,prop);assert.equal(riders[0].yaw,Math.PI/3);
  await travel(2,1);assert.equal(source.bats.filter(p=>p===prop).length,1);assert.equal(other.bats.includes(prop),false);
  assert.equal(riders[0].bat,prop);
});


test('riichi clock spends reserve only beyond base, freezes and expires to a legal discard', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let time=0;const table=new MahjongTable(()=>{},80,()=>time);
  assert.equal(table.configure({ai:3,red:true,open:true,clock:'constructor'}),false);
  assert.ok(table.configure({ai:3,red:true,open:true,clock:'standard'}));
  table.enter({clientUid:'timed',nickname:'计时'},0);assert.ok(table.start());
  const elapsed=ms=>{time+=ms;t.mock.timers.tick(ms);};
  const first=table.view('timed');assert.deepEqual(first.clock,{baseMs:5000,reserveMs:20000});
  assert.equal(table.view(null).clock,null);
  elapsed(7200);assert.deepEqual(table.view('timed').clock,{baseMs:0,reserveMs:17800});
  assert.ok(table.pause(true));elapsed(30000);
  assert.deepEqual(table.view('timed').clock,{baseMs:0,reserveMs:17800});
  assert.deepEqual(table.view('timed').choices,[]);
  assert.equal(table.act('timed',{...first,...first.choices.find(c=>c.action==='discard')}),false);
  assert.ok(table.pause(false));elapsed(17799);assert.ok(table.pending.has(0));
  elapsed(1);assert.equal(table.pending.has(0),false);assert.equal(table.reserve[0],0);
  assert.ok(table.game._reply[0].dapai.endsWith('_'));
  table.reset();assert.equal(table.clocks.size,0);assert.equal(table.reserve[0],20000);
  assert.ok(table.configure({ai:3,red:false,open:false,clock:'off'}));
  table.enter({clientUid:'timed',nickname:'计时'},0);assert.ok(table.start());
  assert.equal(table.view('timed').clock,null);table.reset();
});

test('riichi simultaneous response windows use separate reserve and allow timeout to pass',()=>{
  let now=0;const table=new MahjongTable(()=>{},80,()=>now);
  const responses=[{action:'pon',meld:'m333-',reply:{fulou:'m333-'}},{action:'skip',reply:{}}];
  table.game={_reply:[{},{},{},{}]};
  table.phase='playing';table.pending.set(1,responses);table.pending.set(2,responses);
  table.clocks.set(1,{base:5000,elapsed:0,since:0});table.clocks.set(2,{base:5000,elapsed:0,since:1000});
  now=8000;table.answer(1,responses[0]);assert.equal(table.reserve[1],17000);assert.equal(table.reserve[2],20000);
  assert.deepEqual(table.game._reply[1],{fulou:'m333-'});assert.ok(table.pending.has(2));
  now=26000;table.expire(2);assert.deepEqual(table.game._reply[2],{});assert.equal(table.reserve[2],0);
  table.reset();
});


test('empty 3D practice enters with no table, assigns poker at the terminal and fills three AI',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:'empty',walkEnabled:true,clubPractice:true,disableLanDiscovery:true});
  const info=await room.start();t.after(()=>room.stop());
  const host=await session(t,info,'club-practice',{hostKey:info.hostKey});
  const intro=await host.next('floor_state',m=>m.game==='empty');
  assert.equal(intro.clubPractice,true);assert.equal(intro.basePoker,false);
  assert.deepEqual(intro.floors.map(f=>[f.number,f.capacity]),[[1,0]]);
  await host.next('walk_state',m=>m.players.some(p=>p.clientUid==='club-practice'));
  const f=room.social.floors.get(1), p=[...f.walk.actors.values()][0], L=require('../src/shared/protocol').CLUB_LAYOUT;
  assert.equal(f.table,null);assert.equal(host.history.some(m=>m.type==='state'),false);
  Object.assign(p,{x:L.terminalPoker.x,z:L.terminalPoker.z-1.1});
  host.send('world_interact',{floorId:1});await host.next('world_panel',m=>m.panel==='table');
  host.send('floor_assign',{floorId:1,game:'poker'});
  assert.equal((await host.next('floor_state',m=>m.game==='poker')).basePoker,false);
  for(const [lift,x] of L.liftCalls.entries()){
    Object.assign(p,{x,z:L.doorZ-1.05,dx:0,dz:0,expires:0});
    const mark=host.history.length;
    f.walk.send();room.walk.send();
    await host.next('walk_state',m=>m.nearLift===lift&&m.atLiftCall,mark);
    await host.barrier();
    assert.ok(host.history.slice(mark).filter(m=>m.type==='walk_state').every(m=>m.nearLift===lift));
    host.send('world_interact',{floorId:1,liftCall:lift});
    await host.next('walk_state',m=>m.lifts[lift].phase==='open',mark);
  }
  const seat=f.walk.seats[0],d=1+1.72/Math.hypot(seat.x,seat.z);
  Object.assign(p,{x:seat.x*d,z:seat.z*d});host.send('world_interact',{floorId:1});
  const v=await host.next('state',m=>m.floorId===1&&m.view.viewerSeat===0&&m.view.seats.filter(s=>s?.isAI).length===3);
  assert.equal(v.view.seats.filter(Boolean).length,4);assert.equal(room.engine.handId,0);
  assert.equal(host.history.filter(m=>m.type==='state').every(m=>m.floorId===1),true);

  const guest=await session(t,info,'club-practice-peer');
  await guest.next('walk_state',m=>m.players.some(q=>q.clientUid==='club-practice-peer'));
  const seatIndex=f.table.engine.seats.indexOf(null),q=f.walk.seats[seatIndex],scale=1+1.72/Math.hypot(q.x,q.z);
  const guestActor=[...f.walk.actors.values()].find(q=>q.clientUid==='club-practice-peer');
  Object.assign(guestActor,{x:q.x*scale,z:q.z*scale});guest.send('world_interact',{floorId:1});
  await guest.next('state',m=>m.floorId===1&&m.view.viewerSeat===seatIndex);
  host.send('start_hand',{floorId:1});
  const hand=(await guest.next('state',m=>m.floorId===1&&m.view.handId===1&&m.view.seats[seatIndex].holeCards?.length===2)).view;
  assert.equal(hand.seats[0].holeCards,null);
  guest.send('end_game',{floorId:1});host.send('end_game',{floorId:2});
  await Promise.all([guest.barrier(),host.barrier()]);
  assert.equal(f.table.phase,'playing');
  host.send('desk_config',{floorId:1,maxSeats:Math.max(2,f.table.config.maxSeats-1),allowCoach:true});
  await host.next('state',m=>m.floorId===1&&m.view.pendingDeskSettings);
  const past=guest.history.length;
  host.send('end_game',{floorId:1});
  const reset=(await guest.next('state',m=>m.floorId===1&&m.view.phase==='waiting',past)).view;
  assert.equal(reset.viewerSeat,seatIndex);assert.equal(reset.pendingDeskSettings,null);
  assert.equal(reset.config.maxSeats,hand.config.maxSeats);
  assert.deepEqual(reset.seats.map(s=>s?.playerId??null),hand.seats.map(s=>s?.playerId??null));
  assert.ok(reset.seats.filter(Boolean).every(s=>s.stack===reset.config.startingStack&&!s.holeCards));
  host.send('start_hand',{floorId:1});
  await guest.next('state',m=>m.floorId===1&&m.view.handId===2&&m.view.viewerSeat===seatIndex);

  const migrated=new RoomServer({snapshot:room.exportSnapshot()});t.after(()=>migrated.stop());
  assert.equal(migrated.social.clubPractice,true);assert.equal(migrated.startGame,'empty');
  assert.equal(migrated.social.floors.get(1).instance,f.instance);
});

for(const game of ['riichi','shanghai'])test(`flat ${game} auto-seats, masks spectators and restores original seat on reconnect`,async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:game,flatTable:true,walkEnabled:true,disableLanDiscovery:true});
  const info=await room.start();t.after(()=>room.stop());
  const host=await session(t,info,'flat-host',{hostKey:info.hostKey,walk:false});
  assert.equal((await host.next('floor_state')).flatTable,true);
  const waiting=await host.next('mahjong_state',m=>m.selfSeat===0);
  assert.equal(waiting.canManage,true);
  assert.ok(host.history.findIndex(m=>m.type==='floor_state')<host.history.findIndex(m=>m.type==='mahjong_state'));
  const table=room.social.floors.get(1).table;
  for(let i=1;i<=3;i++){
    const seat=await session(t,info,`flat-guest${i}`,{walk:false});
    await seat.next('mahjong_state',m=>m.selfSeat===i);
  }
  const spectator=await session(t,info,'flat-watch',{walk:false});
  const observer=await spectator.next('mahjong_state',m=>m.selfSeat===-1);
  assert.equal((await spectator.next('floor_state')).seated,false);
  assert.equal(observer.canManage,false);
  spectator.send('mahjong_config',{floorId:1,config:{...waiting.config,ai:1}});await spectator.barrier();
  assert.equal(table.config.ai,waiting.config.ai);
  host.send('mahjong_config',{floorId:1,config:{...waiting.config,ai:0,clock:'off'}});
  const configured=await host.next('mahjong_state',m=>m.config.ai===0);
  host.send('mahjong_action',{floorId:1,roundId:configured.roundId,revision:configured.revision,action:'start'});
  const playing=await host.next('mahjong_state',m=>m.phase==='playing'&&m.hand.length===14);
  const masked=await spectator.next('mahjong_state',m=>m.phase==='playing');
  assert.deepEqual([masked.hand,masked.choices],[[],[]]);assert.equal(masked.selfSeat,-1);
  assert.equal(masked.seats[0].count,14);
  const welcome=await host.next('welcome');
  host.ws.close();await once(host.ws,'close');
  await spectator.next('mahjong_state',m=>m.phase==='playing'&&m.seats[0].away);
  assert.equal(table.seats[0],'flat-host');
  const forged=await session(t,info,'flat-host');await forged.next('error',m=>m.message.includes('凭据'));
  const restored=await session(t,info,'flat-host',{playerToken:welcome.playerToken,walk:false});
  const after=await restored.next('mahjong_state',m=>m.selfSeat===0&&m.phase==='playing');
  assert.deepEqual(after.hand,playing.hand);assert.equal(after.roundId,playing.roundId);
  assert.equal(room.social.world(1).actors.size,0);
  await Promise.all([restored.barrier(),spectator.barrier()]);
  assert.equal([host,spectator,restored].some(s=>s.history.some(m=>m.type==='walk_state')),false);
  const migrated=new RoomServer({snapshot:room.exportSnapshot()});t.after(()=>migrated.stop());
  assert.equal(migrated.social.flatTable,true);assert.equal(migrated.social.floors.get(1).table.config.ai,0);
  const mark=spectator.history.length;restored.send('leave_room');await once(restored.ws,'close');
  await spectator.next('mahjong_state',m=>m.seats[0].uid===null&&m.selfSeat===-1,mark);
});

for(const scenario of ['solo','duel','local-duel','legacy-solo','legacy-local-duel'])test(`pool ${scenario}: two real clients see the rack and holders; normal walking and return use the same actor`,async t=>{
  const legacy=scenario.startsWith('legacy-'),localDuel=scenario.endsWith('local-duel');
  const mode=localDuel?'duel':legacy?'solo':scenario,oneCue=mode==='solo'||localDuel;
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:legacy?'pool':'empty',
    ...(legacy&&localDuel?{practiceGame:'pool'}:{}),walkEnabled:true,clubPractice:localDuel&&!legacy,disableLanDiscovery:true});
  const info=await room.start();t.after(()=>room.stop());
  const a=await session(t,info,'cue-a',{hostKey:info.hostKey}),b=await session(t,info,'cue-b');
  await Promise.all([a.next('walk_state'),b.next('walk_state')]);
  if(!legacy){
    b.send('floor_assign',{floorId:1,game:'pool'});await b.barrier();assert.equal(room.social.floors.get(1).game,'empty');
    a.send('floor_assign',{floorId:1,game:'pool'});
  }
  const initial=await a.next('floor_state',m=>m.game==='pool');
  assert.equal(initial.holdingCue,false);assert.equal(initial.seated,false);
  a.send('mahjong_config',{floorId:1,config:{mode}});
  await a.next('pool_state',m=>m.config.mode===mode);
  const floor=room.social.floors.get(1), {poolCueRack,terminalMahjong}=require('../src/shared/protocol').CLUB_LAYOUT;
  assert.deepEqual(floor.walk.bats,[]);
  assert.equal(floor.walk.blocked({x:9,z:4},0),false);
  const actor=id=>[...floor.walk.actors.values()].find(p=>p.clientUid===id);
  const pa=actor('cue-a'),pb=actor('cue-b');assert.ok(pa&&pb);
  const cue=(s,poolCue,floorId=1)=>s.send('world_interact',{floorId,poolCue});
  cue(a,true);await a.barrier();assert.equal(floor.table.occupied,0);
  Object.assign(pa,{x:poolCueRack.x-.81,z:poolCueRack.z+1.1,y:0,yaw:Math.PI});
  const aStart=a.history.length,bStart=b.history.length;
  cue(a,true,22);a.send('world_interact',{floorId:1});await a.barrier();assert.equal(floor.table.occupied,0);
  pa.bat={borrowed:true};
  cue(a,true);await a.barrier();assert.equal(floor.table.occupied,0);
  pa.bat=false;
  cue(a,true);
  const first=await a.next('pool_state',m=>m.selfSeat===0&&m.phase==='waiting',aStart);
  await a.next('floor_state',m=>m.seated&&m.holdingCue&&m.cueFloor===1,aStart);
  assert.equal(first.localDuel,localDuel);assert.equal(first.seats[0].name,'cue-a');
  assert.equal(actor('cue-a'),pa);
  assert.deepEqual(first.walkOrigin,{x:pa.x,z:pa.z,yaw:Math.PI});
  const watch=await b.next('pool_state',m=>m.seats[0].uid==='cue-a',bStart);
  assert.equal(watch.selfSeat,-1);assert.equal(watch.canShoot,false);assert.equal(watch.walkOrigin,undefined);
  const after=await b.next('walk_state',m=>m.players.some(p=>p.clientUid==='cue-a'&&p.poolCue),bStart);
  assert.deepEqual(after.poolCues,[1]);assert.equal(after.nearSeat,null);assert.equal(after.nearPoolReturn,false);
  await a.next('walk_state',m=>m.nearPoolReturn&&!m.nearPoolCue,aStart);
  const movedAt=a.history.length;
  a.send('walk_input',{floorId:1,poolWalk:{x:-20000,z:pa.z,yaw:0.2},dx:-1,dz:0});
  a.send('walk_input',{floorId:2,dx:-1,dz:0,yaw:.2});await a.barrier();
  assert.equal(pa.x,first.walkOrigin.x);assert.equal(pa.expires,0);
  a.send('walk_input',{floorId:1,dx:-1e9,dz:0,yaw:.2,attack:true,pickup:true,sprint:true,jump:true});
  const moved=await a.next('walk_state',m=>m.players.some(p=>p.clientUid==='cue-a'&&p.x<first.walkOrigin.x),movedAt);
  const body=moved.players.find(p=>p.clientUid==='cue-a');
  assert.ok(first.walkOrigin.x-body.x<.37);assert.ok(Math.abs(body.yaw-.2)<1e-9);
  assert.ok(body.stamina<100&&body.airborne&&body.running&&!body.bat&&body.poolCue);
  await b.next('walk_state',m=>m.swings?.some(s=>s.clientUid==='cue-a'&&s.cue&&s.bat),bStart);
  a.send('walk_input',{floorId:1,dx:0,dz:0,yaw:.2});await a.barrier();
  await b.next('walk_state',m=>m.players.some(p=>p.clientUid==='cue-a'&&p.x===body.x),bStart);
  Object.assign(pb,{x:poolCueRack.x+.81,z:poolCueRack.z+1.1,y:0});
  cue(b,true);await b.barrier();
  assert.equal(floor.table.occupied,oneCue?1:2);assert.equal(floor.table.phase,'waiting');
  const ready=await a.next('pool_state',m=>m.canStart&&m.phase==='waiting',aStart);
  const start={floorId:1,roundId:ready.roundId,revision:ready.revision,action:'start'};
  a.send('pool_action',start);await a.barrier();assert.equal(floor.table.phase,'waiting');
  Object.assign(pa,{...terminalMahjong,z:terminalMahjong.z-1.1,y:0,airborne:false,vy:0});
  a.send('pool_action',start);
  const playing=await a.next('pool_state',m=>m.phase==='playing',aStart);
  assert.equal(playing.canShoot,true);
  const peer=await b.next('pool_state',m=>m.phase==='playing',bStart);
  assert.deepEqual(peer.balls,playing.balls);assert.equal(peer.canShoot,false);
  assert.equal(!!peer.walkOrigin,!oneCue);
  const shot={floorId:1,roundId:playing.roundId,revision:playing.revision,action:'shoot',dx:1,dz:0,power:.5};
  b.send('pool_action',shot);await b.barrier();assert.equal(floor.table.shots,0);
  a.send('pool_action',shot);a.send('pool_action',shot);
  const [shotA,shotB]=await Promise.all([a.next('pool_state',m=>m.moving),b.next('pool_state',m=>m.moving)]);
  assert.equal(shotA.shots,1);assert.deepEqual(shotA.balls,shotB.balls);
  // Near the other slot is not enough; check the exact recorded left slot.
  Object.assign(pa,{x:poolCueRack.x+1.9,z:poolCueRack.z,y:0,dx:0,dz:0,expires:0});floor.walk.send();
  const badAt=a.history.length;cue(a,false);
  await a.next('floor_notice',m=>m.message.includes('球杆架'),badAt);
  assert.equal(floor.table.occupied,oneCue?1:2);assert.equal(floor.table.shots,1);
  const airborneAt=a.history.length;
  Object.assign(pa,{x:poolCueRack.x-.81,z:poolCueRack.z+1.1,y:1.4,airborne:true,vy:0});floor.walk.send();
  await a.next('walk_state',m=>!m.nearPoolReturn&&m.players.some(p=>p.clientUid==='cue-a'&&p.airborne),airborneAt);
  cue(a,false);await a.next('floor_notice',m=>m.message.includes('球杆架'),airborneAt);
  assert.equal(floor.table.occupied,oneCue?1:2);
  Object.assign(pa,{y:0,airborne:false,vy:0});floor.walk.send();
  const droppedAt=b.history.length,ownDrop=a.history.length;
  cue(a,false);
  const dropped=await b.next('walk_state',m=>m.poolCues?.includes(0)&&m.players.some(p=>p.clientUid==='cue-a'&&!p.poolCue),droppedAt);
  await a.next('floor_state',m=>!m.holdingCue&&!m.seated,ownDrop);
  assert.deepEqual([dropped.players.find(p=>p.clientUid==='cue-a').x,dropped.players.find(p=>p.clientUid==='cue-a').z],[pa.x,pa.z]);
  assert.ok(dropped.players.some(p=>p.clientUid==='cue-b'));assert.equal(actor('cue-a'),pa);
  assert.equal(floor.table.phase,'waiting');assert.equal(floor.table.occupied,oneCue?0:1);
});


for(const game of ['riichi','shanghai'])test(`seated 3D ${game} observes only its public room, not other floors or a local walker`,async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:game,walkEnabled:true,disableLanDiscovery:true,liftTimes:{open:10,travel:10,close:10}});
  const info=await room.start();t.after(()=>room.stop());
  const host=await session(t,info,'room-seated',{hostKey:info.hostKey});
  const walker=await session(t,info,'room-walker'),other=await session(t,info,'other-floor');
  await Promise.all([host.next('walk_state'),walker.next('walk_state'),other.next('walk_state')]);
  const social=room.social,floor=social.floors.get(1),otherFloor=social.addFloor(),L=require('../src/shared/protocol').CLUB_LAYOUT;
  const actor=id=>[...floor.walk.actors.values()].find(p=>p.clientUid===id);
  Object.assign(actor('other-floor'),{x:L.liftCalls[0],z:L.doorZ-1});
  other.send('world_interact',{floorId:1,liftCall:0});await other.next('walk_state',m=>m.lifts[0].phase==='open');
  Object.assign(actor('other-floor'),{x:L.lifts[0]+L.keypadOffset-.35,z:L.doorZ+L.keypadDepth-1.6});
  other.send('lift_select',{floorId:1,lift:0,floor:otherFloor.id});
  await other.next('lift_ride',m=>m.phase==='arrived'&&m.to===otherFloor.id);
  const otherFrom=other.history.length;

  const sit=()=>{
    const p=actor('room-seated');assert.ok(p);
    Object.assign(p,{x:0,z:floor.walk.seats[0].z+1.72,y:0,dx:0,dz:0,expires:0});
    const from=host.history.length;
    host.send('world_interact',{floorId:1});return from;
  };
  const entered=sit();
  const seated=await host.next('floor_state',m=>m.seated,entered);
  const waiting=await host.next('mahjong_state',m=>m.selfSeat===0,entered);
  const isEnvironment=m=>Object.keys(m).sort().join()==='floor,lifts,maxStamina,players,seatHits,type';
  const environment=await host.next('walk_state',isEnvironment,entered);
  assert.ok(host.history.indexOf(environment)>host.history.indexOf(seated));
  assert.deepEqual(environment.players.map(p=>p.clientUid),['room-walker']);
  assert.equal(environment.floor,1);assert.equal(environment.lifts.length,2);
  assert.equal(actor('room-seated'),undefined);
  assert.equal(other.history.slice(otherFrom).some(m=>m.type==='walk_state'&&m.floor===1),false);

  const watcher=actor('room-walker');Object.assign(watcher,{x:1.15,z:8.4,expires:0});
  const movedFrom=host.history.length;
  walker.send('walk_input',{floorId:1,dx:1,dz:0,yaw:Math.PI/2});
  const moved=await host.next('walk_state',m=>isEnvironment(m)&&m.players.some(p=>p.clientUid==='room-walker'&&p.x>1.16),movedFrom);
  assert.ok(moved.players.every(p=>['left','right'].includes(p.hand)&&!Object.hasOwn(p,'choices')&&!Object.hasOwn(p,'holeCards')));
  host.send('walk_input',{floorId:1,dx:1,dz:1,yaw:0});
  host.send('world_interact',{floorId:1,liftCall:1});
  await host.barrier();assert.equal(actor('room-seated'),undefined);assert.equal(floor.lifts[1].phase,'idle');
  Object.assign(watcher,{x:L.liftCalls[1],z:L.doorZ-1,dx:0,dz:0,expires:0});
  const calledFrom=host.history.length;
  walker.send('world_interact',{floorId:1,liftCall:1});
  await host.next('walk_state',m=>isEnvironment(m)&&m.lifts[1].phase==='open',calledFrom);
  const nextChair=floor.walk.seats[1],outside={x:nextChair.x+1.72,z:nextChair.z};
  Object.assign(watcher,outside);
  const chairFrom=walker.history.length;floor.walk.send();
  await walker.next('walk_state',m=>m.nearSeat===1,chairFrom);
  const startedFrom=walker.history.length;
  host.send('mahjong_action',{floorId:1,roundId:waiting.roundId,revision:waiting.revision,action:'start'});
  const playing=await host.next('mahjong_state',m=>m.phase==='playing'&&m.hand.length===14);
  const masked=await walker.next('mahjong_state',m=>m.phase==='playing');assert.deepEqual([masked.hand,masked.choices],[[],[]]);
  assert.equal(masked.seats[1].bot,true);
  await walker.next('walk_state',m=>m.nearSeat===null,startedFrom);
  walker.send('world_interact',{floorId:1});await walker.barrier();
  assert.equal(floor.table.seats[1],null);assert.equal(actor('room-walker'),watcher);
  const stoodFrom=host.history.length;
  host.send('mahjong_seat',{floorId:1,stand:true,pauseFirst:true});
  assert.deepEqual((await host.next('mahjong_state',m=>m.paused&&m.selfSeat===-1,stoodFrom)).hand,[]);
  await host.next('walk_state',m=>!isEnvironment(m)&&m.players.some(p=>p.clientUid==='room-seated'),stoodFrom);
  const awayActor=actor('room-seated');Object.assign(awayActor,outside);
  const wrongChair=host.history.length;floor.walk.send();
  await host.next('walk_state',m=>m.nearSeat===null,wrongChair);
  host.send('world_interact',{floorId:1});await host.barrier();
  assert.equal(actor('room-seated'),awayActor);assert.equal(floor.table.seats[0],'room-seated');
  const returned=sit();
  const reserved=await host.next('mahjong_state',m=>m.paused&&m.selfSeat===0,returned);
  assert.deepEqual(reserved.hand,playing.hand);
  await host.next('walk_state',m=>isEnvironment(m)&&m.players.every(p=>p.clientUid!=='room-seated'),returned);
  await other.barrier();assert.equal(other.history.slice(otherFrom).some(m=>m.type==='walk_state'&&m.floor===1),false);

  // Use the still-populated hand as a retained final board. A null bot UID does
  // not become a vacancy from which the spectator can obtain its old hand.
  const doneFrom=walker.history.length;
  floor.table.phase='finished';floor.table.paused=false;floor.table.changed();
  const done=await walker.next('mahjong_state',m=>m.phase==='finished',doneFrom);
  assert.equal(done.seats[1].bot,true);assert.deepEqual(done.hand,[]);
  await walker.next('walk_state',m=>m.nearSeat===null,doneFrom);
  walker.send('world_interact',{floorId:1});await walker.barrier();
  assert.equal(floor.table.seats[1],null);assert.equal(actor('room-walker'),watcher);
  assert.equal(walker.history.slice(doneFrom).some(m=>m.type==='mahjong_state'&&m.hand.length),false);
  const finalView=await host.next('mahjong_state',m=>m.phase==='finished'&&m.selfSeat===0);
  host.send('mahjong_action',{floorId:1,roundId:finalView.roundId,revision:finalView.revision,action:'start'});
  const reopened=await host.next('mahjong_state',m=>m.phase==='playing'&&m.roundId>finalView.roundId&&m.hand.length===14);
  assert.equal(reopened.selfSeat,0);
});

test('holding a cue opens only the nearby authorized terminal; mode changes are individually confirmed and versioned',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:'empty',walkEnabled:true,disableLanDiscovery:true});
  const info=await room.start();t.after(()=>room.stop());
  const host=await session(t,info,'holder',{hostKey:info.hostKey}),peer=await session(t,info,'next-holder');
  await Promise.all([host.next('walk_state'),peer.next('walk_state')]);
  const f=room.social.floors.get(1),L=require('../src/shared/protocol').CLUB_LAYOUT;
  host.send('floor_assign',{floorId:1,game:'pool'});
  await host.next('floor_state',m=>m.game==='pool');
  host.send('mahjong_config',{floorId:1,config:{mode:'duel'}});
  const initialDuel=await host.next('pool_state',m=>m.config.mode==='duel');
  const option=(view,mode,props={})=>({floorId:1,heldPool:true,config:{mode},roundId:view.roundId,revision:view.revision,confirmRestart:false,...props});
  const start=view=>({floorId:1,action:'start',roundId:view.roundId,revision:view.revision});
  const end=view=>({floorId:1,end:true,roundId:view.roundId,revision:view.revision});
  const expectNotice=async (who,type,args,pattern)=>{
    const from=who.history.length;who.send(type,args);
    await who.next('floor_notice',m=>pattern.test(m.message),from);
    assert.equal(who.history.slice(from).some(m=>m.type==='world_panel'),false);
  };
  await expectNotice(host,'mahjong_config',option(initialDuel,'solo'),/持杆/);
  assert.equal(f.table.config.mode,'duel');
  const at=(uid,x,z)=>{
    const p=[...f.walk.actors.values()].find(q=>q.clientUid===uid);assert.ok(p);
    Object.assign(p,{x,z,y:0,dx:0,dz:0,expires:0,yaw:Math.PI});return p;
  };
  const holder=at('holder',L.poolCueRack.x-.81,L.poolCueRack.z+1.1);
  let mark=host.history.length;
  host.send('world_interact',{floorId:1});host.send('mahjong_seat',{floorId:1});await host.barrier();
  assert.equal(f.table.occupied,0);assert.equal(host.history.slice(mark).some(m=>m.type==='world_panel'),false);
  host.send('world_interact',{floorId:1,poolCue:true});
  const ready=await host.next('pool_state',m=>m.phase==='waiting'&&m.selfSeat===0&&!!m.walkOrigin);
  await expectNotice(host,'world_interact',{floorId:1},/走近/);
  await expectNotice(host,'pool_action',start(ready),/终端/);
  assert.equal(f.table.occupied,1);assert.equal(f.table.phase,'waiting');

  at('holder',L.terminalMahjong.x,L.terminalMahjong.z-1.1);f.walk.send();
  await host.next('walk_state',m=>m.nearTerminal&&m.players.some(p=>p.clientUid==='holder'&&p.poolCue));
  mark=host.history.length;
  host.send('world_interact',{floorId:2});await host.barrier();
  assert.equal(host.history.slice(mark).some(m=>m.type==='world_panel'),false);
  host.send('world_interact',{floorId:1});await host.next('world_panel',m=>m.panel==='table'&&m.floor===1,mark);
  await expectNotice(host,'pool_action',{...start(ready),revision:ready.revision-1},/局面/);
  await expectNotice(host,'mahjong_config',option(ready,'solo',{start:true,revision:ready.revision-1}),/变化/);
  assert.equal(f.table.config.mode,'duel');assert.equal(f.table.phase,'waiting');
  host.send('mahjong_config',option(ready,'solo',{start:true}));
  const play=await host.next('pool_state',m=>m.phase==='playing'&&m.selfSeat===0);
  const position={x:holder.x,z:holder.z,yaw:holder.yaw};
  // Treat opening and closing settings as a read-only interaction.
  const unchanged=()=>{
    assert.equal(f.table.config.mode,'solo');assert.equal(f.table.roundId,play.roundId);
    assert.equal(f.table.revision,play.revision);assert.equal(f.table.phase,'playing');assert.equal(f.table.occupied,1);
    assert.deepEqual({x:holder.x,z:holder.z,yaw:holder.yaw},position);
  };
  unchanged();
  await expectNotice(host,'mahjong_config',option(play,'duel',{floorId:2}),/本层/);unchanged();
  await expectNotice(host,'mahjong_config',option(play,'duel',{paused:false}),/单独/);unchanged();
  await expectNotice(host,'mahjong_config',option(play,'duel',{end:true}),/单独/);unchanged();
  await expectNotice(host,'mahjong_config',option(play,'duel',{confirmRestart:false}),/未更改/);unchanged();
  await expectNotice(host,'mahjong_config',{floorId:1,config:{mode:'duel'}},/确认/);unchanged();

  await expectNotice(host,'mahjong_config',option(play,'duel',{confirmRestart:true}),/未更改/);unchanged();
  at('holder',2,6.2);await expectNotice(host,'mahjong_config',end(play),/终端/);
  assert.equal(f.table.phase,'playing');
  at('holder',L.terminalMahjong.x,L.terminalMahjong.z-1.1);
  host.send('mahjong_config',end(play));
  const ended=await host.next('pool_state',m=>m.phase==='waiting'&&m.revision>play.revision&&m.selfSeat===0);
  await expectNotice(host,'mahjong_config',option(ended,'duel',{confirmRestart:true}),/未更改/);
  host.send('mahjong_config',option(ended,'duel'));
  const duel=await host.next('pool_state',m=>m.config.mode==='duel'&&m.phase==='waiting'&&m.selfSeat===0&&m.revision>ended.revision);
  assert.deepEqual(duel.walkOrigin,play.walkOrigin);assert.deepEqual(duel.walk,position);
  assert.equal(f.table.occupied,1);
  await expectNotice(host,'mahjong_config',option(play,'solo'),/未更改/);
  await expectNotice(host,'mahjong_config',{floorId:1,config:{mode:'solo'}},/确认/);
  assert.equal(f.table.config.mode,'duel');

  at('next-holder',L.poolCueRack.x+.81,L.poolCueRack.z+1.1);peer.send('world_interact',{floorId:1,poolCue:true});
  const both=await peer.next('pool_state',m=>m.phase==='waiting'&&m.selfSeat===1);
  await expectNotice(peer,'pool_action',start(both),/只有房主/);
  host.send('pool_action',start(both));
  const together=await peer.next('pool_state',m=>m.phase==='playing'&&m.selfSeat===1);
  at('next-holder',L.terminalMahjong.x,L.terminalMahjong.z-1.1);
  await expectNotice(peer,'world_interact',{floorId:1},/只有房主/);
  await expectNotice(peer,'mahjong_config',option(together,'solo'),/本层持杆/);
  await expectNotice(host,'mahjong_config',option(together,'solo'),/未更改/);
  assert.equal(f.table.config.mode,'duel');assert.equal(f.table.occupied,2);
  await expectNotice(peer,'mahjong_seat',{floorId:1,stand:true},/球杆架/);
  await expectNotice(peer,'world_interact',{floorId:1,poolCue:false},/球杆架/);
  assert.equal(f.table.occupied,2);
  const nearFrom=peer.history.length;
  at('next-holder',L.poolCueRack.x+.81,L.poolCueRack.z+1.1);f.walk.send();
  const near=await peer.next('walk_state',m=>m.nearPoolReturn,nearFrom);
  assert.deepEqual(near.poolCues,[]); // Both slots are occupied, but the owner can still return one.
  peer.send('world_interact',{floorId:1,poolCue:false});
  await host.next('pool_state',m=>m.phase==='waiting'&&m.seats[1].uid===null&&m.revision>together.revision);
  assert.equal(f.table.occupied,1);
});


test('real WebSockets: clubhouse SNG uses the base desk rules, seats, gift and private nearby peek',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:'empty',walkEnabled:true,disableLanDiscovery:true,handOverCooldownMs:1000});
  const info=await room.start();t.after(()=>room.stop());
  const host=await session(t,info,'sng-host',{hostKey:info.hostKey}),peer=await session(t,info,'sng-peer'),walker=await session(t,info,'sng-walk');
  await Promise.all([host.next('walk_state'),peer.next('walk_state'),walker.next('walk_state')]);
  host.send('floor_assign',{floorId:1,game:'poker'});await host.next('floor_state',m=>m.game==='poker'&&!m.basePoker);
  const f=room.social.floors.get(1),desk=f.table;
  const approach=(uid,index)=>{
    const p=[...f.walk.actors.values()].find(a=>a.clientUid===uid);assert.ok(p);
    const q=f.walk.seats[index],scale=1+1.72/Math.hypot(q.x,q.z);
    Object.assign(p,{x:q.x*scale,z:q.z*scale,y:0,dx:0,dz:0,expires:0});
    f.walk.send();
  };
  approach('sng-host',0);host.send('world_interact',{floorId:1});await host.next('state',m=>m.view.viewerSeat===0);
  approach('sng-peer',1);peer.send('world_interact',{floorId:1});await peer.next('state',m=>m.view.viewerSeat===1);
  assert.equal([...f.walk.actors.values()].some(p=>p.clientUid==='sng-host'),false);
  const seatedWalk=await host.next('walk_state',m=>m.players.some(p=>p.clientUid==='sng-walk')&&!m.players.some(p=>p.clientUid==='sng-host'));
  assert.equal(seatedWalk.nearSeat,null);assert.ok(Array.isArray(seatedWalk.bats));assert.ok(Array.isArray(seatedWalk.seatHits));
  const config={mode:'sng',startingStack:240,bigBlind:20,sng:{entries:2,minutes:3,perHand:false}};
  host.send('configure_game',{floorId:1,config,start:false});
  const ready=await host.next('state',m=>m.view.sng?.phase==='waiting');
  assert.equal(ready.view.canConfigureGame,true);assert.equal(ready.view.config.mode,'sng');
  host.send('add_ai',{floorId:1,seatIndex:3,difficulty:'advanced',avatar:'fox',aiPersona:'nit'});
  const installed=await host.next('state',m=>m.view.seats[3]?.isAI);
  assert.deepEqual([installed.view.seats[3].avatar,desk.engine.seats[3].aiDifficulty,desk.engine.seats[3].aiPersona],['fox','advanced','nit']);
  host.send('remove_ai',{floorId:1,seatIndex:3});await host.barrier();assert.equal(desk.engine.seats[3],null);
  host.send('start_hand',{floorId:1});
  const start=await host.next('state',m=>m.view.sng?.phase==='running'&&m.view.handId===1);
  assert.equal(start.view.seats[1].holeCards,null);
  const guestView=(await peer.next('state',m=>m.view.sng?.phase==='running'&&m.view.handId===1)).view;
  assert.equal(guestView.seats[1].holeCards.length,2);
  host.send('set_blind_minutes',{floorId:1,minutes:7});
  await peer.next('state',m=>m.view.sng?.minutes===7);

  const gifts=[host,peer,walker].map(c=>[c,c.history.length]);
  host.send('send_gift',{floorId:1,toSeat:1,giftType:require('../src/shared/protocol').GIFT_TYPES[0]});
  await Promise.all(gifts.map(([p,mark])=>p.next('gift_event',m=>m.floorId===1&&m.fromSeat===0&&m.toSeat===1,mark)));
  approach('sng-walk',1);await walker.next('walk_state',m=>m.nearPeekSeat===1);
  const marks=[host.history.length,peer.history.length,walker.history.length];
  walker.send('peek_cards',{floorId:1,seatIndex:1,handId:1});
  const peek=await walker.next('peek_cards',m=>m.floorId===1&&m.seatIndex===1,marks[2]);
  assert.deepEqual(peek.cards,guestView.seats[1].holeCards);
  await Promise.all([host.barrier(),peer.barrier()]);
  assert.equal(host.history.slice(marks[0]).some(m=>m.type==='peek_cards'),false);
  assert.equal(peer.history.slice(marks[1]).some(m=>m.type==='peek_cards'),false);
  const hideFrom=walker.history.length;walker.send('peek_cards',{floorId:1,seatIndex:0,handId:1});
  assert.equal((await walker.next('peek_cards',m=>m.floorId===1,hideFrom)).cards,null);

  host.send('set_paused',{floorId:1,paused:true});await peer.next('state',m=>m.view.paused);
  const stackedBefore=desk.engine.seats[1].stack;
  peer.send('stand_up',{floorId:1});
  await peer.next('state',m=>m.view.viewerSeat===null&&m.view.returnSeat===1);
  await peer.next('walk_state',m=>m.players.some(p=>p.clientUid==='sng-peer'));
  approach('sng-peer',1);
  const returning=peer.history.length;peer.send('world_interact',{floorId:1});
  const returned=await peer.next('state',m=>m.view.viewerSeat===1&&m.view.paused,returning);
  assert.equal(returned.view.seats[1].stack,stackedBefore);assert.equal(returned.view.sng.minutes,7);
  peer.send('sng_decline',{floorId:1});
  await host.next('state',m=>m.view.sng?.phase==='finished');
  host.send('sng_restart',{floorId:1});
  const reopened=await host.next('state',m=>m.view.sng?.phase==='waiting'&&m.view.handId===1);
  assert.equal(reopened.view.canConfigureGame,true);
});


test('real WebSockets: SNG loser and standing champion get their floor state before they can walk',async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:'empty',walkEnabled:true,disableLanDiscovery:true,allInRunoutDelayMs:35});
  const info=await room.start();t.after(()=>room.stop());
  const players=[await session(t,info,'final-host',{hostKey:info.hostKey}),await session(t,info,'final-peer')];
  await Promise.all(players.map(client=>client.next('walk_state')));
  players[0].send('floor_assign',{floorId:1,game:'poker'});
  await players[0].next('floor_state',m=>m.floor===1&&m.game==='poker'&&!m.basePoker);
  const floor=room.social.floors.get(1);
  for(const [seat,client] of players.entries()){
    const actor=[...floor.walk.actors.values()].find(p=>p.clientUid===['final-host','final-peer'][seat]);
    const chair=floor.walk.seats[seat],scale=1+1.72/Math.hypot(chair.x,chair.z);
    assert.ok(actor);Object.assign(actor,{x:chair.x*scale,z:chair.z*scale,y:0,dx:0,dz:0,expires:0});
    client.send('world_interact',{floorId:1});
    await client.next('floor_state',m=>m.floor===1&&m.seated);
    await client.next('state',m=>m.floorId===1&&m.view.viewerSeat===seat);
  }
  // Leaving the last occupied walk slot exercises sync's immediate first frame.
  assert.equal(floor.walk.actors.size,0);
  const host=players[0];
  host.send('configure_game',{floorId:1,config:{mode:'sng',startingStack:80,bigBlind:20,sng:{entries:1}},start:false});
  await host.next('state',m=>m.view.sng?.phase==='waiting');
  const {stackedDeck}=require('../src/games/poker/engine/deck');
  floor.table.engine.deckFactory=()=>stackedDeck(['As','Ah','Ad','Kd','3s','4h','8c','9d','Ts']);
  host.send('start_hand',{floorId:1});
  const start=await host.next('state',m=>m.view.sng?.phase==='running'&&m.view.handId===1);
  players[start.view.actingSeat].send('action',{floorId:1,handId:1,actionType:'raise',targetStreetBet:80,actionId:'final-raise'});
  const raised=await host.next('state',m=>m.view.currentBet===80&&m.view.actingSeat!=null);
  const finalMarks=players.map(client=>client.history.length);
  players[raised.view.actingSeat].send('action',{floorId:1,handId:1,actionType:'call',actionId:'final-call'});
  const finals=await Promise.all(players.map((client,seat)=>client.next('state',m=>m.view.sng?.phase==='finished',finalMarks[seat])));
  const loserSeat=finals.findIndex(m=>m.view.viewerSeat===null);
  assert.notEqual(loserSeat,-1);
  const championSeat=1-loserSeat;
  assert.equal(finals[championSeat].view.viewerSeat,championSeat);
  const ids=['final-host','final-peer'];
  async function assertWalking(seat,from){
    const client=players[seat],uid=ids[seat];
    const standing=await client.next('floor_state',m=>m.floor===1&&m.seated===false,from);
    const first=await client.next('walk_state',m=>m.floor===1&&m.players.some(p=>p.clientUid===uid),from);
    assert.ok(client.history.indexOf(standing)<client.history.indexOf(first),`${uid}: FLOOR_STATE must precede its first walking actor`);
    const p=first.players.find(a=>a.clientUid===uid),mark=client.history.length;
    const distance=Math.hypot(p.x,p.z);
    const dx=p.x/distance,dz=p.z/distance;
    client.send('walk_input',{floorId:1,dx,dz,yaw:Math.atan2(dx,dz)});
    await client.next('walk_state',m=>m.floor===1&&m.players.some(a=>a.clientUid===uid&&Math.hypot(a.x-p.x,a.z-p.z)>.05),mark);
    client.send('walk_input',{floorId:1,dx:0,dz:0});
    await client.barrier();
  }
  await assertWalking(loserSeat,finalMarks[loserSeat]);
  assert.equal(Object.hasOwn(finals[loserSeat].view,'spectatorHoleCards'),false);
  const loser=players[loserSeat],loserUid=ids[loserSeat];
  const {playerToken}=await loser.next('welcome');
  const serverSocket=[...room.social.members].find(([,entry])=>entry.player.clientUid===loserUid)[0];
  const closed=once(serverSocket,'close');
  loser.ws.terminate();
  await closed;
  const impersonator=await session(t,info,loserUid);
  assert.equal((await impersonator.next('error')).code,'PLAYER_ID_IN_USE');
  const resumed=await session(t,info,loserUid,{playerToken});
  assert.equal((await resumed.next('welcome')).reconnected,true);
  const rail=await resumed.next('state',m=>m.view.sng?.phase==='finished');
  assert.equal(rail.view.viewerSeat,null);
  assert.equal(floor.table.walkProfiles.get(loserUid)?.pokerSpectator,true);
  assert.equal(rail.view.sng.rows.find(row=>row.isSelf).out,true);
  const replaced=once(resumed.ws,'close');
  const replacement=await session(t,info,loserUid,{playerToken});
  assert.equal((await replacement.next('welcome')).reconnected,true);
  assert.equal((await replacement.next('state',m=>m.view.sng?.phase==='finished')).view.sng.rows.find(row=>row.isSelf).out,true);
  assert.equal(floor.table.walkProfiles.get(loserUid)?.pokerSpectator,true);
  await replaced;
  const champion=players[championSeat],standFrom=champion.history.length;
  champion.send('stand_up',{floorId:1});
  await assertWalking(championSeat,standFrom);
});


test('shared cars cannot be called away from passengers; only same-floor clients see a Mahjong chair hit', async t=>{
  const {CLUB_LAYOUT:L,WALK_RULE_DEFAULTS}=require('../src/shared/protocol');
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:'empty',walkEnabled:true,disableLanDiscovery:true,
    liftTimes:{close:90,travel:140,open:80}});
  const info=await room.start();t.after(()=>room.stop());
  const a=await session(t,info,'seat-host',{hostKey:info.hostKey}),b=await session(t,info,'swing-peer'),g=await session(t,info,'ground-peer');
  await Promise.all([a,b,g].map(c=>c.next('walk_state')));
  const service=room.social,up=service.addFloor(null,'riichi'),floorId=up.id,lift=0;
  const set=(id,uid,x,z)=>{
    const p=[...service.world(id).actors.values()].find(p=>p.clientUid===uid);assert.ok(p);
    return Object.assign(p,{x,z,y:0,dx:0,dz:0,expires:0});
  };
  function call(who,uid,id){
    set(id,uid,L.liftCalls[lift],L.doorZ-1.05);
    const mark=who.history.length;who.send('world_interact',{floorId:id,liftCall:lift});return mark;
  }
  const openAt=(id,i=lift)=>m=>m.floor===id&&m.lifts[i].here&&m.lifts[i].phase==='open';
  const first=call(a,'seat-host',1);await a.next('walk_state',openAt(1),first);
  set(1,'seat-host',L.lifts[lift],L.doorZ+L.keypadDepth-1.6);
  set(1,'swing-peer',L.lifts[lift]-.95,L.cabinCenter);
  a.send('lift_select',{floorId:1,floor:floorId,instance:up.instance,lift});
  await Promise.all([a,b].map(c=>c.next('lift_ride',m=>m.to===floorId&&m.phase==='arrived')));
  const occupied=call(g,'ground-peer',1);
  await g.next('floor_notice',m=>/轿厢有人/.test(m.message),occupied);
  assert.equal(service.cabins[lift].floor,floorId);
  const chair=up.walk.seats[2],s=1+1.72/Math.hypot(chair.x,chair.z);
  set(floorId,'seat-host',chair.x*s,chair.z*s);
  a.send('world_interact',{floorId});
  const seated=await a.next('mahjong_state',m=>m.floorId===floorId&&m.selfSeat===2);
  const swing=set(floorId,'swing-peer',chair.x*s,chair.z*s);
  const marks=[a,b,g].map(c=>c.history.length);
  b.send('walk_input',{floorId,dx:0,dz:0,yaw:Math.atan2(chair.x-swing.x,chair.z-swing.z),attack:true});
  const hit=m=>m.floor===floorId&&m.seatHits?.some(h=>h.seatIndex===2&&h.hit>0);
  const [seen,local]=await Promise.all([a.next('walk_state',hit,marks[0]),b.next('walk_state',hit,marks[1])]);
  assert.deepEqual(seen.seatHits,local.seatHits);assert.equal(seen.maxStamina,100);
  assert.equal(Object.hasOwn(seen,'nearSeat'),false);assert.equal(Object.hasOwn(seen,'hand'),false);
  assert.equal(up.table.view('seat-host').revision,seated.revision);
  await g.barrier();assert.equal(g.history.slice(marks[2]).some(m=>m.seatHits?.some(h=>h.seatIndex===2)),false);

  a.send('set_walk_rules',{rules:{...WALK_RULE_DEFAULTS,maxStamina:55,sprintCostPerSec:33}});
  const updated=await b.next('walk_state',m=>m.maxStamina===55&&m.players.some(p=>p.clientUid==='swing-peer'&&p.stamina===55));
  assert.equal(updated.floor,floorId);
  await g.next('walk_state',m=>m.maxStamina===55&&m.players.some(p=>p.clientUid==='ground-peer'&&p.stamina===55));
  const moved=call(g,'ground-peer',1);
  await g.next('walk_state',m=>m.floor===1&&m.lifts[lift].phase==='moving'&&!m.lifts[lift].here,moved);
  assert.throws(()=>room.exportSave('seat-host'),/电梯/);
  const again=call(g,'ground-peer',1);
  await g.next('floor_notice',m=>/正在运行/.test(m.message),again);
  await g.next('walk_state',openAt(1),moved);
  const upstairs=await b.next('walk_state',m=>m.floor===floorId&&m.lifts[lift].phase==='away'&&m.lifts[lift].carFloor===1);
  assert.deepEqual({here:upstairs.lifts[lift].here,number:upstairs.lifts[lift].carFloorNumber},{here:false,number:1});
  assert.equal(service.blocks(floorId,{x:L.lifts[lift],z:L.cabinCenter},.45),true);
  const p=set(floorId,'swing-peer',L.lifts[lift],L.doorZ-1.15);
  b.send('walk_input',{floorId,dx:0,dz:1,yaw:0});
  await b.next('walk_state',m=>m.floor===floorId&&m.players.some(w=>w.clientUid==='swing-peer'&&w.z>L.doorZ-1.14),b.history.length);
  await b.barrier();assert.equal(service.inside(p,lift),false);
  const request=call(b,'swing-peer',floorId);
  await b.next('walk_state',openAt(floorId),request);
  assert.equal(service.blocks(floorId,{x:L.lifts[lift],z:L.cabinCenter},.45),false);
  const away=await g.next('walk_state',m=>m.lifts[lift].phase==='away'&&m.lifts[lift].carFloor===floorId,moved);
  assert.equal(away.lifts[1].carFloor,1);assert.equal(away.lifts[lift].carFloorNumber,2);
});
