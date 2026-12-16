'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { CLIENT_MSG: C, SERVER_MSG: S, CLUB_LAYOUT: L, ERROR_CODES, PHASES } = require('../src/shared/protocol');

async function openRoom(t, options = {}) {
  const room = new RoomServer({ host: '127.0.0.1', port: 0, disableLanDiscovery: true,
    allowCoach: false, walkEnabled: true, ...options });
  const info = await room.start();
  t.after(() => room.stop());
  return { room, info };
}

async function connect(t, info, uid, auth = {}) {
  const ws = new WebSocket(info.localUrl);
  const history = [];
  ws.on('message', raw => history.push(JSON.parse(raw)));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const send = (type, fields) => ws.send(JSON.stringify({ type, ...fields }));
  async function next(type, match = () => true, from = 0) {
    const signal = AbortSignal.timeout(3500);
    for (;;) {
      const packet = history.slice(from).find(m => m.type === type && match(m));
      if (packet) return packet;
      try { await once(ws, 'message', { signal }); } catch (err) {
        if (err.name !== 'AbortError') throw err;
        const errors = history.slice(from).filter(m => m.type === S.ERROR).map(m => m.message);
        assert.fail(`Timed out waiting for ${type} for ${uid ?? 'not joined'}; server errors: ${errors.join(', ')}`);
      }
    }
  }
  async function barrier() {
    const from = history.length;
    send(C.PING);
    await next(S.PONG, undefined, from);
  }
  async function close() {
    ws.close();
    await once(ws, 'close');
  }
  if (uid) send(C.JOIN, { roomCode: info.roomCode, clientUid: uid, nickname: uid, walk: true, ...auth });
  const welcome = uid ? await next(S.WELCOME) : null;
  return { uid, welcome, history, send, next, barrier, close };
}

const roster = (msg, uid) => msg.members.find(member => member.uid === uid);
const walker = (msg, uid) => msg.players.find(player => player.clientUid === uid);
const actorAt = (room, floorId, uid) => [...room.social.world(floorId).actors.values()].find(p => p.clientUid === uid);
const position = ({ x, y, z, yaw }) => ({ x, y, z, yaw });
function place(room, floorId, client, x, z) {
  const actor = actorAt(room, floorId, client.uid);
  assert.ok(actor, `${client.uid} has a real walker on floor ${floorId}`);
  Object.assign(actor, { x, z, y: 0, dx: 0, dz: 0, expires: 0 });
  return actor;
}

async function ride(room, captain, riders, destination, onBoard = async () => {}) {
  const putInCabin = (client, x, z) => place(room, 1, client, x, z);
  putInCabin(captain, L.liftCalls[0], L.doorZ - 1);
  captain.send(C.WORLD_INTERACT, { floorId: 1, liftCall: 0 });
  await captain.next(S.WALK_STATE, msg => msg.lifts?.[0].phase === 'open');
  putInCabin(captain, L.lifts[0] + L.keypadOffset - .35, L.doorZ + L.keypadDepth - 1.6);
  for (const peer of riders) putInCabin(peer, L.lifts[0] - .65, L.cabinCenter);
  captain.send(C.LIFT_SELECT, { floorId: 1, lift: 0, floor: destination });
  await captain.next(S.LIFT_RIDE, msg => msg.phase === 'closing');
  await onBoard();
  await Promise.all([captain, ...riders].map(client => client.next(S.LIFT_RIDE,
    msg => msg.phase === 'arrived' && msg.to === destination)));
}

async function rename(client, nickname, floorId) {
  const from = client.history.length;
  client.send(C.SET_NICKNAME, { nickname, floorId });
  assert.deepEqual(await client.next(S.NICKNAME_UPDATED, undefined, from),
    { type: S.NICKNAME_UPDATED, nickname: nickname.trim() });
}

async function reject(client, fields, code = ERROR_CODES.BAD_MESSAGE) {
  const from = client.history.length;
  client.send(C.SET_NICKNAME, fields);
  const error = await client.next(S.ERROR, msg => msg.request === C.SET_NICKNAME, from);
  assert.equal(error.code, code);
  assert.notEqual(error.message, '');
  assert.equal(client.history.slice(from).some(msg => msg.type === S.NICKNAME_UPDATED), false);
}

function closeToChair(room, floorId, client, index) {
  const { x, z } = room.social.world(floorId).seats[index];
  const scale = 1 + 1.72 / Math.hypot(x, z);
  place(room, floorId, client, x * scale, z * scale);
  client.send(C.WORLD_INTERACT, { floorId });
}

const versions = ({ roundId, revision }) => ({ roundId, revision });

// Position fixtures move only the server-side existing actor; every join, lift,
// seat, nickname, game action and reconnect goes through a real WebSocket.
test('nickname is self-only, updates the existing walker and roster, and survives stale reconnect preferences', async t => {
  const { room, info } = await openRoom(t, { liftTimes: { open: 10, close: 300, travel: 40 } });
  const peer = await connect(t, info, 'observer', { hostKey: info.hostKey });
  const host = await connect(t, info, 'walker');
  const outsider = await connect(t, info);
  await Promise.all([host.next(S.WALK_STATE), peer.next(S.WALK_STATE)]);
  const actor = place(room, 1, host, 2, 7.4);
  const before = position(actor);
  const target = room.social.addFloor();
  const profile = room.walkProfiles.get(host.uid);

  await reject(outsider, { nickname: '无权改名', floorId: 1 }, ERROR_CODES.NOT_JOINED);
  for (const fields of [
    { nickname: '' }, { nickname: '   ' }, { nickname: 123 }, { nickname: 'a'.repeat(17) },
    { nickname: '尾部换行\n' }, { nickname: '有\x00控制符' }, { nickname: '坏\u202e方向' },
    { nickname: '半个\ud83d代理对' }, { nickname: '\u200b' }, { nickname: '\u200d' },
    { nickname: '错误楼层', floorId: target.id },
    { nickname: '替对手改名', uid: peer.uid }, { nickname: '替座位改名', seatIndex: 0 }
  ]) await reject(host, fields);
  assert.equal(actor.nickname, host.uid);
  assert.equal(profile.nickname, host.uid);
  assert.equal(room.walkProfiles.get(peer.uid).nickname, peer.uid);

  room._beginHandoff(room.walkProfiles.get(peer.uid));
  try { await reject(host, { nickname: '迁移时不允许' }); } finally { room._clearHandoff(); }
  host.send(C.VOICE_PRESENCE, { floorId: 1, enabled: true });
  await peer.next(S.FLOOR_STATE, msg => roster(msg, host.uid)?.micOn);
  const peerMark = peer.history.length;
  const hostMark = host.history.length;
  await rename(host, '  松风  ');
  const visible = await peer.next(S.WALK_STATE, msg => walker(msg, host.uid)?.nickname === '松风', peerMark);
  assert.deepEqual(position(walker(visible, host.uid)), before);
  const member = roster(await peer.next(S.FLOOR_STATE, msg => roster(msg, host.uid)?.nickname === '松风', peerMark), host.uid);
  assert.deepEqual(member, { uid: host.uid, nickname: '松风', floor: 1, micOn: true, seat: null });
  assert.equal(actorAt(room, 1, host.uid), actor);
  assert.equal(room.walkProfiles.get(host.uid), profile);
  assert.equal(profile.playerToken, host.welcome.playerToken);
  await Promise.all([host.barrier(), peer.barrier()]);
  assert.equal(peer.history.slice(peerMark).some(msg => msg.type === S.NICKNAME_UPDATED), false);
  assert.equal(host.history.slice(hostMark).some(msg => msg.type === S.WELCOME), false);

  await ride(room, host, [], target.id, () => reject(host, { nickname: '乘梯不允许', floorId: 1 }));
  assert.equal(actorAt(room, target.id, host.uid)?.nickname, '松风');
  await reject(host, { nickname: '旧楼层不允许', floorId: 1 });
  await rename(host, '竹影', target.id);
  assert.equal([...target.walkers.values()].find(p => p.clientUid === host.uid).nickname, '竹影');
  await host.close();
  const resumed = await connect(t, info, host.uid, { playerToken: host.welcome.playerToken });
  assert.equal(resumed.welcome.playerToken, host.welcome.playerToken);
  assert.equal(resumed.welcome.reconnected, true);
  await resumed.next(S.FLOOR_STATE, msg => msg.floor === target.id && roster(msg, host.uid)?.nickname === '竹影');
  await resumed.next(S.WALK_STATE, msg => msg.floor === target.id && walker(msg, host.uid)?.nickname === '竹影');
});

test('first-floor SNG rename refreshes private poker views without acting, resetting the clock, or editing history', async t => {
  const { room, info } = await openRoom(t, { mode: 'sng', walkEnabled: false, maxSeats: 2, turnTimeLimitMs: 15000 });
  const host = await connect(t, info, 'base-host', { hostKey: info.hostKey });
  const guest = await connect(t, info, 'base-guest', { seatIndex: 1 });
  host.send(C.START_HAND);
  const h0 = (await host.next(S.STATE, msg => msg.view.handId === 1)).view;
  const g0 = (await guest.next(S.STATE, msg => msg.view.handId === 1)).view;
  const acting = h0.actingSeat === host.welcome.seatIndex ? host : guest;
  const view = acting === host ? h0 : g0;
  const other = acting === host ? guest : host;
  const turnTimer = room.turnTimer;
  const sngTimer = room.sngTimer;
  assert.ok(turnTimer);
  const from = other.history.length;
  const ownFrom = acting.history.length;
  await rename(acting, '远山', 1);
  const seat = view.actingSeat;
  const renamed = msg => msg.view.seats[seat]?.nickname === '远山';
  const own = (await acting.next(S.STATE, renamed, ownFrom)).view;
  const publicView = (await other.next(S.STATE, renamed, from)).view;
  assert.equal(own.actingSeat, seat);
  assert.equal(own.turnDeadlineMs, view.turnDeadlineMs);
  assert.deepEqual(own.legalActions, view.legalActions);
  assert.deepEqual(own.actionLog, view.actionLog);
  assert.deepEqual(own.seats[seat], { ...view.seats[seat], nickname: '远山' });
  assert.equal(own.pot, view.pot);
  assert.equal(publicView.seats[seat].holeCards, null);
  assert.equal(own.sng.rows.find(row => row.seatIndex === seat).nickname, '远山');
  assert.equal(room.turnTimer, turnTimer);
  assert.equal(room.sngTimer, sngTimer);
  assert.equal(room.players.get(seat).playerToken, acting.welcome.playerToken);
  acting.send(C.ACTION, { handId: view.handId, actionId: 'rename-first-floor-fold', actionType: 'fold' });
  await other.next(S.STATE, msg => msg.view.phase === PHASES.HAND_OVER);
  await acting.close();
  const resumed = await connect(t, info, acting.uid, { playerToken: acting.welcome.playerToken });
  assert.equal(resumed.welcome.seatIndex, seat);
  assert.equal(resumed.welcome.playerToken, acting.welcome.playerToken);
  await resumed.next(S.STATE, renamed);
});

test('upstairs Texas hold’em keeps seat, timer and version; a raise after rename still costs exactly 60', async t => {
  const { room, info } = await openRoom(t, { liftTimes: { open: 10, close: 10, travel: 20 } });
  const host = await connect(t, info, 'up-host', { hostKey: info.hostKey });
  const guest = await connect(t, info, 'up-guest');
  const downstairs = await connect(t, info, 'downstairs');
  await Promise.all([host.next(S.WALK_STATE), guest.next(S.WALK_STATE), downstairs.next(S.WALK_STATE)]);
  const floor = room.social.addFloor(null, 'poker');
  const floorId = floor.id;
  await ride(room, host, [guest], floorId);
  const visitorSeat = floor.table.config.maxSeats - 1;
  closeToChair(room, floorId, host, 0);
  await host.next(S.STATE, m => m.floorId === floorId && m.view.viewerSeat === 0);
  closeToChair(room, floorId, guest, visitorSeat);
  await guest.next(S.STATE, m => m.floorId === floorId && m.view.viewerSeat === visitorSeat);
  host.send(C.SET_TURN_TIME_LIMIT, { floorId, turnTimeLimitSec: 30 });
  host.send(C.START_HAND, { floorId });
  const { view: start } = await host.next(S.STATE, m => m.floorId === floorId && m.view.actingSeat === 0);
  host.send(C.ACTION, { floorId, handId: start.handId, actionType: 'call', actionId: 'before-rename' });
  const { view: before } = await guest.next(S.STATE, m => m.floorId === floorId && m.view.actingSeat === visitorSeat);
  assert.equal(before.seats[visitorSeat].streetBet, 20);
  assert.ok(floor.table.timer);
  const timer = floor.table.timer;
  const guestMark = guest.history.length;
  const hostMark = host.history.length;
  const downstairsMark = downstairs.history.length;
  await rename(guest, '青岚', floorId);
  const renamed = m => m.floorId === floorId && m.view.seats[visitorSeat]?.nickname === '青岚';
  const { view: own } = await guest.next(S.STATE, renamed, guestMark);
  const { view: other } = await host.next(S.STATE, renamed, hostMark);
  assert.equal(own.actingSeat, visitorSeat);
  assert.equal(own.turnDeadlineMs, before.turnDeadlineMs);
  assert.deepEqual(own.legalActions, before.legalActions);
  assert.deepEqual(own.actionLog, before.actionLog);
  assert.deepEqual(own.seats[visitorSeat], { ...before.seats[visitorSeat], nickname: '青岚' });
  assert.equal(other.seats[visitorSeat].holeCards, null);
  assert.equal(floor.table.timer, timer);
  await downstairs.next(S.FLOOR_STATE, m => roster(m, guest.uid)?.nickname === '青岚', downstairsMark);
  await downstairs.barrier();
  assert.equal(downstairs.history.slice(downstairsMark).some(m => m.type === S.STATE && m.floorId === floorId), false);

  const raise = { floorId, handId: before.handId, actionType: 'raise', actionId: 'after-rename', targetStreetBet: 80 };
  guest.send(C.ACTION, raise);
  const { view: raised } = await host.next(S.STATE, m => renamed(m) && m.view.currentBet === 80);
  const expectedStack = before.seats[visitorSeat].stack - 60;
  assert.equal(raised.seats[visitorSeat].stack, expectedStack);
  await guest.close();
  const resumed = await connect(t, info, guest.uid, { playerToken: guest.welcome.playerToken });
  const { view: rejoined } = await resumed.next(S.STATE, m => renamed(m) && m.view.viewerSeat === visitorSeat);
  assert.deepEqual(rejoined.seats[visitorSeat].holeCards, before.seats[visitorSeat].holeCards);
  assert.equal(rejoined.seats[visitorSeat].stack, expectedStack);
  resumed.send(C.ACTION, raise);
  await resumed.barrier();
  assert.equal(floor.table.engine.seats[visitorSeat].stack, expectedStack);
});

for (const startGame of ['riichi', 'shanghai']) {
  test(`${startGame} rename preserves playing and paused reserved seats, hand privacy and legal discard`, async t => {
    const { room, info } = await openRoom(t, { startGame, mahjongDelayMs: 25,
      mahjongConfig: { ai: 3, clock: 'off', red: true, open: true } });
    const host = await connect(t, info, `${startGame}-host`, { hostKey: info.hostKey });
    const peer = await connect(t, info, `${startGame}-observer`);
    const floorId = 1;
    await Promise.all([host.next(S.WALK_STATE), peer.next(S.WALK_STATE)]);
    const sit = () => { place(room, floorId, host, 0, 4.94); host.send(C.WORLD_INTERACT, { floorId }); };
    sit();
    const seated = await host.next(S.MAHJONG_STATE, m => m.selfSeat === 0);
    host.send(C.MAHJONG_ACTION, { floorId, ...versions(seated), action: 'start' });
    const active = await host.next(S.MAHJONG_STATE, m => m.hand.length === 14 && m.choices.some(c => c.action === 'discard'));
    const afterRename = host.history.length;
    await rename(host, '和风', floorId);
    const named = m => m.seats[0].name === '和风';
    const own = await host.next(S.MAHJONG_STATE, named, afterRename);
    const masked = await peer.next(S.MAHJONG_STATE, named);
    assert.deepEqual(versions(own), versions(active));
    assert.deepEqual(own.seats[0], { ...active.seats[0], name: '和风' });
    assert.deepEqual(own.hand, active.hand);
    assert.deepEqual(own.choices, active.choices);
    assert.equal(own.turn, active.turn);
    assert.deepEqual([masked.hand, masked.choices], [[], []]);
    assert.ok(masked.seats.every(seat => !Object.hasOwn(seat, 'hand')));
    const discard = active.choices.find(c => c.action === 'discard');
    host.send(C.MAHJONG_ACTION, { floorId, ...versions(active), ...discard });
    await peer.next(S.MAHJONG_STATE, m => named(m) && (m.seats[0].riverSlots ?? m.seats[0].river).length === 1);

    host.send(C.MAHJONG_SEAT, { floorId, stand: true, pauseFirst: true });
    const away = await host.next(S.MAHJONG_STATE, m => m.paused && m.selfSeat === -1 && m.reserved);
    await rename(host, '海棠', floorId);
    const reserved = await peer.next(S.MAHJONG_STATE, m => m.paused && m.seats[0].name === '海棠');
    assert.equal(reserved.seats[0].away, true);
    assert.deepEqual(versions(reserved), versions(away));
    sit();
    const returned = await host.next(S.MAHJONG_STATE, m => m.paused && m.selfSeat === 0 && m.seats[0].name === '海棠');
    assert.equal(returned.seats[0].uid, host.uid);
    assert.equal(returned.seats[0].away, false);
    assert.deepEqual(versions(returned), versions(away));
    host.send(C.MAHJONG_CONFIG, { floorId, paused: false });
    await host.next(S.MAHJONG_STATE, m => !m.paused && m.seats[0].name === '海棠');
  });

  test(`${startGame} direct-table reconnect keeps the server nickname and private seat`, async t => {
    const { room, info } = await openRoom(t, { startGame, flatTable: true, mahjongDelayMs: 25,
      mahjongConfig: { ai: 2, clock: 'off', red: true, open: true } });
    const host = await connect(t, info, 'flat-host', { hostKey: info.hostKey });
    const guest = await connect(t, info, 'flat-guest');
    const waiting = await host.next(S.MAHJONG_STATE, m => m.seats[1].uid === guest.uid);
    host.send(C.MAHJONG_ACTION, { floorId: 1, ...versions(waiting), action: 'start' });
    const hand = await guest.next(S.MAHJONG_STATE, m => m.selfSeat === 1 && m.hand.length > 0);
    await rename(guest, '团圆');
    const named = m => m.seats[1].name === '团圆';
    const peer = await host.next(S.MAHJONG_STATE, named);
    assert.equal(peer.seats[1].uid, guest.uid);
    assert.equal(Object.hasOwn(peer.seats[1], 'hand'), false);
    await guest.close();
    assert.equal(room.social.floors.get(1).table.seats[1], guest.uid);
    const resumed = await connect(t, info, guest.uid, { playerToken: guest.welcome.playerToken });
    const own = await resumed.next(S.MAHJONG_STATE, m => named(m) && m.selfSeat === 1);
    assert.deepEqual(own.hand, hand.hand);
    assert.deepEqual(versions(own), versions(hand));
    assert.equal(resumed.welcome.playerToken, guest.welcome.playerToken);
  });
}

test('billiards cue holder keeps the same actor and shot revision while peers see the new name', async t => {
  const { room, info } = await openRoom(t, { startGame: 'empty' });
  const host = await connect(t, info, 'first-cue', { hostKey: info.hostKey });
  const guest = await connect(t, info, 'second-cue');
  await Promise.all([host.next(S.WALK_STATE), guest.next(S.WALK_STATE)]);
  const floorId = 1;
  host.send(C.FLOOR_ASSIGN, { floorId, game: 'pool' });
  await host.next(S.FLOOR_STATE, msg => msg.game === 'pool');
  const rack = L.poolCueRack;
  const hostActor = place(room, floorId, host, rack.x - .81, rack.z + 1.1);
  host.send(C.WORLD_INTERACT, { floorId, poolCue: true });
  await host.next(S.POOL_STATE, m => m.selfSeat === 0);
  place(room, floorId, guest, rack.x + .81, rack.z + 1.1);
  guest.send(C.WORLD_INTERACT, { floorId, poolCue: true });
  const ready = await host.next(S.POOL_STATE, m => m.phase === 'waiting' && m.seats.every(seat => seat.uid));
  place(room, floorId, host, L.terminalMahjong.x, L.terminalMahjong.z - 1.05);
  host.send(C.POOL_ACTION, { floorId, ...versions(ready), action: 'start' });
  const playing = await host.next(S.POOL_STATE, m => m.phase === 'playing' && m.canShoot);
  place(room, floorId, host, -4.95, 0);
  const before = position(hostActor);
  const mark = guest.history.length;
  await rename(host, '青竹', floorId);
  const peer = await guest.next(S.POOL_STATE, m => m.seats[0].name === '青竹', mark);
  assert.deepEqual(versions(playing), versions(peer));
  assert.deepEqual(peer.balls, playing.balls);
  assert.equal(peer.turn, playing.turn);
  assert.equal(peer.canShoot, false);
  const packet = await guest.next(S.WALK_STATE, m => walker(m, host.uid)?.nickname === '青竹', mark);
  assert.equal(walker(packet, host.uid).poolCue, true);
  assert.deepEqual(position(walker(packet, host.uid)), before);
  assert.equal(actorAt(room, floorId, host.uid), hostActor);
  host.send(C.POOL_ACTION, { floorId, ...versions(playing), action: 'shoot', dx: 1, dz: 0, power: .5 });
  await guest.next(S.POOL_STATE, m => m.moving && m.shots === 1 && m.seats[0].name === '青竹');
  await host.close();
  const resumed = await connect(t, info, host.uid, { playerToken: host.welcome.playerToken });
  await resumed.next(S.WALK_STATE, m => walker(m, host.uid)?.nickname === '青竹' && !walker(m, host.uid)?.poolCue);
  assert.equal(resumed.welcome.playerToken, host.welcome.playerToken);
});
