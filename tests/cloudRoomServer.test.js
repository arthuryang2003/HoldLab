'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { WebSocket, WebSocketServer } = require('ws');
const { stackedDeck } = require('../src/games/poker/engine/deck');
const { RoomServer } = require('../src/server/roomServer');

async function fixture(t, opts) {
  const room = new RoomServer({ cloud: true, roomCode: 'AB23CD', bigBlind: 20, startingStack: 500,
    maxSeats: 3, handOverCooldownMs: 60_000, turnTimeLimitSec: 60,
    deckFactory: () => stackedDeck(['As', 'Ad', 'Kd', 'Kc', 'Qs', 'Qc']), ...opts });
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 64 * 1024 });
  gateway.on('connection', (ws) => {
    if (!room.acceptSocket(ws)) ws.close(1008);
  });
  const clients = [];
  t.after(async () => {
    for (const { ws } of clients) ws.terminate();
    await room.stop();
    await new Promise(resolve => gateway.close(resolve));
  });
  await once(gateway, 'listening');
  assert.equal(room.acceptSocket({ readyState: WebSocket.OPEN }), false);
  const info = await room.startEmbedded();

  async function connect(clientUid, fields = {}) {
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.address().port}`);
    const inbox = [];
    let cursor = 0;
    ws.on('message', (raw) => inbox.push(JSON.parse(raw)));
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
    function send(type, body = {}) { ws.send(JSON.stringify({ type, ...body })); }
    async function next(type, accepts = () => true) {
      const signal = AbortSignal.timeout(3000);
      for (;;) {
        while (cursor < inbox.length) {
          const m = inbox[cursor++];
          if (m.type === type && accepts(m.view ?? m)) return m.view ?? m;
          assert.notEqual(m.type, 'error', JSON.stringify(m));
        }
        assert.equal(ws.readyState, WebSocket.OPEN, `Socket closed waiting for ${type}`);
        try { await once(ws, 'message', { signal }); } catch (error) {
          if (error.code !== 'ABORT_ERR') throw error;
          assert.fail(`${clientUid}: timed out waiting for ${type}; received ${inbox.map(m => m.type)}`);
        }
      }
    }
    const client = { ws, send, next, inbox };
    clients.push(client);
    send('join', { clientUid, nickname: clientUid, roomCode: info.roomCode, ...fields });
    return client;
  }

  async function join(...params) {
    const c = await connect(...params);
    c.welcome = await c.next('welcome');
    return c;
  }
  async function expectJoinError(uid, fields, code) {
    const c = await connect(uid, fields);
    assert.equal((await c.next('error')).code, code);
    assert.equal(c.inbox.some(m => m.type === 'welcome'), false);
    c.ws.terminate();
  }
  return { room, info, gateway, join, expectJoinError };
}

async function disconnect(client, serverSide) {
  const closed = once(serverSide, 'close', { signal: AbortSignal.timeout(3000) });
  client.ws.terminate();
  await closed;
}

function action(c, actionType, targetStreetBet) {
  c.send('action', { handId: 1, actionId: `${c.welcome.seatIndex}-${actionType}`, actionType, targetStreetBet });
}

test('embedded room does not own listeners and stops only its accepted sockets', async (t) => {
  const { room, info, gateway, join } = await fixture(t);
  assert.deepEqual(await room.startEmbedded(), info);
  assert.deepEqual(Object.keys(info).sort(), ['hostKey', 'roomCode', 'roomId']);
  assert.match(info.hostKey, /^[a-f0-9]{48}$/);
  assert.equal(info.roomCode, 'AB23CD');
  assert.ok(info.roomId);
  assert.equal(room.httpServer, null);
  assert.equal(room.wss, null);
  assert.equal(room.lanDiscovery, null);
  assert.equal(room.port, null);
  await assert.rejects(room.start(), /不能自行监听/);

  const host = await join('Owner', { hostKey: info.hostKey });
  const serverSide = room.players.get(0).ws;
  assert.equal(room.acceptSocket(serverSide), false);
  assert.equal(serverSide.listenerCount('message'), 1);
  const port = gateway.address().port;
  const closed = once(host.ws, 'close', { signal: AbortSignal.timeout(3000) });
  await room.stop();
  await closed;
  assert.equal(room.sockets.size, 0);
  assert.equal(room.social.members.size, 0);
  assert.equal(room.players.get(0).ws, null);
  assert.equal(room.engine.seats[0].connected, false);
  assert.equal(room.getInfo(), null);
  assert.equal(room.acceptSocket({ readyState: WebSocket.OPEN }), false);
  assert.equal(gateway.address().port, port);
});

test('cloud raise to 80 debits only 60, isolates cards, and deduplicates after token reconnect', async (t) => {
  const { room, info, join, expectJoinError } = await fixture(t, { allowCoach: true });
  const a = await join('Owner', { hostKey: info.hostKey });
  const b = await join('Middle', { seatIndex: 1 });
  const c = await join('Blind', { seatIndex: 2 });
  const observer = await join('Visitor', { chooseSeat: true });
  assert.equal(observer.welcome.seatIndex, null);
  assert.equal(observer.welcome.allowCoach, false);
  a.send('desk_config', { floorId: 1, maxSeats: 4, allowCoach: true });
  const resized = await a.next('state', v => v.seats.length === 4);
  assert.equal(resized.allowCoach, false);
  assert.equal(room.opts.allowCoach, false);
  a.send('start_hand');
  const [av, bv, cv, watch] = await Promise.all([a, b, c, observer].map(client =>
    client.next('state', v => v.handId === 1)));
  for (const [i, view] of [av, bv, cv, watch].entries()) {
    assert.equal(view.pot, 30);
    for (let seat = 0; seat < 3; seat++) {
      if (i === seat) assert.equal(view.seats[seat].holeCards.length, 2);
      else assert.equal(view.seats[seat].holeCards, null);
    }
  }
  observer.send('peek_cards', { handId: 1, seatIndex: 2 });
  assert.deepEqual(await observer.next('peek_cards'), { type: 'peek_cards', handId: 1, seatIndex: null, cards: null });
  action(a, 'call');
  await b.next('state', v => v.actingSeat === 1);
  action(b, 'call');
  const before = await c.next('state', v => v.actingSeat === 2);
  assert.equal(before.seats[2].streetBet, 20);
  action(c, 'raise', 80);
  const committed = await a.next('state', v => v.currentBet === 80);
  assert.equal(committed.seats[2].stack, before.seats[2].stack - 60);
  assert.equal(committed.seats[2].streetBet, 80);
  assert.equal(committed.pot, 120);
  assert.equal(committed.seats[2].holeCards, null);

  await disconnect(c, room.players.get(2).ws);
  await expectJoinError('Blind', {}, 'PLAYER_ID_IN_USE');
  await expectJoinError('Blind', { playerToken: b.welcome.playerToken }, 'PLAYER_ID_IN_USE');
  const reconnected = await join('Blind', { playerToken: c.welcome.playerToken });
  assert.equal(reconnected.welcome.reconnected, true);
  assert.equal(reconnected.welcome.seatIndex, 2);
  const resumed = await reconnected.next('state', v => v.currentBet === 80);
  assert.deepEqual(resumed.seats[2].holeCards, cv.seats[2].holeCards);
  assert.equal(resumed.seats[0].holeCards, null);
  assert.equal(resumed.seats[1].holeCards, null);
  assert.equal(resumed.seats[2].stack, committed.seats[2].stack);
  action(reconnected, 'raise', 80);
  const replayed = await reconnected.next('state', v => v.currentBet === 80);
  assert.equal(replayed.pot, 120);
  assert.equal(replayed.seats[2].stack, committed.seats[2].stack);
  assert.deepEqual(replayed.handActions, resumed.handActions);
  assert.equal(JSON.stringify(a.inbox).includes(c.welcome.playerToken), false);
});

test('cloud 3D poker: both seated players return to lobby and recover the same hand privately', async t => {
  const { room, info, join } = await fixture(t, { walkEnabled: true, startGame: 'poker', offlineLeaveMs: 60000 });
  const ids = ['Host', 'Peer'];
  const players = [await join(ids[0], { walk: true, hostKey: info.hostKey }), await join(ids[1], { walk: true })];
  const world = room.social.world(1);
  for (const [seatIndex, c] of players.entries()) {
    const { x, z } = world.seats[seatIndex];
    const scale = 1 + 1.67 / Math.hypot(x, z);
    const actor = [...world.actors.values()].find(p => p.clientUid === ids[seatIndex]);
    Object.assign(actor, { x: x * scale, z: z * scale, y: 0, dx: 0, dz: 0, expires: 0 });
    world.send();
    c.send('take_seat', { floorId: 1, seatIndex });
    c.welcome = await c.next('welcome', m => m.seatIndex === seatIndex);
  }
  players[0].send('start_hand', { floorId: 1 });
  const views = await Promise.all(players.map(c => c.next('state', v => v.phase === 'preflop')));
  for (const c of players) {
    const closed = once(c.ws, 'close');
    c.ws.close(1000, 'client-leave');
    await closed;
  }
  for (const seat of [1, 0]) {
    const back = await join(ids[seat], { walk: true, chooseSeat: true, playerToken: players[seat].welcome.playerToken });
    assert.equal(back.welcome.reconnected, true);
    const view = await back.next('state', v => v.viewerSeat === seat);
    assert.equal(view.handId, views[seat].handId);
    assert.deepEqual(view.seats[seat].holeCards, views[seat].seats[seat].holeCards);
    assert.equal(view.seats[1 - seat].holeCards, null);
  }
});

test('cloud upper-floor near peek is scoped to authenticated former players at that table', async t => {
  const { CLUB_LAYOUT: L } = require('../src/shared/protocol');
  const { room, info, join } = await fixture(t, {
    walkEnabled: true, startGame: 'empty', liftTimes: { close: 20, travel: 20, open: 20 }
  });
  const host = await join('Host', { hostKey: info.hostKey });
  const peer = await join('Peer');
  const rail = await join('Rail');
  const visitor = await join('Visitor', { pokerSpectator: true, lastSeatIndex: 4 });
  const clients = [host, peer, rail, visitor];
  const ids = ['Host', 'Peer', 'Rail', 'Visitor'];
  const up = room.social.addFloor('Host', 'poker');
  const floorId = up.id;
  const locate = (world, uid, x, z) => {
    const actor = [...world.actors.values()].find(player => player.clientUid === uid);
    assert.ok(actor, `${uid} must be walking`);
    Object.assign(actor, { x, z, y: 0, dx: 0, dz: 0, expires: 0 });
  };
  locate(room.social.world(1), 'Host', L.liftCalls[0], L.doorZ - 1.05);
  host.send('world_interact', { floorId: 1, liftCall: 0 });
  await host.next('walk_state', m => m.lifts[0].phase === 'open');
  for (const uid of ids) locate(room.social.world(1), uid, L.lifts[0] + L.keypadOffset - .35, L.doorZ + L.keypadDepth - 1.6);
  host.send('lift_select', { floorId: 1, floor: floorId, instance: up.instance, lift: 0 });
  await Promise.all(clients.map(c => c.next('lift_ride', m => m.to === floorId && m.phase === 'arrived')));

  const approach = (uid, seatIndex) => {
    const { x, z } = up.walk.seats[seatIndex], scale = 1 + 1.67 / Math.hypot(x, z);
    locate(up.walk, uid, x * scale, z * scale);
    up.walk.send();
  };
  const sit = async (c, uid, seatIndex) => {
    approach(uid, seatIndex);
    c.send('take_seat', { floorId, seatIndex });
    return c.next('state', v => v.viewerSeat === seatIndex);
  };
  // A fair late seat is not dealt in this hand and can stand without contesting.
  await sit(host, 'Host', 0);
  await sit(peer, 'Peer', 1);
  host.send('start_hand', { floorId });
  const hand = await host.next('state', v => v.handId === 1);
  assert.equal(hand.seats[0].holeCards.length, 2);
  const lateSeat = await sit(rail, 'Rail', 4);
  assert.equal(lateSeat.seats[4].inHand, false);
  rail.send('stand_up', { floorId });
  const standing = await rail.next('state', v => v.viewerSeat === null && v.handId === 1);
  assert.equal(Object.hasOwn(standing, 'spectatorHoleCards'), false);
  assert.ok(standing.seats.every(seat => !seat || seat.holeCards === null));
  const peek = (c, seatIndex) => {
    c.send('peek_cards', { floorId, seatIndex, handId: 1 });
    return c.next('peek_cards');
  };
  approach('Visitor', 0);
  assert.equal((await peek(visitor, 0)).cards, null);
  approach('Rail', 0);
  await rail.next('walk_state', m => m.floor === floorId && m.nearPeekSeat === 0);
  assert.equal((await peek(rail, 1)).cards, null);
  assert.deepEqual(await peek(rail, 0), { type: 'peek_cards', floorId, handId: 1, seatIndex: 0, cards: hand.seats[0].holeCards });
  const beforeWrongFloor = rail.inbox.length;
  rail.send('peek_cards', { floorId: 1, seatIndex: 0, handId: 1 });
  rail.send('ping');
  await rail.next('pong');
  assert.equal(rail.inbox.slice(beforeWrongFloor).some(m => m.type === 'peek_cards'), false);

  const serverSide = [...room.social.members].find(([, e]) => e.player.clientUid === 'Rail')[0];
  await disconnect(rail, serverSide);
  const returned = await join('Rail', { playerToken: rail.welcome.playerToken });
  assert.equal(returned.welcome.reconnected, true);
  await returned.next('floor_state', m => m.floor === floorId && !m.seated);
  approach('Rail', 0);
  assert.deepEqual((await peek(returned, 0)).cards, hand.seats[0].holeCards);
  await sit(returned, 'Rail', 4);
  assert.equal((await peek(returned, 0)).cards, null);
  for (const player of [host, peer, visitor]) {
    player.send('ping');
    await player.next('pong');
    assert.equal(player.inbox.some(m => m.type === 'peek_cards' && m.cards !== null), false);
  }
});

test('cloud host transfers only the role; former host and spectator reconnect by their own token', async (t) => {
  const { room, info, join, expectJoinError } = await fixture(t, { hostRng: () => 0 });
  await expectJoinError('Host', { hostKey: 'invalid' }, 'NOT_HOST');
  const host = await join('Host', { hostKey: info.hostKey });
  const peer = await join('Peer', { seatIndex: 1 });
  const visitor = await join('Visitor', { chooseSeat: true });

  await disconnect(visitor, room.walkProfiles.get('Visitor').ws);
  await expectJoinError('Visitor', {}, 'PLAYER_ID_IN_USE');
  const visitorAgain = await join('Visitor', { playerToken: visitor.welcome.playerToken });
  assert.equal(visitorAgain.welcome.reconnected, true);
  assert.equal(visitorAgain.welcome.seatIndex, null);
  assert.equal(visitorAgain.welcome.playerToken, visitor.welcome.playerToken);

  await disconnect(host, room.players.get(0).ws);
  await peer.next('state', v => v.isHost);
  await expectJoinError('Host', { hostKey: info.hostKey }, 'NOT_HOST');
  await expectJoinError('Host', {}, 'PLAYER_ID_IN_USE');
  const returned = await join('Host', { playerToken: host.welcome.playerToken });
  assert.equal(returned.welcome.seatIndex, 0);
  assert.equal(returned.welcome.isHost, false);
  returned.send('set_paused', { paused: true });
  assert.equal((await returned.next('error')).code, 'NOT_HOST');
  assert.throws(() => room.exportSave('Peer'), /不能下载/);

  // An explicit host exit still picks an online successor, but never starts a client-side server.
  peer.send('host_handoff_ack', { lanUrl: 'ws://ignored.invalid', shareCode: 'IGNORED' });
  peer.send('leave_room');
  await returned.next('state', v => v.isHost && v.seats[1] === null);
  assert.equal(room.pendingHandoff, null);
  assert.equal(room.roomClosing, false);
  await expectJoinError('Peer', {}, 'PLAYER_ID_IN_USE');
  const readmitted = await join('Peer', { playerToken: peer.welcome.playerToken });
  assert.equal(readmitted.welcome.seatIndex, 1);
  assert.equal(readmitted.welcome.playerToken, peer.welcome.playerToken);
  assert.equal(readmitted.welcome.isHost, false);
  for (const c of [peer, visitorAgain, returned, readmitted]) {
    assert.equal(c.inbox.some(m => m.type === 'host_handoff' || m.type === 'host_migrated' || 'snapshot' in m), false);
    assert.equal(JSON.stringify(c.inbox).includes(info.hostKey), false);
  }
});
