'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { CLIENT_MSG: C, SERVER_MSG: S, CLUB_LAYOUT: L, ERROR_CODES, PHASES } = require('../src/shared/protocol');

const launch = { host: '127.0.0.1', port: 0, disableLanDiscovery: true };
const json = value => JSON.parse(JSON.stringify(value));
const deck = [...'23456789TJQKA'].flatMap(rank => [...'shdc'].map(suit => rank + suit));
const sequence = ['As', 'Ad', 'Kc', 'Kd', '2h', '7c', '9s', 'Jd', '3c'];
const deckFactory = () => [...sequence, ...deck.filter(card => !sequence.includes(card))];

async function listen(t, room) {
  const info = await room.start();
  t.after(() => room.stop());
  return info;
}

async function socket(t, info) {
  const ws = new WebSocket(info.localUrl);
  const messages = [];
  ws.on('message', raw => messages.push(JSON.parse(raw)));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const send = (type, fields) => ws.send(JSON.stringify({ type, ...fields }));
  async function next(type, predicate = () => true, from = 0) {
    const signal = AbortSignal.timeout(4200);
    for (;;) {
      const msg = messages.slice(from).find(packet => packet.type === type && predicate(packet));
      if (msg) return msg;
      try { await once(ws, 'message', { signal }); } catch (error) {
        if (error.name !== 'AbortError') throw error;
        assert.fail(`Timed out waiting for ${type}; errors: ${messages.filter(m => m.type === S.ERROR).map(m => m.message).join(', ')}`);
      }
    }
  }
  async function close() { ws.close(); await once(ws, 'close'); }
  async function barrier() { const from = messages.length; send(C.PING); await next(S.PONG, undefined, from); }
  return { ws, messages, send, next, close, barrier };
}

async function join(t, info, uid, extra = {}) {
  const client = await socket(t, info);
  client.send(C.JOIN, { roomCode: info.roomCode, clientUid: uid, nickname: uid, ...extra });
  const welcome = await client.next(S.WELCOME);
  return { ...client, welcome };
}

async function rejectClaim(t, info, body) {
  const client = await socket(t, info);
  client.send(C.JOIN, { roomCode: info.roomCode, ...body });
  const error = await client.next(S.ERROR);
  assert.equal(error.code, ERROR_CODES.PLAYER_ID_IN_USE);
  assert.match(error.message, /凭据/);
  assert.equal(client.messages.some(m => m.type === S.WELCOME), false);
  await client.close();
}

const state = async (client, predicate, from) => (await client.next(S.STATE, msg => predicate(msg.view), from)).view;
const act = (client, handId, actionId, actionType, targetStreetBet) => client.send(C.ACTION, { handId, actionId, actionType, targetStreetBet });

async function cashRoom(t, options = {}) {
  const room = new RoomServer({ ...launch, walkEnabled: false, maxSeats: 2, allowCoach: false, deckFactory, ...options });
  const info = await listen(t, room);
  const host = await join(t, info, 'host-saves', { hostKey: info.hostKey, nickname: '青松', avatar: 'fox' });
  const guest = await join(t, info, 'guest-saves', { seatIndex: 1, nickname: '松风', avatar: 'bear' });
  return { room, info, host, guest };
}

async function startCash(host, guest) {
  host.send(C.START_HAND);
  const start = await state(host, view => view.handId === 1 && view.actingSeat === 0);
  act(host, 1, 'pre-save-call', 'call');
  const before = await state(guest, view => view.handId === 1 && view.actingSeat === 1);
  assert.equal(before.seats[1].streetBet, 20);
  assert.equal(before.seats[1].holeCards.length, 2);
  assert.equal(before.seats[0].holeCards, null);
  return { start, before };
}

test('disk JSON restores a live room paused with original authenticated seats, private cards and one 20→80 raise', async t => {
  const { room, info, host, guest } = await cashRoom(t, { turnTimeLimitMs: 15000 });
  const { before } = await startCash(host, guest);
  const oldTimer = room.turnTimer;
  const oldDeadline = room.turnDeadlineMs;
  assert.ok(oldTimer && oldDeadline);
  const checkpoint = room.exportSave('host-saves');
  assert.equal(room.turnTimer, oldTimer);
  assert.equal(room.turnDeadlineMs, oldDeadline);
  assert.deepEqual(checkpoint.owner, {
    clientUid: 'host-saves', nickname: '青松', avatar: 'fox', playerToken: host.welcome.playerToken
  });
  assert.deepEqual(checkpoint.summary, {
    game: 'poker', floorNumber: 1, floorCount: 1, phase: PHASES.PREFLOP,
    roomCode: info.roomCode, playerCount: 2, floors: [{ number: 1, game: 'poker' }]
  });
  assert.equal(checkpoint.version, 1);
  assert.ok(checkpoint.savedAt <= Date.now());
  assert.equal(checkpoint.snapshot.pausedRemainingMs, oldDeadline - checkpoint.savedAt);
  assert.ok(checkpoint.snapshot.engine.processedActionIds.includes('pre-save-call'));
  assert.equal(JSON.stringify(checkpoint).includes('"ws"'), false);
  assert.equal(JSON.stringify(checkpoint).includes(info.hostKey), false);
  const encoded = json(checkpoint);
  checkpoint.snapshot.engine.seats[1].stack = 1;
  assert.equal(room.engine.seats[1].stack, before.seats[1].stack);
  await room.stop();

  const resumed = RoomServer.fromSave(encoded, { ...launch, roomId: info.roomId, hostKey: info.hostKey, snapshot: {} });
  assert.equal(resumed.getInfo(), null);
  assert.equal(resumed.engine.seats[0].connected, false);
  assert.equal(resumed.engine.seats[1].connected, false);
  assert.equal(resumed.paused, true);
  assert.equal(resumed.turnTimer, null);
  assert.deepEqual(resumed.engine.deck, encoded.snapshot.engine.deck);
  assert.equal(resumed.engine.deckPos, encoded.snapshot.engine.deckPos);
  const reopened = await listen(t, resumed);
  assert.equal(reopened.roomCode, info.roomCode);
  assert.notEqual(reopened.roomId, info.roomId);
  assert.notEqual(reopened.hostKey, info.hostKey);
  assert.equal(resumed.offlineTimers.size, 0);

  await rejectClaim(t, reopened, { clientUid: 'guest-saves' });
  await rejectClaim(t, reopened, { clientUid: 'guest-saves', playerToken: host.welcome.playerToken });
  await rejectClaim(t, reopened, { clientUid: 'imposter', playerToken: guest.welcome.playerToken });
  await rejectClaim(t, reopened, { playerToken: host.welcome.playerToken });
  await rejectClaim(t, reopened, { clientUid: 'host-saves', hostKey: reopened.hostKey });

  const spectator = await join(t, reopened, 'unauthenticated-new', { chooseSeat: true });
  assert.equal(spectator.welcome.seatIndex, null);
  const masked = await state(spectator, view => view.handId === 1);
  assert.deepEqual(masked.seats.map(seat => seat.holeCards), [null, null]);
  assert.equal(spectator.messages.some(m => m.type === S.HOST_HANDOFF), false);
  for (const message of spectator.messages) {
    assert.equal(JSON.stringify(message).includes(guest.welcome.playerToken), false);
    assert.equal(Object.hasOwn(message, 'snapshot'), false);
  }
  assert.equal(resumed._currentHost().clientUid, 'host-saves');

  const restoredHost = await join(t, reopened, 'host-saves', {
    hostKey: reopened.hostKey, playerToken: host.welcome.playerToken, nickname: '旧名', avatar: 'rabbit'
  });
  assert.equal(restoredHost.welcome.isHost, true);
  assert.equal(restoredHost.welcome.seatIndex, 0);
  restoredHost.send(C.SET_PAUSED, { paused: false });
  assert.match((await restoredHost.next(S.ERROR)).message, /等待存档中的玩家/);
  assert.equal(resumed.paused, true);

  const restoredGuest = await join(t, reopened, 'guest-saves', { playerToken: guest.welcome.playerToken, nickname: '不覆盖' });
  const paused = await state(restoredGuest, view => view.handId === 1 && view.paused);
  assert.equal(restoredGuest.welcome.playerToken, guest.welcome.playerToken);
  assert.equal(restoredGuest.welcome.seatIndex, 1);
  assert.equal(paused.actingSeat, before.actingSeat);
  assert.equal(paused.turnDeadlineMs, null);
  assert.deepEqual(paused.legalActions, before.legalActions);
  assert.equal(paused.pot, before.pot);
  assert.equal(paused.seats[0].holeCards, null);
  assert.equal(paused.seats[0].nickname, '青松');
  assert.equal(paused.seats[0].avatar, 'fox');
  assert.deepEqual(paused.seats[1], before.seats[1]);
  assert.deepEqual(paused.actionLog, before.actionLog);
  act(restoredGuest, 1, 'denied-while-paused', 'raise', 80);
  assert.match((await restoredGuest.next(S.ERROR)).message, /暂停/);
  assert.equal(resumed.engine.seats[1].stack, before.seats[1].stack);
  const from = Date.now();
  restoredHost.send(C.SET_PAUSED, { paused: false });
  const playable = await state(restoredGuest, view => view.handId === 1 && !view.paused && view.legalActions?.canRaise);
  assert.ok(playable.turnDeadlineMs >= from + encoded.snapshot.pausedRemainingMs);
  assert.ok(playable.turnDeadlineMs <= Date.now() + encoded.snapshot.pausedRemainingMs);
  act(restoredGuest, 1, 'saved-hand-raise', 'raise', 80);
  act(restoredGuest, 1, 'saved-hand-raise', 'raise', 80);
  const raised = await state(restoredHost, view => view.currentBet === 80);
  assert.equal(raised.seats[1].stack, before.seats[1].stack - 60);
  assert.equal(raised.seats[1].holeCards, null);
  await restoredGuest.barrier();
  assert.equal(resumed.engine.seats[1].stack, before.seats[1].stack - 60);
  assert.equal(resumed.engine.processedActionIds.has('pre-save-call'), true);
});

test('checkpoint creation rejects non-owner and transit, and validation rejects forged or corrupt files', async t => {
  const { room, host, guest } = await cashRoom(t);
  assert.throws(() => room.exportSave('guest-saves'), /房主/);
  assert.throws(() => room.exportSave('absent-uid'), /房主/);
  room.pendingHandoff = {};
  assert.throws(() => room.exportSave('host-saves'), /迁移或关闭/);
  room._clearHandoff();
  room.roomClosing = true;
  assert.throws(() => room.exportSave('host-saves'), /迁移或关闭/);
  room.roomClosing = false;
  const nextFloor = room.social.addFloor();
  const cabin = room.social.cabins[0];
  Object.assign(cabin, { phase:'moving', target:nextFloor.id });
  assert.throws(() => room.exportSave('host-saves'), /电梯/);
  Object.assign(cabin, { phase:'idle', target:null });
  const saved = room.exportSave('host-saves');
  for (const mutate of [
    x => { x.version = 50; }, x => { x.owner.clientUid = 'guest-saves'; },
    x => { x.owner.playerToken = guest.welcome.playerToken; }, x => { x.club.members = []; },
    x => { x.snapshot.players[1].playerToken = host.welcome.playerToken; },
    x => { x.snapshot.players[1].isHost = x.snapshot.engine.seats[1].isHost = true; },
    x => { x.snapshot.engine.seats.length = 2; x.snapshot.engine.seats[1] = null; },
    x => { x.snapshot.pausedTurn = { seatIndex: 1, handId: 99, phase: PHASES.RIVER }; },
    x => { x.snapshot.engine.deck = ['invalid']; },
    x => { x.summary.roomCode = 'WRONG1'; }, x => { x.summary.playerCount++; },
    x => { x.summary.floors[0].game = 'pool'; }, x => { x.summary.floors[0].number = 2; },
    x => { x.snapshot.departedPlayers = [['forger', { clientUid: 'forger', stack: 20 }]]; }
  ]) {
    const data = json(saved);
    mutate(data);
    assert.throws(() => RoomServer.fromSave(data, launch), /存档/);
  }
  await host.close();
  assert.throws(() => room.exportSave('host-saves'), /房主/);
});

test('unstarted practice setting does not deal automatically when saved clients and a 2D seat chooser reconnect', async t => {
  const room = new RoomServer({ ...launch, walkEnabled: false, autoStart: true, maxSeats: 2, allowCoach: false });
  const info = await listen(t, room);
  const host = await join(t, info, 'waiting-host', { hostKey: info.hostKey });
  const guest = await join(t, info, 'waiting-guest', { chooseSeat: true, nickname: '等候' });
  const saved = json(room.exportSave('waiting-host'));
  // A v0.53 v1 archive had none of the optional whole-room metadata.
  for (const key of ['roomCode', 'playerCount', 'floors']) delete saved.summary[key];
  await room.stop();
  const restored = RoomServer.fromSave(saved, launch);
  const reopened = await listen(t, restored);
  const h = await join(t, reopened, 'waiting-host', { playerToken: host.welcome.playerToken });
  const g = await join(t, reopened, 'waiting-guest', { playerToken: guest.welcome.playerToken, nickname: '不能覆盖' });
  assert.equal(g.welcome.seatIndex, null);
  assert.equal(g.welcome.playerToken, guest.welcome.playerToken);
  assert.equal((await g.next(S.FLOOR_STATE)).members.find(p => p.uid === 'waiting-guest').nickname, '等候');
  assert.equal(restored.paused, false);
  g.send(C.TAKE_SEAT, { seatIndex: 1 });
  await g.next(S.WELCOME, msg => msg.seatIndex === 1);
  await g.barrier();
  assert.equal(restored.engine.handId, 0);
  assert.equal(restored.turnTimer, null);
  h.send(C.START_HAND);
  await state(g, view => view.handId === 1 && view.phase === PHASES.PREFLOP);
});

test('SNG save keeps closed registration, while legacy saves default to open registration', async t => {
  const { room, host, guest } = await cashRoom(t, { mode: 'sng', maxSeats: 4, sng: { allowLateJoin: false } });
  host.send(C.START_HAND);
  await state(guest, view => view.sng.phase === 'running');
  const data = json(room.exportSave('host-saves'));
  assert.equal(data.snapshot.config.sng.allowLateJoin, false);
  assert.equal(data.snapshot.engine.config.sng.allowLateJoin, false);
  await room.stop();

  const restored = RoomServer.fromSave(data, launch);
  const info = await listen(t, restored);
  const owner = await join(t, info, 'host-saves', { playerToken: host.welcome.playerToken });
  const frozen = await state(owner, view => view.paused);
  assert.equal(frozen.config.sng.allowLateJoin, false);
  assert.equal(frozen.canAddAI, false);
  const spectator = await join(t, info, 'new-saves', { seatIndex: 2 });
  assert.deepEqual((await state(spectator, view => view.paused)).joinSeats, []);
  spectator.send(C.TAKE_SEAT, { seatIndex: 2 });
  assert.equal((await spectator.next(S.ERROR)).code, ERROR_CODES.INVALID_SEAT);
  owner.send(C.ADD_AI, { seatIndex: 3 });
  assert.equal((await owner.next(S.ERROR)).code, ERROR_CODES.BAD_MESSAGE);
  const returned = await join(t, info, 'guest-saves', { playerToken: guest.welcome.playerToken });
  const privateState = await state(returned, view => view.viewerSeat === 1);
  assert.equal(privateState.seats[1].holeCards.length, 2);
  assert.equal(privateState.seats[0].holeCards, null);
  assert.equal(privateState.sng.rows.length, 2);

  delete data.snapshot.config.sng.allowLateJoin;
  delete data.snapshot.engine.config.sng.allowLateJoin;
  const legacy = RoomServer.fromSave(data, launch);
  t.after(() => legacy.stop());
  assert.equal(legacy.config.sng.allowLateJoin, true);
  assert.equal(legacy.engine.getSeatView(null).config.sng.allowLateJoin, true);
  assert.equal(legacy.canJoinSngSeat('new-saves', 2), true);
});

test('SNG restores its relative blind clock and AI persona, with no turn taken before continue', async t => {
  const room = new RoomServer({ ...launch, mode: 'sng', aiCount: 1, walkEnabled: false, aiDelayMs: 200, allowCoach: false, deckFactory });
  const info = await listen(t, room);
  const host = await join(t, info, 'sng-owner', { hostKey: info.hostKey });
  host.send(C.START_HAND);
  await state(host, view => view.handId === 1 && view.actingSeat === 0);
  room.sng.state.elapsedMs = 29_000;
  room.sng.resumedAt = Date.now() - 600;
  const saved = json(room.exportSave('sng-owner'));
  await room.stop();
  const restored = RoomServer.fromSave(saved, launch);
  const reopened = await listen(t, restored);
  const h = await join(t, reopened, 'sng-owner', { playerToken: host.welcome.playerToken });
  const first = await state(h, view => view.paused);
  assert.equal(first.sng.elapsedMs, saved.snapshot.sng.elapsedMs);
  assert.equal(restored.sngTimer, null);
  assert.equal(restored.aiTimer, null);
  assert.deepEqual(restored.engine.seats[1].aiPersona, saved.snapshot.engine.seats[1].aiPersona);
  await wait(250);
  assert.equal(restored.sng.elapsed(Date.now()), first.sng.elapsedMs);
  assert.equal(restored.engine.actingSeat, 0);
  h.send(C.SET_PAUSED, { paused: false });
  await state(h, view => !view.paused && view.actingSeat === 0);
  act(h, 1, 'live-sng-call', 'call');
  await state(h, view => view.actionLog.some(event => event.seatIndex === 1 && event.seq > first.actionLog.at(-1).seq));
  assert.ok(restored.sng.elapsed(Date.now()) > first.sng.elapsedMs);
});

test('a stepped all-in save resumes the same undealt board after the remaining reveal delay', async t => {
  const { room, host, guest } = await cashRoom(t, { startingStack: 200, allInRunoutDelayMs: 600 });
  host.send(C.START_HAND);
  await state(host, view => view.handId === 1 && view.actingSeat === 0);
  act(host, 1, 'runout-raise', 'raise', 200);
  await state(guest, view => view.actingSeat === 1 && view.currentBet === 200);
  act(guest, 1, 'runout-call', 'call');
  const before = await state(host, view => view.allInRunout && view.board.length === 0);
  const saved = json(room.exportSave('host-saves'));
  assert.ok(saved.snapshot.pausedRunoutMs > 0 && saved.snapshot.pausedRunoutMs <= 600);
  await room.stop();
  const restored = RoomServer.fromSave(saved, launch);
  const info = await listen(t, restored);
  assert.equal(restored.runoutTimer, null);
  assert.equal(restored.pausedRunoutMs, saved.snapshot.pausedRunoutMs);
  const h = await join(t, info, 'host-saves', { playerToken: host.welcome.playerToken });
  const g = await join(t, info, 'guest-saves', { playerToken: guest.welcome.playerToken });
  const frozen = await state(g, view => view.paused);
  assert.deepEqual(frozen.board, before.board);
  assert.equal(frozen.pot, before.pot);
  assert.equal(restored.runoutTimer, null);
  h.send(C.SET_PAUSED, { paused: false });
  await state(g, view => !view.paused && view.board.length === 0);
  const flop = await state(g, view => view.board.length === 3);
  assert.deepEqual(flop.board, saved.snapshot.engine.deck.slice(saved.snapshot.engine.deckPos, saved.snapshot.engine.deckPos + 3));
  assert.equal(flop.pot, before.pot);
});

test('an already-paid hand restores its settlement and relative cooldown without paying twice', async t => {
  const { room, host, guest } = await cashRoom(t, { handOverCooldownMs: 1500 });
  host.send(C.START_HAND);
  await state(host, view => view.handId === 1 && view.actingSeat === 0);
  act(host, 1, 'settle-before-save', 'fold');
  const settled = await state(guest, view => view.phase === PHASES.HAND_OVER);
  const saved = json(room.exportSave('host-saves'));
  assert.ok(saved.snapshot.pausedHandOverMs > 1000);
  await room.stop();
  const restored = RoomServer.fromSave(saved, launch);
  const info = await listen(t, restored);
  const h = await join(t, info, 'host-saves', { playerToken: host.welcome.playerToken });
  const g = await join(t, info, 'guest-saves', { playerToken: guest.welcome.playerToken });
  const frozen = await state(g, view => view.phase === PHASES.HAND_OVER && view.paused);
  assert.equal(frozen.nextHandRemainingMs, saved.snapshot.pausedHandOverMs);
  assert.deepEqual(frozen.settlement, settled.settlement);
  assert.deepEqual(frozen.seats.map(s => s.stack), settled.seats.map(s => s.stack));
  assert.equal(restored.handOverTimer, null);
  h.send(C.SET_PAUSED, { paused: false });
  await state(g, view => view.phase === PHASES.HAND_OVER && !view.paused);
  assert.deepEqual(restored.engine.seats.map(s => s.stack), settled.seats.map(s => s.stack));
});


function placeWalker(room, floorId, uid, x, z) {
  const actor = [...room.social.world(floorId).actors.values()].find(p => p.clientUid === uid);
  assert.ok(actor);
  Object.assign(actor, { x, z, y: 0, dx: 0, dz: 0, expires: 0 });
  return actor;
}

async function rideFloor(room, player, from, to) {
  const uid = player.welcome.clientUid;
  const lift = 0, mark = player.messages.length;
  const atFloor = state => state.here && state.phase === 'open';
  if (!atFloor(room.social.floors.get(from).lifts[lift])) {
    placeWalker(room, from, uid, L.liftCalls[lift], L.doorZ - 1);
    player.send(C.WORLD_INTERACT, { floorId: from, liftCall: lift });
    await player.next(S.WALK_STATE, m => m.floor === from && atFloor(m.lifts[lift]), mark);
  }
  placeWalker(room, from, uid, L.lifts[lift] + L.keypadOffset - .35, L.doorZ + L.keypadDepth - 1.6);
  player.send(C.LIFT_SELECT, { floorId: from, floor: to, lift });
  await player.next(S.LIFT_RIDE, m => m.phase === 'arrived' && m.to === to, mark);
}

test('a cue carried back to the base poker floor cannot claim a chair before or after a save', async t => {
  const liftTimes = { open: 10, close: 10, travel: 20 };
  const room = new RoomServer({ ...launch, startGame: 'poker', walkEnabled: true, liftTimes });
  const info = await listen(t, room);
  const host = await join(t, info, 'cue-host', { hostKey: info.hostKey, walk: true });
  const pool = room.social.addFloor(null, 'pool');
  const uid = host.welcome.clientUid;
  const place = (service, id, x, z) => placeWalker(service, id, uid, x, z);
  const ride = rideFloor;
  function chair(service) {
    const { x, z } = service.walk.seats[0];
    const length = 1 + 1.72 / Math.hypot(x, z);
    place(service, 1, x * length, z * length);
  }
  async function rejectChair(service, player) {
    chair(service);
    const mark = player.messages.length;
    service.walk.send();
    const walking = await player.next(S.WALK_STATE, m => m.floor === 1 &&
      m.players.some(p => p.clientUid === uid && p.poolCue), mark);
    assert.equal(walking.nearSeat, null);
    player.send(C.TAKE_SEAT, { floorId: 1, seatIndex: 0 });
    const error = await player.next(S.ERROR, m => m.code === ERROR_CODES.INVALID_SEAT, mark);
    assert.match(error.message, /还球杆/);
    assert.equal(service.players.size, 0);
    assert.equal(service.hasPoolCue(uid), true);
  }
  await host.next(S.WALK_STATE, m => m.floor === 1);
  await ride(room, host, 1, pool.id);
  place(room, pool.id, L.poolCueRack.x - .7, L.poolCueRack.z + 1.1);
  host.send(C.WORLD_INTERACT, { floorId: pool.id, poolCue: true });
  await host.next(S.FLOOR_STATE, m => m.floor === pool.id && m.holdingCue);
  assert.equal(pool.table.phase, 'waiting');
  await ride(room, host, pool.id, 1);
  await rejectChair(room, host);
  const saved = json(room.exportSave(uid));
  assert.deepEqual(saved.summary.floors, [{ number: 1, game: 'poker' }, { number: 2, game: 'pool' }]);
  await room.stop();

  const reopened = RoomServer.fromSave(saved, { ...launch, liftTimes });
  const restarted = await listen(t, reopened);
  const restored = await join(t, restarted, uid, { playerToken: host.welcome.playerToken });
  await restored.next(S.FLOOR_STATE, m => m.floor === 1 && m.holdingCue && m.cueFloor === pool.id);
  await rejectChair(reopened, restored);
  await ride(reopened, restored, 1, pool.id);
  place(reopened, pool.id, L.poolCueRack.x - .7, L.poolCueRack.z + 1.1);
  const mark = restored.messages.length;
  restored.send(C.WORLD_INTERACT, { floorId: pool.id, poolCue: false });
  await restored.next(S.FLOOR_STATE, m => m.floor === pool.id && !m.holdingCue, mark);
  await ride(reopened, restored, pool.id, 1);
  chair(reopened);
  restored.send(C.TAKE_SEAT, { floorId: 1, seatIndex: 0 });
  assert.equal((await restored.next(S.WELCOME, m => m.seatIndex === 0, mark)).playerToken, host.welcome.playerToken);
});


test('base poker gifts stay on their floor and a peek is scoped to its actual requester', async t => {
  const room = new RoomServer({ ...launch, startGame: 'poker', walkEnabled: true, maxSeats: 2,
    allowCoach: false, deckFactory, liftTimes: { open: 10, close: 10, travel: 20 } });
  const info = await listen(t, room);
  const host = await join(t, info, 'gift-host', { hostKey: info.hostKey, walk: true });
  const guest = await join(t, info, 'gift-guest', { walk: true });
  const observer = await join(t, info, 'peek-requester', { walk: true });
  const otherFloor = await join(t, info, 'another-floor', { walk: true });
  const upstairs = room.social.addFloor(null, 'riichi');
  await otherFloor.next(S.WALK_STATE, m => m.floor === 1);
  await rideFloor(room, otherFloor, 1, upstairs.id);

  async function seat(client, index) {
    const chair = room.walk.seats[index], r = 1 + 1.72 / Math.hypot(chair.x, chair.z);
    placeWalker(room, 1, client.welcome.clientUid, chair.x * r, chair.z * r);
    client.send(C.TAKE_SEAT, { floorId: 1, seatIndex: index });
    await client.next(S.WELCOME, m => m.seatIndex === index);
  }
  await seat(host, 0);
  await seat(guest, 1);
  host.send(C.START_HAND, { floorId: 1 });
  const live = await state(host, view => view.handId === 1 && view.phase === PHASES.PREFLOP);
  await state(observer, view => view.handId === live.handId);
  host.send(C.SEND_GIFT, { floorId: upstairs.id, toSeat: 1, giftType: 'rose' });
  await host.barrier();
  assert.equal(host.messages.some(m => m.type === S.GIFT_EVENT), false);
  host.send(C.SEND_GIFT, { floorId: 1, toSeat: 1, giftType: 'rose' });
  const deliveries = await Promise.all([host, guest, observer].map(client => client.next(S.GIFT_EVENT)));
  for (const packet of deliveries) {
    assert.deepEqual(packet, deliveries[0]);
    assert.equal(packet.fromSeat, 0);
    assert.equal(packet.toSeat, 1);
  }
  await otherFloor.barrier();
  assert.equal(otherFloor.messages.some(m => m.type === S.GIFT_EVENT), false);

  const chair = room.walk.seats[0], r = 1 + 1.72 / Math.hypot(chair.x, chair.z);
  placeWalker(room, 1, observer.welcome.clientUid, chair.x * r, chair.z * r);
  room.walk.send();
  await observer.next(S.WALK_STATE, m => m.nearPeekSeat === 0);
  observer.send(C.PEEK_CARDS, { floorId: upstairs.id, handId: live.handId, seatIndex: 0 });
  await observer.barrier();
  assert.equal(observer.messages.some(m => m.type === S.PEEK_CARDS), false);
  observer.send(C.PEEK_CARDS, { floorId: 1, handId: live.handId, seatIndex: 0 });
  assert.deepEqual(await observer.next(S.PEEK_CARDS), {
    type: S.PEEK_CARDS, handId: live.handId, seatIndex: 0, cards: live.seats[0].holeCards
  });
  otherFloor.send(C.PEEK_CARDS, { floorId: 1, handId: live.handId, seatIndex: 0 });
  await Promise.all([host, guest, otherFloor].map(client => client.barrier()));
  for (const client of [host, guest, otherFloor]) assert.equal(client.messages.some(m => m.type === S.PEEK_CARDS), false);
});


test('room and lobby deletion require confirmation; cancel leaves the slot and a confirmed deletion stays cleared on reopen', async () => {
  const { readFileSync } = require('node:fs');
  const vm = require('node:vm');
  const { setImmediate: render } = require('node:timers/promises');
  const nodes = new Map();
  const document = {};
  class Element {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = [];
      this.dataset = {};
      this.events = {};
      this.hidden = this.disabled = this.open = false;
      this.classList = { toggle() {}, remove() {} };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    querySelectorAll(selector) {
      return this.children.flatMap(child => [...(child.tagName === selector ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    focus() { document.activeElement = this; }
    click() { if (!this.disabled) this.onclick?.(); }
    addEventListener(name, fn) { this.events[name] = fn; }
    close() { this.open = false; this.events.close?.(); }
    showModal() { this.open = true; }
  }
  function node(id, tag = 'div') {
    const element = new Element(tag);
    nodes.set(id, element);
    return element;
  }
  const dialog = node('room-settings');
  const panel = node('room-saves'), slots = node('save-slots');
  const confirm = node('save-confirm'), cancel = node('save-confirm-cancel', 'button'), apply = node('save-confirm-apply', 'button');
  const question = node('save-question');
  const status = node('save-status');
  const lobbyButton = node('lobby-saves', 'button');
  node('close-room', 'button');node('room-title');
  confirm.append(cancel, apply);panel.append(slots, confirm);
  document.getElementById = id => nodes.get(id);
  document.createElement = tag => new Element(tag);
  document.querySelectorAll = () => [lobbyButton];
  const deleted = [];
  let contents = [1, 2, 3].map(slot => ({ slot, empty: slot === 3,
    ...(slot===3?{}:{savedAt:2,summary:{game:'poker',floorCount:1,floorNumber:1}}) }));
  const window = { holdlab: {
    listRoomSaves: async () => contents,
    async deleteRoomSave(credentials) {
      deleted.push(credentials);
      contents = contents.map(row => row.slot === credentials.slot ? { slot: row.slot, empty: true } : row);
      return contents;
    }
  } };
  vm.runInNewContext(readFileSync(require.resolve('../src/client/roomSaves'), 'utf8'), { document, window });
  const controller = window.createRoomSaves(lobby => ({ ownerUid: 'local-host', ...(lobby?{}:{roomId:'active-room'}) }),
    () => assert.fail('deleting a checkpoint must not restore or close the live room'));
  const deleteButton = slot => slots.querySelectorAll('button').find(button => button.dataset.deleteSlot === slot);
  const loadButton = slot => slots.querySelectorAll('button').find(button => button.dataset.loadSlot === slot);

  dialog.showModal();controller.open(false);await render();
  assert.equal(deleteButton(3).disabled,true);
  deleteButton(3).click();assert.equal(confirm.hidden,true);
  const roomDelete = deleteButton(1);
  roomDelete.click();
  assert.equal(confirm.hidden,false);
  assert.match(question.textContent,/删除存档 1/);
  assert.equal(document.activeElement,cancel);
  assert.equal(deleted.length,0);
  cancel.click();apply.click();await render();
  assert.equal(document.activeElement,roomDelete);
  assert.equal(confirm.hidden,true);
  assert.equal(deleted.length,0);
  roomDelete.click();apply.click();await render();
  assert.deepEqual({ ...deleted[0] },{ ownerUid:'local-host',roomId:'active-room',slot:1 });
  assert.equal(status.textContent,'已删除存档 1');
  assert.equal(deleteButton(1).disabled,true);
  assert.equal(loadButton(1).disabled,true);
  assert.equal(dialog.open,true);

  dialog.close();lobbyButton.click();await render();
  assert.equal(deleteButton(1).disabled,true);
  deleteButton(2).click();
  assert.equal(confirm.hidden,false);
  assert.equal(deleted.length,1);
  apply.click();await render();
  assert.deepEqual({ ...deleted[1] },{ ownerUid:'local-host',slot:2 });
  dialog.close();lobbyButton.click();await render();
  assert.equal(loadButton(2).disabled,true);
  assert.equal(deleteButton(2).disabled,true);
});
