'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once, on } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { startCloud } = require('../src/server/cloud');
const { createCloudSaves } = require('../src/main/cloudSaves');
const ownerUid = 'HL-ABC234', guestUid = 'HL-DEF567';

async function enter(t, url, clientUid, roomCode, playerToken, hostKey) {
  const ws = new WebSocket(url);
  t.after(() => ws.terminate());
  const stream = on(ws, 'message', { close: ['close'], signal: AbortSignal.timeout(6000) });
  async function receive(type) {
    for (;;) {
      const message = await stream.next();
      assert(!message.done);
      const m = JSON.parse(message.value[0]);
      if (m.type === type) return m;
      if (['cloud_error', 'error'].includes(m.type)) assert.fail(m.message);
    }
  }
  await once(ws, 'open');
  const send = m => ws.send(JSON.stringify(m));
  let ready;
  if (!hostKey && playerToken) {
    send({ type: 'cloud_join', clientUid, roomCode });
    ready = await receive('cloud_ready');
  }
  send({ type: 'join', clientUid, nickname: clientUid, roomCode, playerToken, hostKey, seatIndex: clientUid === guestUid ? 1 : 0 });
  const welcome = await receive('welcome');
  return { ready, welcome, send, receive };
}
async function gateway(t, saveKey) {
  const server = await startCloud({ roomCodeOnly: true, port: 0, saveKey });
  t.after(() => server.stop());
  const url = `ws://127.0.0.1:${server.port}`;
  return { url, api: createCloudSaves(() => url) };
}

test('legacy local room → cloud → sealed local slot → fresh gateway: private, paused, no server save files', async t => {
  const key = randomBytes(32);
  const local = new RoomServer({ host: '127.0.0.1', port: 0, disableLanDiscovery: true, maxSeats: 2, allowCoach: true });
  const initial = await local.start();
  t.after(() => local.stop());
  const h = await enter(t, initial.localUrl, ownerUid, initial.roomCode, undefined, initial.hostKey);
  const g = await enter(t, initial.localUrl, guestUid, initial.roomCode);
  h.send({ type: 'start_hand' });
  let view;
  do { view = (await h.receive('state')).view; } while (view.phase !== 'preflop');
  const old = local.exportSave(ownerUid);
  const { url, api } = await gateway(t, key);
  const first = await api.restore(ownerUid, old);
  assert.equal(first.roomCode, initial.roomCode);
  const owner = await enter(t, url, ownerUid, first.roomCode, first.playerToken);
  assert.equal(owner.welcome.allowCoach, false);
  const guest = await enter(t, url, guestUid, first.roomCode, g.welcome.playerToken);
  assert.equal(guest.ready.localSourceCode, initial.roomCode);
  assert.equal(guest.welcome.seatIndex, 1);
  assert.equal(guest.welcome.reconnected, true);
  const request = { roomId: first.roomId, roomCode: first.roomCode, ownerUid, playerToken: first.playerToken };
  await assert.rejects(api.save({ ...request, playerToken: g.welcome.playerToken }), /房主/);
  const sealed = await api.save(request);
  assert.deepEqual(Object.keys(sealed).sort(), ['cloud','owner','savedAt','sealed','summary','version']);
  for (const secret of [g.welcome.playerToken, first.playerToken, 'holeCards', 'deckPos']) assert(!JSON.stringify(sealed).includes(secret));
  const fresh = await gateway(t, key);
  await assert.rejects(fresh.api.restore(ownerUid, { ...sealed, savedAt: sealed.savedAt + 1 }), /无法验证/);
  const other = await gateway(t, randomBytes(32));
  await assert.rejects(other.api.restore(ownerUid, sealed), /无法验证/);
  const restored = await fresh.api.restore(ownerUid, sealed);
  const back = await enter(t, fresh.url, ownerUid, restored.roomCode, restored.playerToken);
  assert.deepEqual(back.ready.resumeFrom, [first.roomId]);
  assert.equal(back.ready.localSourceCode, initial.roomCode);
  const state = (await back.receive('state')).view;
  assert.equal(state.paused, true);
  assert.deepEqual(state.seats[0].holeCards, view.seats[0].holeCards);
  assert.equal(state.seats[1].holeCards, null);
  const unconfigured = await gateway(t);
  await assert.rejects(unconfigured.api.restore(ownerUid, old), /尚未配置/);
});
