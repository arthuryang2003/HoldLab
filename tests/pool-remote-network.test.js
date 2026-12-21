'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { CLUB_LAYOUT } = require('../src/shared/protocol');

const WAIT = 4000;

async function connect(sockets, info, uid, auth = {}) {
  const ws = new WebSocket(info.localUrl, { handshakeTimeout: WAIT });
  sockets.push(ws);
  const messages = [];
  ws.on('message', data => messages.push(JSON.parse(data)));
  ws.on('error', () => {}); // Outstanding waits report the error; cleanup may interrupt an open.
  const send = (type, fields) => ws.send(JSON.stringify({ type, ...fields }));
  async function next(type, check = () => true, cursor = 0, timeout = WAIT) {
    const signal = AbortSignal.timeout(timeout);
    for (;;) {
      while (cursor < messages.length) {
        const msg = messages[cursor++];
        if (msg.type === type && check(msg)) return msg;
      }
      try {
        await once(ws, 'message', { signal });
      } catch (cause) {
        throw new Error(`${uid}: waiting for ${type}`, { cause });
      }
    }
  }
  async function barrier() {
    const from = messages.length;
    send('ping');
    await next('pong', undefined, from);
  }
  await once(ws, 'open', { signal: AbortSignal.timeout(WAIT) });
  send('join', { roomCode: info.roomCode, clientUid: uid, nickname: uid, walk: true, ...auth });
  await next('welcome');
  return { uid, messages, send, next, barrier };
}

function place(floor, client, x, z, yaw) {
  const actor = [...floor.walk.actors.values()].find(p => p.clientUid === client.uid);
  assert.ok(actor, `${client.uid} has a walk actor`);
  // Skip walking time only: cue pickup and the terminal still use real room messages.
  Object.assign(actor, { x, z, y: 0, yaw: yaw ?? actor.yaw, dx: 0, dz: 0, expires: 0 });
}

async function takeCue(floor, client, slot) {
  const rack = CLUB_LAYOUT.poolCueRack;
  place(floor, client, rack.x + (slot * 2 - 1) * rack.spacing, rack.z + Math.sign(rack.z) * 1.12);
  const from = client.messages.length;
  client.send('world_interact', { floorId: floor.id, poolCue: true });
  return client.next('pool_state', msg => msg.selfSeat === slot, from);
}

function act(client, source, action, fields) {
  client.send('pool_action', { floorId: 1, roundId: source.roundId, revision: source.revision, action, ...fields });
}

// Record a new frame on each recipient, not a state left over from the last action.
function expectStates(clients, check, timeout = WAIT, offsets = clients.map(client => client.messages.length)) {
  return Promise.all(clients.map((client, i) => client.next('pool_state', check, offsets[i], timeout)));
}

async function assertRejected(sender, watchers, attempt, expectedAim, source) {
  const offsets = watchers.map(client => client.messages.length);
  attempt();
  // Each socket is ordered: the sender's pong establishes that the room processed
  // the command; each watcher's pong then drains any resulting public frames.
  await sender.barrier();
  await Promise.all(watchers.map(client => client.barrier()));
  for (const [i, client] of watchers.entries()) {
    for (const frame of client.messages.slice(offsets[i]).filter(msg => msg.type === 'pool_state')) {
      assert.deepEqual(frame.aim, expectedAim, `${client.uid}: rejected action changed the preview`);
      assert.equal(frame.revision, source.revision);
      assert.equal(frame.shots, source.shots);
    }
  }
}

const cue = frame => frame.balls.find(ball => ball.id === 0);
function changedCuePosition(frame, origin) {
  return Math.hypot(cue(frame).x - origin.x, cue(frame).z - origin.z) > .005;
}

test('friends and a same-floor spectator receive authorized billiards previews, strokes and turn changes', { timeout: 30000 }, async t => {
  const room = new RoomServer({ host: '127.0.0.1', port: 0, startGame: 'pool', walkEnabled: true });
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await room.stop();
  });
  const info = await room.start();
  const a = await connect(sockets, info, 'player-a', { hostKey: info.hostKey });
  const b = await connect(sockets, info, 'player-b');
  const observer = await connect(sockets, info, 'observer');
  const clients = [a, b, observer];
  const floor = room.social.floors.get(1);
  assert.equal(floor.game, 'pool');

  await takeCue(floor, a, 0);
  const waiting = await takeCue(floor, b, 1);
  const spot = CLUB_LAYOUT.terminalMahjong;
  place(floor, a, spot.x, spot.z - 1.1);
  const started = expectStates(clients, msg => msg.phase === 'playing');
  act(a, waiting, 'start');
  const [opening, openingB, openingObserver] = await started;
  assert.deepEqual([opening.selfSeat, openingB.selfSeat, openingObserver.selfSeat], [0, 1, -1]);
  assert.deepEqual([opening.canShoot, openingB.canShoot, openingObserver.canShoot], [true, false, false]);
  assert.equal(openingB.aim, null);
  assert.equal(openingObserver.aim, null);

  const vector = { dx: 1, dz: 0, power: .6 };
  const aimA = { uid: a.uid, ...vector };
  const firstAim = expectStates([b, observer], msg => msg.aim != null);
  act(a, opening, 'aim', vector);
  for (const frame of await firstAim) {
    assert.deepEqual(frame.aim, aimA);
    assert.equal(frame.revision, opening.revision);
    assert.equal(frame.shots, 0);
    assert.equal(frame.moving, false);
    assert.deepEqual(frame.balls, opening.balls);
  }

  const forged = { uid: a.uid, clientUid: a.uid, dx: 0, dz: 1, power: .8 };
  await assertRejected(b, clients, () => act(b, openingB, 'aim', forged), aimA, opening);
  await assertRejected(b, clients, () => act(b, openingB, 'shoot', forged), aimA, opening);
  await assertRejected(observer, [b, observer], () => act(observer, openingObserver, 'aim', { ...forged, cancel: true }), aimA, opening);

  const cleared = expectStates([b, observer], msg => msg.aim === null);
  act(a, opening, 'aim', { cancel: true });
  for (const frame of await cleared) {
    assert.equal(frame.revision, opening.revision);
    assert.equal(frame.shots, 0);
    assert.deepEqual(frame.balls, opening.balls);
  }

  const reaim = expectStates([b, observer], msg => msg.aim?.uid === a.uid);
  act(a, opening, 'aim', vector);
  for (const frame of await reaim) assert.deepEqual(frame.aim, aimA);

  const shotOffsets = clients.map(client => client.messages.length);
  act(a, opening, 'shoot', vector);
  const windupFrames = await expectStates(clients, msg => msg.shots === 1 && msg.moving, WAIT, shotOffsets);
  for (const frame of windupFrames) {
    assert.equal(frame.aim, null);
    assert.equal(frame.shot.uid, a.uid);
    assert.equal(frame.canShoot, false);
    assert.ok(frame.revision > opening.revision);
  }
  const rollFrames = await expectStates(clients, msg => msg.shots === 1 && msg.moving && changedCuePosition(msg, cue(opening)), WAIT, shotOffsets);
  for (const frame of rollFrames) {
    assert.equal(frame.shot.uid, a.uid);
    assert.ok(cue(frame).x > cue(opening).x);
    assert.deepEqual(frame.balls, rollFrames[0].balls);
  }

  // The stock rack and the straight .6 break pocket nothing, so player B is next.
  const [afterA, afterB, afterObserver] = await expectStates(clients, msg => msg.shots === 1 && !msg.moving, 20000, shotOffsets);
  for (const frame of [afterA, afterB, afterObserver]) {
    assert.equal(frame.phase, 'playing');
    assert.equal(frame.turn, 1);
    assert.equal(frame.aim, null);
    assert.deepEqual(frame.balls, afterA.balls);
  }
  assert.equal(afterA.canShoot, false);
  assert.equal(afterB.canShoot, true);
  assert.equal(afterObserver.canShoot, false);

  const reverse = { dx: -1, dz: 0, power: .45 };
  const aimB = { uid: b.uid, ...reverse };
  const secondAim = expectStates([a, observer], msg => msg.aim != null);
  act(b, afterB, 'aim', reverse);
  for (const frame of await secondAim) {
    assert.deepEqual(frame.aim, aimB);
    assert.equal(frame.revision, afterB.revision);
    assert.equal(frame.shots, 1);
  }
  await assertRejected(a, [a, observer], () => act(a, afterA, 'aim', { uid: b.uid, clientUid: b.uid, cancel: true }), aimB, afterB);

  const reverseRoll = expectStates(clients, msg => msg.shots === 2 && msg.moving && changedCuePosition(msg, cue(afterB)));
  act(b, afterB, 'shoot', reverse);
  const reverseFrames = await reverseRoll;
  for (const frame of reverseFrames) {
    assert.equal(frame.aim, null);
    assert.equal(frame.shot.uid, b.uid);
    assert.ok(cue(frame).x < cue(afterB).x);
    assert.deepEqual(frame.balls, reverseFrames[0].balls);
  }
});


test('a foul grants the opponent sole placement authority and both clients receive the winning result',{timeout:20000},async t=>{
  const room=new RoomServer({host:'127.0.0.1',port:0,startGame:'pool',walkEnabled:true});
  const sockets=[];
  t.after(async()=>{for(const ws of sockets)ws.terminate();await room.stop();});
  const info=await room.start();
  const a=await connect(sockets,info,'player-a',{hostKey:info.hostKey,nickname:'甲'});
  const b=await connect(sockets,info,'player-b',{nickname:'乙'});
  const observer=await connect(sockets,info,'observer');
  const clients=[a,b,observer],floor=room.social.floors.get(1);
  await takeCue(floor,a,0);const waiting=await takeCue(floor,b,1);
  const spot=CLUB_LAYOUT.terminalMahjong;place(floor,a,spot.x,spot.z-1.1);
  const playing=expectStates(clients,msg=>msg.phase==='playing');act(a,waiting,'start');
  const [opened]=await playing;
  // Use a stationary, standard black-ball clearance with one solid still on the cloth.
  for(const ball of floor.table.balls)ball.pocketed=![0,1,8].includes(ball.id);
  Object.assign(floor.table.balls[0],{x:0,z:-.53});
  Object.assign(floor.table.balls[1],{x:.45,z:.12});
  Object.assign(floor.table.balls[8],{x:0,z:.53});
  floor.table.groups=['solid','stripe'];
  const awarded=expectStates(clients,msg=>msg.ballInHand?.seat===1);
  act(a,opened,'shoot',{dx:0,dz:-1,power:.26});
  const [aAward,bAward]=await awarded;
  assert.deepEqual(aAward.ballInHand,{seat:1,holding:false});
  assert.deepEqual(bAward.ballInHand,aAward.ballInHand);
  assert.deepEqual([aAward.canPlaceCue,bAward.canPlaceCue,aAward.canShoot,bAward.canShoot],[false,true,false,false]);
  await assertRejected(a,clients,()=>act(a,aAward,'cue_pickup'),null,aAward);
  await assertRejected(b,clients,()=>act(b,bAward,'cue_pickup'),null,bAward);
  assert.equal(floor.table.ballInHand.holding,false,'cannot pick up from the cue rack');
  const cueX=cue(bAward).x*CLUB_LAYOUT.poolTable.scale;
  place(floor,b,cueX,-2.9,Math.PI);
  await assertRejected(b,clients,()=>act(b,bAward,'cue_pickup'),null,bAward);
  assert.equal(floor.table.ballInHand.holding,false,'cannot pick up looking away');
  place(floor,b,cueX,-2.9,0);
  const picked=expectStates(clients,msg=>msg.ballInHand?.holding===true);
  act(b,bAward,'cue_pickup');const [aPicked,bPicked,oPicked]=await picked;
  assert.equal(oPicked.seats[oPicked.ballInHand.seat].uid,b.uid);assert.equal(oPicked.canPlaceCue,false);
  const preview=expectStates([a,observer],msg=>msg.cuePreview?.x===-.2);
  act(b,bPicked,'cue_preview',{x:-.2,z:.3});
  for(const previewed of await preview){
    assert.deepEqual(previewed.cuePreview,{x:-.2,z:.3});assert.deepEqual(previewed.balls,aPicked.balls);
    assert.equal(previewed.revision,bPicked.revision);
  }
  const collision=expectStates([a,observer],msg=>msg.cuePreview?.valid===false);
  act(b,bPicked,'cue_preview',{x:.45,z:.12});
  for(const frame of await collision)assert.deepEqual(frame.cuePreview,{x:.45,z:.12,valid:false});
  await assertRejected(a,clients,()=>act(a,aPicked,'cue_place',{x:-.4,z:.24}),null,aPicked);
  await assertRejected(b,clients,()=>act(b,bPicked,'cue_place',{x:.45,z:.12}),null,bPicked);
  const placed=expectStates(clients,msg=>msg.ballInHand===null&&msg.revision>bPicked.revision);
  act(b,bPicked,'cue_place',{x:0,z:.24});const [aPlaced,bPlaced,oPlaced]=await placed;
  assert.deepEqual(aPlaced.balls,bPlaced.balls);
  for(const frame of [aPlaced,bPlaced,oPlaced]){
    assert.equal(frame.cuePreview,null);assert.deepEqual(cue(frame),{id:0,x:0,z:.24,vx:0,vz:0,pocketed:false});
  }
  assert.deepEqual([aPlaced.canShoot,bPlaced.canShoot],[false,true]);
  const finished=expectStates(clients,msg=>msg.phase==='finished');
  act(b,bPlaced,'shoot',{dx:0,dz:1,power:.38});
  for(const frame of await finished){
    assert.equal(frame.winner,1);assert.equal(frame.seats[frame.winner].name,'乙');
    assert.equal(frame.foul,false);assert.equal(frame.ballInHand,null);
  }
});
