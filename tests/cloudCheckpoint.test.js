'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { CLIENT_MSG: C, SERVER_MSG: S, ERROR_CODES } = require('../src/shared/protocol');

async function listen(t, room) {
  const info = await room.startEmbedded();
  assert.equal(room.httpServer, null);
  assert.equal(room.wss, null);
  assert.equal(room.lanDiscovery, null);
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(async () => {
    for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve => wss.close(resolve));
    await room.stop();
  });
  wss.on('connection', ws => assert.equal(room.acceptSocket(ws), true));
  await once(wss, 'listening');
  return { ...info, url: `ws://127.0.0.1:${wss.address().port}` };
}

async function connect(info, clientUid, fields = {}) {
  const ws = new WebSocket(info.url);
  const messages = [];
  ws.on('message', data => messages.push(JSON.parse(data)));
  await once(ws, 'open');
  function send(type, body = {}) { ws.send(JSON.stringify({ ...body, type })); }
  async function next(type, predicate = () => true, from = 0) {
    const signal = AbortSignal.timeout(3500);
    for (;;) {
      const message = messages.slice(from).find(m => m.type === type && predicate(m));
      if (message) return message;
      try { await once(ws, 'message', { signal }); } catch (error) {
        if (error.name !== 'AbortError') throw error;
        assert.fail(`${clientUid}: expected ${type}; received ${JSON.stringify(messages.slice(-4))}`);
      }
    }
  }
  async function close() { ws.close(); await once(ws, 'close'); }
  send(C.JOIN, { clientUid, roomCode: info.roomCode, nickname: clientUid, ...fields });
  return { ws, messages, send, next, close };
}

async function enter(info, uid, fields) {
  const c = await connect(info, uid, fields);
  c.welcome = await c.next(S.WELCOME);
  return c;
}

function state(client, predicate, from) {
  return client.next(S.STATE, m => predicate(m.view), from).then(m => m.view);
}

async function rejectJoin(info, uid, fields, code = ERROR_CODES.PLAYER_ID_IN_USE) {
  const client = await connect(info, uid, fields);
  assert.equal((await client.next(S.ERROR)).code, code);
  assert.ok(!client.messages.some(m => m.type === S.WELCOME));
  await client.close();
}

async function sitAtFloor(room, client, index) {
  const world = room.social.world(1);
  const actor = [...world.actors.values()].find(p => p.clientUid === client.welcome.clientUid);
  const chair = world.seats[index], scale = 1 + 1.72 / Math.hypot(chair.x, chair.z);
  Object.assign(actor, { x: chair.x * scale, z: chair.z * scale, yaw: Math.PI, dx: 0, dz: 0, expires: 0 });
  client.send(C.WORLD_INTERACT, { floorId: 1 });
  await state(client, view => view.viewerSeat === index);
}

for (const walkEnabled of [false, true]) {
  test(`cloud checkpoint preserves an authenticated ${walkEnabled ? '3D club floor' : '2D base table'} and applies 20→80 once`, async t => {
    const room = new RoomServer({ cloud: true, roomCode: 'OLD124', maxSeats: 2, walkEnabled,
      startGame: walkEnabled ? 'empty' : 'poker' });
    const info = await listen(t, room);
    const h = await enter(info, 'owner', { hostKey: info.hostKey });
    const g = await enter(info, 'friend', walkEnabled ? {} : { seatIndex: 1 });
    const hToken = h.welcome.playerToken, gToken = g.welcome.playerToken;
    if (walkEnabled) {
      await Promise.all([h.next(S.WALK_STATE), g.next(S.WALK_STATE)]);
      h.send(C.FLOOR_ASSIGN, { floorId: 1, game: 'poker' });
      await h.next(S.FLOOR_STATE, m => m.game === 'poker' && !m.basePoker);
      await sitAtFloor(room, h, 0);
      await sitAtFloor(room, g, 1);
    }
    h.send(C.START_HAND, { floorId: 1 });
    const dealt = await state(h, v => v.handId === 1 && v.actingSeat === 0);
    h.send(C.ACTION, { floorId: 1, handId: 1, actionId: 'open40', actionType: 'raise', targetStreetBet: 40 });
    const before = await state(g, v => v.handId === 1 && v.actingSeat === 1 && v.pot === 60);
    assert.equal(before.seats[1].streetBet, 20);
    assert.equal(before.seats[0].holeCards, null);
    assert.throws(() => room.exportCloudCheckpoint('friend', gToken), /房主/);
    assert.throws(() => room.exportCloudCheckpoint('owner', gToken), /房主/);
    assert.throws(() => room.exportCloudCheckpoint('owner'), /房主/);
    assert.throws(() => room.exportSave('owner'), /云端/);
    assert.throws(() => room.exportSnapshot(), /云端/);
    const saved = room.exportCloudCheckpoint('owner', hToken);
    assert.equal(saved.version, 1);
    assert.equal(saved.owner.playerToken, hToken);
    assert.equal(saved.summary.roomCode, info.roomCode);
    assert.equal(saved.summary.playerCount, 2);
    assert.equal(saved.club.floors[0].game, 'poker');
    const encoded = JSON.stringify(saved);
    assert.ok(!encoded.includes(info.hostKey));
    assert.ok(!encoded.includes('"ws"'));
    await h.close();
    assert.throws(() => room.exportCloudCheckpoint('owner', hToken), /房主/);
    await g.next(S.FLOOR_STATE, m => m.isHost === true);
    assert.equal(room.exportCloudCheckpoint('friend', gToken).owner.clientUid, 'friend');
    await room.stop();

    // Local-only flags (including the nested desk coaching flag) cannot be
    // reinstated by the previous file or by runtime listener options.
    const input = JSON.parse(encoded);
    input.snapshot.enableP2p = input.snapshot.autoStart = true;
    input.snapshot.transport = 'eos';
    input.snapshot.p2pPeers = ['peer.example:11010'];
    input.snapshot.config.allowCoach = input.snapshot.engine.config.allowCoach = true;
    input.snapshot.pendingDeskSettings = { maxSeats: 2, allowCoach: true };
    if (walkEnabled) {
      input.club.floors[0].table.engine.config.allowCoach = true;
      input.club.floors[0].table.pendingDeskSettings = { maxSeats: 2, allowCoach: true };
    }
    const restored = RoomServer.fromSave(input, { cloud: true, roomCode: 'NEW124', enableP2p: true, port: 0 });
    assert.notEqual(restored.roomId, info.roomId);
    assert.equal(restored.roomCode, 'NEW124');
    assert.equal(restored.enableP2p, false);
    assert.equal(restored.p2pPeers, '');
    assert.equal(restored.autoStart, false);
    assert.equal(restored.config.allowCoach, false);
    assert.equal(restored.engine.config.allowCoach, false);
    assert.equal(restored.pendingDeskSettings.allowCoach, false);
    assert.equal(restored.offlineLeaveMs, 60_000);
    const desk = walkEnabled ? restored.social.floors.get(1).table.d : restored;
    assert.equal(desk.config.allowCoach, false);
    assert.equal(desk.engine.config.allowCoach, false);
    assert.equal(desk.pendingDeskSettings.allowCoach, false);
    assert.equal(desk.paused, true);
    assert.equal(desk.turnTimer, null);
    await assert.rejects(restored.start(), /嵌入式/);
    const reopened = await listen(t, restored);

    await rejectJoin(reopened, 'friend', { playerToken: gToken });
    await rejectJoin(reopened, 'owner', { hostKey: reopened.hostKey });
    await rejectJoin(reopened, 'other', { playerToken: hToken });
    const owner = await enter(reopened, 'owner', { playerToken: hToken, nickname: 'not-owner' });
    assert.equal(owner.welcome.isHost, true);
    assert.equal(owner.welcome.reconnected, true);
    await rejectJoin(reopened, 'friend', { playerToken: hToken });
    await rejectJoin(reopened, 'friend');
    owner.send(C.SET_PAUSED, { floorId: 1, paused: false });
    await owner.next(walkEnabled ? S.FLOOR_NOTICE : S.ERROR, m => /存档/.test(m.message));
    const friend = await enter(reopened, 'friend', { playerToken: gToken, nickname: 'not-friend' });
    assert.equal(friend.welcome.playerToken, gToken);
    assert.equal(friend.welcome.reconnected, true);
    const ownerView = await state(owner, v => v.paused && v.viewerSeat === 0 && v.handId === 1);
    const friendView = await state(friend, v => v.paused && v.viewerSeat === 1 && v.handId === 1);
    assert.deepEqual(ownerView.seats[0].holeCards, dealt.seats[0].holeCards);
    assert.deepEqual(friendView.seats[1].holeCards, before.seats[1].holeCards);
    assert.equal(ownerView.seats[1].holeCards, null);
    assert.equal(friendView.seats[0].holeCards, null);
    assert.equal(ownerView.seats[0].nickname, 'owner');
    assert.equal(friendView.seats[1].nickname, 'friend');
    assert.equal(friendView.pot, before.pot);
    assert.equal(friendView.turnDeadlineMs, null);
    assert.ok(owner.messages.every(m => !JSON.stringify(m).includes(gToken) && !Object.hasOwn(m, 'snapshot')));
    assert.ok(friend.messages.every(m => !JSON.stringify(m).includes(hToken) && !Object.hasOwn(m, 'snapshot')));

    owner.send(C.SET_PAUSED, { floorId: 1, paused: false });
    await state(friend, v => !v.paused && v.legalActions?.canRaise);
    const raise = { floorId: 1, handId: 1, actionId: 'raise80', actionType: 'raise', targetStreetBet: 80 };
    friend.send(C.ACTION, raise);
    friend.send(C.ACTION, raise);
    const raised = await state(owner, v => v.currentBet === 80);
    assert.equal(raised.seats[1].stack, before.seats[1].stack - 60);
    assert.equal(raised.seats[1].holeCards, null);
    assert.equal(raised.pot, 120);
    assert.equal(desk.engine.processedActionIds.has('open40'), true);
    await friend.close();
    const back = await enter(reopened, 'friend', { playerToken: gToken });
    assert.equal(back.welcome.reconnected, true);
    back.send(C.ACTION, raise);
    const frame = back.messages.length;
    back.send(C.PING);
    await back.next(S.PONG, undefined, frame);
    assert.equal(desk.engine.seats[1].stack, before.seats[1].stack - 60);
    owner.send(C.ACTION, { floorId: 1, handId: 1, actionId: 'fold', actionType: 'fold' });
    const settled = await state(back, v => v.phase === 'hand_over');
    assert.equal(settled.seats[0].stack, 1960);
    assert.equal(settled.seats[1].stack, 2040);
  });
}

test('restored cloud room releases its held seats when nobody returns', async t => {
  const original = new RoomServer({ cloud: true, roomCode: 'OLD125', walkEnabled: false });
  const info = await listen(t, original);
  const host = await enter(info, 'owner', { hostKey: info.hostKey });
  await enter(info, 'friend', { seatIndex: 1 });
  const saved = original.exportCloudCheckpoint('owner', host.welcome.playerToken);
  const events = new EventEmitter();
  const restored = RoomServer.fromSave(saved, {
    cloud: true, roomCode: 'NEW125', offlineLeaveMs: 25,
    onRoomEmpty: room => events.emit('removed', room)
  });
  t.after(() => restored.stop());
  const removed = once(events, 'removed', { signal: AbortSignal.timeout(2000) });
  await restored.startEmbedded();
  assert.equal(restored.saveSeatHold.size, 2);
  assert.equal(restored.offlineTimers.size, 0);
  assert.equal((await removed)[0], restored);
  assert.equal(restored.roomClosing, true);
});

test('room save validation rejects poisoned, oversized or illegal configuration without breaking local restores', async t => {
  const launch = { host: '127.0.0.1', port: 0, disableLanDiscovery: true };
  const room = new RoomServer({ ...launch, walkEnabled: false });
  t.after(() => room.stop());
  const info = await room.start();
  const h = await enter({ ...info, url: info.localUrl }, 'local-owner', { hostKey: info.hostKey });
  const saved = room.exportSave('local-owner');
  assert.throws(() => room.exportCloudCheckpoint('local-owner', h.welcome.playerToken), /云端/);
  assert.doesNotThrow(() => room.exportSnapshot());
  const restored = RoomServer.fromSave(saved, launch);
  t.after(() => restored.stop());
  assert.equal(restored.roomCode, room.roomCode);
  assert.equal(restored.cloud, false);
  assert.equal(restored.config.allowCoach, true);
  let getterRan = false;
  const mutations = [
    x => Object.defineProperty(x.snapshot.engine, '__proto__', { value: { contaminated: true }, enumerable: true }),
    x => { x.snapshot.engine.constructor = { prototype: { contaminated: true } }; },
    x => { x.snapshot.engine.actionLog = new Array(1_000_000); },
    x => { x.snapshot.extra = 'x'.repeat(16 * 1024 * 1024); },
    x => { for (let p = x.snapshot, i = 0; i < 80; i++) p = p.extra = {}; },
    x => { x.snapshot.engine.config.startingStack = Number.MAX_SAFE_INTEGER; },
    x => { x.snapshot.pendingDeskSettings = { maxSeats: 500, allowCoach: true }; },
    x => { x.snapshot.engine.phase = 'river'; x.snapshot.engine.allInRunout = true; },
    x => { x.snapshot.turnTimeLimitMs = 2 ** 32; },
    x => Object.defineProperty(x.snapshot, 'newKey', { get() { getterRan = true; return 'bad'; }, enumerable: true })
  ];
  for (const mutate of mutations) {
    const data = structuredClone(saved);
    mutate(data);
    assert.throws(() => RoomServer.fromSave(data, launch), /存档/);
  }
  assert.equal(getterRan, false);
  assert.equal({}.contaminated, undefined);
  await h.close();
});
