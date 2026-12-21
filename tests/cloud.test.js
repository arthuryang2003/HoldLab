'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once, on } = require('node:events');
const WebSocket = require('ws');
const { startCloud } = require('../src/server/cloud');
const accessKey = 'private-cloud-test-only';

async function setup(t, maxRooms, roomCodeOnly = false) {
  const server = await startCloud({ port: 0, accessKey: roomCodeOnly ? undefined : accessKey, maxRooms, roomCodeOnly });
  t.after(() => server.stop());
  return async (request = {}) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/`);
    const events = on(ws, 'message', { close: ['close'], signal: AbortSignal.timeout(8000) });
    await once(ws, 'open');
    const send = msg => ws.send(JSON.stringify(msg));
    async function next(type, pred = () => true) {
      for (;;) {
        const event = await events.next();
        assert.ok(!event.done, `closed before ${type}`);
        const msg = JSON.parse(event.value[0]);
        if (msg.type === type && pred(msg)) return msg;
        if (['error', 'cloud_error'].includes(msg.type)) assert.fail(`${msg.code}: ${msg.message}`);
      }
    }
    send({ type: 'cloud_create', ...(roomCodeOnly ? {} : { accessKey }), ...request });
    return { ws, send, next, state: async pred => (await next('state', m => !pred || pred(m.view))).view };
  };
}

async function enter(connect, nickname, roomCode, playerToken, options) {
  const c = await connect(roomCode ? { type: 'cloud_join', roomCode } : { options });
  const ready = await c.next('cloud_ready');
  assert.equal(Boolean(ready.hostKey), !roomCode);
  c.send({ type: 'join', nickname, clientUid: `HL-${nickname}`, roomCode: ready.roomCode,
    hostKey: ready.hostKey, playerToken, walk: ready.walkEnabled,
    seatIndex: roomCode && !ready.walkEnabled ? 1 : undefined });
  const welcome = await c.next('welcome');
  const floor = ready.walkEnabled ? await c.next('floor_state') : null;
  if (!floor) await c.state();
  return { ...c, welcome, ready, floor };
}

test('cloud: room-code-only requires explicit configuration and no client key', async t => {
  await assert.rejects(startCloud({ port: 0 }), /ACCESS_KEY/);
  const connect = await setup(t, 2, true);
  const host = await enter(connect, 'ABC123');
  const guest = await enter(connect, 'DEF456', host.ready.roomCode);
  assert.equal(guest.ready.roomId, host.ready.roomId);
  await (await connect({ type: 'cloud_join', roomCode: '' })).next('cloud_error');
});

test('cloud: fail closed, reject wrong key and unknown code, cap live rooms', async t => {
  await assert.rejects(startCloud({ accessKey: 'short', port: 0 }), /ACCESS_KEY/);
  const connect = await setup(t, 1);
  for (const request of [{ accessKey: 'bad' }, { type: 'cloud_join', roomCode: '000000' }]) {
    await (await connect(request)).next('cloud_error');
  }
  const host = await enter(connect, 'ABC123', null, null, { hostKey: 'mine', roomCode: 'blocked', enableP2p: true });
  assert.notEqual(host.ready.hostKey, 'mine');
  assert.match(host.ready.roomCode, /^[A-Z0-9]{6}$/);
  await (await connect()).next('cloud_error');
});

test('cloud: two isolated rooms, raise 20 to 80, reconnect and settle without charging twice', async t => {
  const connect = await setup(t);
  const host = await enter(connect, 'ABC123');
  const code = host.ready.roomCode;
  const other = await enter(connect, 'ABC123');
  assert.notEqual(other.ready.roomCode, code);
  const friend = await enter(connect, 'DEF456', code);
  await host.state(v => v.seats[1]);
  host.send({ type: 'start_hand' });
  const initial = await host.state(v => v.phase === 'preflop');
  assert.equal(initial.seats[1].holeCards, null);
  host.send({ type: 'action', handId: 1, actionId: 'host40', actionType: 'raise', targetStreetBet: 40 });
  const before = await friend.state(v => v.pot === 60);
  assert.equal(before.seats[0].holeCards, null);
  assert.equal(before.seats[1].streetBet, 20);
  const raise = { type: 'action', handId: 1, actionId: 'friend80', actionType: 'raise', targetStreetBet: 80 };
  friend.send(raise);
  await host.state(v => v.pot === 120);
  friend.ws.terminate();
  await host.state(v => !v.seats[1].connected);
  const back = await enter(connect, 'DEF456', code, friend.welcome.playerToken);
  assert.equal(back.welcome.reconnected, true);
  back.send(raise);
  const now = await back.state(v => v.pot === 120);
  assert.equal(now.seats[1].stack, before.seats[1].stack - 60);
  assert.deepEqual(now.seats[1].holeCards, before.seats[1].holeCards);
  assert.equal(now.seats[0].holeCards, null);
  host.send({ type: 'action', handId: 1, actionId: 'hostfold', actionType: 'fold' });
  const settled = await back.state(v => v.seats[1].stack === 2040);
  assert.equal(settled.seats[0].stack, 1960);
  const second = await enter(connect, 'DEF456', other.ready.roomCode);
  assert.equal(second.welcome.seatIndex, 1);
  const fresh = await other.state(v => v.seats[1]);
  assert.equal(fresh.seats[1].stack, 2000);
});

test('cloud: 3D room can be created and joined via the same gateway', async t => {
  const connect = await setup(t);
  for (const startGame of ['empty', 'poker', 'riichi', 'shanghai', 'pool', 'fogbell']) {
    const host = await enter(connect, 'AAA111', null, null, { walkEnabled: true, startGame });
    const guest = await enter(connect, 'BBB222', host.ready.roomCode);
    assert.equal(guest.ready.walkEnabled, true);
    assert.equal(guest.ready.roomId, host.ready.roomId);
    assert.equal(host.floor.game, startGame);
    assert.equal(guest.floor.game, startGame);
    assert.equal(guest.floor.isHost, false);
    assert.equal(guest.floor.members.length, 2);
  }
});

for (const walkEnabled of [false, true]) {
  test(`cloud: both clients return to lobby then rejoin the same ${walkEnabled ? '3D' : '2D'} room in reverse order`, async t => {
    const connect = await setup(t, 1, true);
    const host = await enter(connect, 'ABC123', null, null, { walkEnabled, startGame: 'poker' });
    const code = host.ready.roomCode;
    const guest = await enter(connect, 'DEF456', code);
    for (const client of [host, guest]) {
      const closed = once(client.ws, 'close');
      client.ws.close(1000, 'client-leave');
      await closed;
    }
    const guestBack = await enter(connect, 'DEF456', code, guest.welcome.playerToken);
    const hostBack = await enter(connect, 'ABC123', code, host.welcome.playerToken);
    for (const [before, after] of [[host, hostBack], [guest, guestBack]]) {
      assert.equal(after.ready.roomId, host.ready.roomId);
      assert.equal(after.welcome.reconnected, true);
      assert.equal(after.welcome.playerToken, before.welcome.playerToken);
      assert.equal(after.welcome.seatIndex, before.welcome.seatIndex);
    }
  });
}
