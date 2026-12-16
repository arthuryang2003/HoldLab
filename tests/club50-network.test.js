'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { createWall } = require('../src/games/shanghai/table');
const { RoomServer } = require('../src/server/roomServer');

async function connect(t, info, uid, auth = {}) {
  const ws = new WebSocket(info.localUrl);
  const messages = [];
  ws.on('message', data => messages.push(JSON.parse(data)));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  function send(type, args) { ws.send(JSON.stringify({type, ...args})); }
  async function next(type, check = () => true, from = 0, timeout = 4000) {
    const signal = AbortSignal.timeout(timeout);
    for (;;) {
      const match = messages.slice(from).find(m => m.type === type && check(m));
      if (match) return match;
      await once(ws, 'message', {signal});
    }
  }
  async function barrier() {
    const from = messages.length;
    send('ping');
    await next('pong', undefined, from);
  }
  send('join', {roomCode: info.roomCode, clientUid: uid, nickname: uid, walk: true, ...auth});
  await next('welcome');
  return {uid, ws, messages, send, next, barrier};
}

async function open(t, startGame, mahjongConfig) {
  const room = new RoomServer({
    host: '127.0.0.1', port: 0, startGame, walkEnabled: true, mahjongConfig, mahjongDelayMs: 40
  });
  const info = await room.start();
  t.after(() => room.stop());
  const host = await connect(t, info, 'host', {hostKey: info.hostKey});
  const peer = await connect(t, info, 'peer');
  const floor = room.social.floors.get(1);
  assert.equal(floor.game, startGame);
  return {host, peer, floor, info};
}

async function sit(floor, client, index, stateType) {
  const actor = [...floor.walk.actors.values()].find(p => p.clientUid === client.uid);
  const rack = require('../src/shared/protocol').CLUB_LAYOUT.poolCueRack;
  const chair = stateType==='pool_state'?{x:rack.x+(index*2-1)*rack.spacing,z:rack.z}:floor.walk.seats[index];
  assert.ok(actor);
  // Place the actors in the real interaction area: E for a chair, F for a cue.
  Object.assign(actor, {x:chair.x,z:chair.z + Math.sign(chair.z) * 1.12,y:0,dx:0,dz:0,expires:0});
  assert.equal(floor.walk.near(actor), index);
  client.send('world_interact',stateType==='pool_state'?{floorId:floor.id,poolCue:true}:undefined);
  return client.next(stateType, m=>m.selfSeat === index);
}

const action = (source, name, args = {}) => ({
  floorId: 1, roundId: source.roundId, revision: source.revision, action: name, ...args
});
function startPoolAtTerminal(floor,host){
  const actor=[...floor.walk.actors.values()].find(p=>p.clientUid===host.uid),spot=require('../src/shared/protocol').CLUB_LAYOUT.terminalMahjong;
  Object.assign(actor,{x:spot.x,z:spot.z-1.1,y:0,dx:0,dz:0,expires:0});
  const from=host.messages.length;host.send('pool_action',action(floor.table,'start'));
  return host.next('pool_state',m=>m.phase==='playing',from);
}

test('two real WebSocket players share an authoritative billiards shot and turn', async t => {
  const {host, peer, floor, info} = await open(t, 'pool', {mode:'duel'});
  const first = await sit(floor, host, 0, 'pool_state');
  assert.equal(first.canStart, false);
  assert.equal(floor.table.phase,'waiting');
  await sit(floor, peer, 1, 'pool_state');
  assert.equal(floor.table.phase,'waiting');
  const started = await startPoolAtTerminal(floor,host);
  const remote = await peer.next('pool_state', m=>m.phase==='playing');
  assert.equal(started.canShoot, true);
  assert.equal(remote.canShoot, false);
  assert.deepEqual(started.balls, remote.balls);
  const shot = action(started, 'shoot', {dx:1,dz:0,power:.62});
  peer.send('pool_action', shot);
  host.send('pool_action', {...shot, floorId: 2});
  await Promise.all([peer.barrier(), host.barrier()]);
  assert.equal(floor.table.shots, 0);
  host.send('pool_action', shot);
  host.send('pool_action', shot);
  const hit = await host.next('pool_state', m=>m.moving);
  const mirrored = await peer.next('pool_state', m=>m.moving);
  assert.equal(hit.shots, 1);
  assert.deepEqual(hit.balls, mirrored.balls);
  const stopped = await host.next('pool_state', m=>m.shots===1&&!m.moving, 0, 20000);
  const peerStopped = await peer.next('pool_state', m=>m.shots===1&&!m.moving, 0, 20000);
  assert.ok(stopped.balls.some((ball,i)=>ball.x!==started.balls[i].x||ball.z!==started.balls[i].z||ball.pocketed));
  assert.deepEqual(stopped.balls, peerStopped.balls);
  assert.equal(stopped.turn, peerStopped.turn);
  if (stopped.phase==='playing' && (stopped.foul || stopped.potted.length===0)) {
    assert.equal(stopped.turn, 1);
  }
  if (stopped.phase==='playing') {
    assert.equal(stopped.canShoot, stopped.turn===0);
    assert.equal(peerStopped.canShoot, stopped.turn===1);
  }
  host.send('pool_action', shot);
  await host.barrier();
  assert.equal(floor.table.shots, 1);
  const droppedAt=host.messages.length;
  const actor=[...floor.walk.actors.values()].find(p=>p.clientUid==='peer');
  Object.assign(actor,{x:0,z:8.8}); // Disconnect is cleanup, not an in-game remote return.
  peer.ws.close();await once(peer.ws,'close');
  await host.next('walk_state',m=>m.poolCues?.includes(1)&&m.players.every(p=>p.clientUid!=='peer'),droppedAt);
  await host.next('pool_state',m=>m.phase==='waiting'&&!m.seats[1].uid,droppedAt);
  assert.equal(floor.table.occupied,1);
  const welcome=await peer.next('welcome');
  const returned=await connect(t,info,'peer',{playerToken:welcome.playerToken});
  const restored=await returned.next('floor_state',m=>m.game==='pool');
  assert.equal(restored.holdingCue,false);assert.equal(restored.seated,false);
  await returned.next('walk_state',m=>m.players.some(p=>p.clientUid==='peer'&&!p.poolCue));
  assert.notEqual([...floor.walk.actors.values()].find(p=>p.clientUid==='peer'),actor);
  await sit(floor,returned,1,'pool_state');
  assert.equal(floor.table.phase,'waiting');await startPoolAtTerminal(floor,host);
  await returned.next('pool_state',m=>m.phase==='playing'&&m.roundId>started.roundId);
  assert.equal(floor.table.occupied,2);
});

test('Shanghai room applies host-only variants and projects private hands per seat', async t => {
  const {host, peer, floor} = await open(t, 'shanghai', {variant:'qing',ai:2,clock:'off'});
  floor.table.makeWall = () => {
    const stock = createWall(() => 0);
    const take = tile => stock.splice(stock.indexOf(tile), 1)[0];
    const dealer = ['z5','z6','z7','m1','m2','m3','m4','m6','m7','p1','p2','p3','s1'].map(take);
    const head = take('f5'), tail = [take('m5'), take('f1')];
    const others = stock.filter(t=>!t.startsWith('f')&&t!=='m5').slice(0,39).map(take);
    const opening=[4,4,4,1].flatMap(size=>[...dealer.splice(0,size),...others.splice(0,size*3)]);
    return [...opening,head,...stock,...tail];
  };
  const original = await host.next('mahjong_state', m=>m.config.variant==='qing');
  assert.deepEqual(original.config, {variant:'qing',ai:2,clock:'off'});
  peer.send('mahjong_config', {floorId:1,config:{variant:'qiao',ai:2,clock:'off'}});
  await peer.barrier();
  assert.equal(floor.table.config.variant,'qing');
  host.send('mahjong_config', {floorId:1,config:{variant:'invalid'}});
  await host.barrier();
  assert.equal(floor.table.config.variant,'qing');
  const pos = host.messages.length;
  host.send('mahjong_config', {floorId:1,config:{variant:'qiao',ai:2,clock:'off'}});
  await host.next('mahjong_state', m=>m.config.variant==='qiao',pos);
  await sit(floor,host,0,'mahjong_state');
  const peerSeat = await sit(floor,peer,1,'mahjong_state');
  const ready = await host.next('mahjong_state', m=>m.selfSeat===0&&m.seats[1].uid===peer.uid);
  peer.send('mahjong_action',action(peerSeat,'start'));
  await peer.barrier();
  assert.equal(floor.table.phase,'waiting');
  host.send('mahjong_action',action(ready,'start'));
  const last = await host.next('mahjong_state', m=>m.phase==='playing'&&m.hand.length===14);
  const alike = await peer.next('mahjong_state', m=>m.phase==='playing'&&m.revision===last.revision);
  assert.equal(last.turn,0);
  assert.equal(alike.hand.length,13);
  assert.ok(['z5','z6','z7'].every(p=>last.hand.includes(p)));
  assert.equal(last.hand.at(-1),'m5');
  assert.ok(!alike.hand.includes('m5'));
  assert.ok([...last.hand,...alike.hand].every(p=>!p.startsWith('f')));
  assert.deepEqual(last.seats[0].flowers,['f5','f1']);
  assert.ok(last.seats.every(seat=>Array.isArray(seat.flowers)&&!Object.hasOwn(seat,'hand')));
  assert.deepEqual(last.seats, alike.seats);
  assert.deepEqual(alike.choices, []);
  const {index} = last.choices.find(c=>c.action==='discard');
  host.send('mahjong_action',action(last,'discard',{index}));
  const discarded = await peer.next('mahjong_state', m=>m.seats[0].river.length>0);
  assert.equal(discarded.seats[0].river[0],last.hand[index]);
  assert.equal(discarded.seats[0].count,13);
});
