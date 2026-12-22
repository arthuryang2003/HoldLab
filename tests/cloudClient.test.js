'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const protocol = require('../src/shared/protocol');
const logic = require('../src/games/poker/client/logic');
const { SAMPLE_RAISE_80_VIEW } = require('../src/shared/sampleViews');
const cloudRoom = require('../src/client/cloudRoom');
const app = fs.readFileSync(path.join(__dirname, '../src/client/app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../src/client/index.html'), 'utf8');
const wsCode = app.slice(app.indexOf('  function connectWs('), app.indexOf('  // ------------------------------------------------------------------ lobby submit handlers'));
const failureCode = app.slice(app.indexOf('  function failCloudConnection('), app.indexOf('  function setRoomLookupStatus('));
const formCode = app.slice(app.indexOf('  function cloudSelected('), app.indexOf('  function cancelJoin('));
const inviteCode = app.slice(app.indexOf('  function currentRoomCode('), app.indexOf('  let roomFloorSelection='));
const leaveCode = app.slice(app.indexOf('  async function leaveTable('), app.indexOf('  // ------------------------------------------------------------------ bind DOM'));
const cancelCode = app.slice(app.indexOf('  function cancelJoin('), app.indexOf('  function parseDirectInvite('));

function renderer() {
  const sockets = [], notices = [], localCalls = [], memory = new Map(), disk = new Map(), fields = new Map();
  const state = { mode: 'lobby' };
  let configuredUrl;
  const timers = new Set();
  class FakeSocket {
    static OPEN = 1;
    constructor(address) { this.address = address; this.handlers = {}; this.frames = []; sockets.push(this); }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    open() { this.readyState = FakeSocket.OPEN; this.handlers.open(); }
    message(message) { this.handlers.message({ data: JSON.stringify(message) }); }
    send(frame) { this.frames.push(JSON.parse(frame)); }
    end(code) { this.readyState = 3; return this.handlers.close({ code }); }
  }
  const local = (name) => () => localCalls.push(name);
  const context = {
    state, protocol, cloudRoom, WebSocket: FakeSocket, clientUid: 'HL-CLOUD1', cloudPlayerTokens: memory,
    cloudTokenKey: (address, id) => JSON.stringify([address, id]), tokenStorageKey: (code) => code,
    storeValue: (key, value) => disk.set(key, value), readStoredValue: (key) => disk.get(key),
    el: { tableScreen: { classList: { toggle() {}, remove() {} } }, btnJoinCancel: { hidden: true },
      btnCreateCancel: { hidden: true }, btnCreate: { focus() {} }, btnJoin: { focus() {} },
      btnAiStart: {}, joinNick: { value: '客人' }, joinAvatar: { value: 'bear' },
      joinInvite: { value: '', focus() {} }, createEnableP2p: {} },
    $: (id) => {
      if (!fields.has(id)) fields.set(id, { value: '', events: {}, focus() {},
        addEventListener(type, handler) { this.events[type] = handler; } });
      return fields.get(id);
    },
    setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.add(timer); return timer; },
    clearTimeout: (timer) => timers.delete(timer), setInterval() {},
    closeWs() { if (state.ws) state.ws.readyState = 3; state.ws = null; },
    sendWs(payload) {
      if (state.ws?.readyState !== FakeSocket.OPEN || state.conn?.awaitingCloudWelcome) return false;
      state.ws.send(JSON.stringify(payload)); return true;
    },
    roomSaves: {}, socialGame: 'poker', clubSnapshot: null,
    showScreen() {}, setConnectionStatus() {}, renderPing() {}, renderTable() {}, stopWalkingInput() {},
    clearPeek() {}, stopPing() {}, stopTurnCountdown() {}, setSocialFloor() {}, isFloorPoker: () => false,
    failP2pConnection: local('failP2pConnection'), connectP2p: local('connectP2p'), stopP2p: local('stopP2p'),
    acceptHostHandoff: local('acceptHostHandoff'), reconnectAfterMigration: local('reconnectAfterMigration'),
    window: { holdlab: { get cloudUrl() { return configuredUrl; }, stopRoom: local('stopRoom') } }, amRoomHost: () => true,
    returnToLobby() { state.conn = state.welcome = state.roomInfo = state.ws = null; state.mode = 'lobby'; },
    setJoinStatus(text, pending, creating) {
      context.el.btnJoinCancel.hidden = !pending || creating;
      context.el.btnCreateCancel.hidden = !pending || !creating;
    },
    setLobbyError: (text) => notices.push(text), showToast: (text) => notices.push(text)
  };
  vm.createContext(context);
  vm.runInContext(`${failureCode}\n${wsCode}\n${leaveCode}\n${cancelCode}\n${formCode}\n${inviteCode}`, context);
  return { ...context, sockets, notices, localCalls, memory, disk, timers, fields,
    setCloudUrl: (url) => { configuredUrl = url; } };
}

const wsUrl = 'ws://127.0.0.1:8787';
const identity = { wsUrl, nickname: '客人', avatar: 'bear' };
const ready = { type: 'cloud_ready', roomCode: 'AB12CD', roomId: 'room-1', walkEnabled: false };
const welcome = { ...ready, type: 'welcome', seatIndex: 1, walk: false, playerToken: 'seat-token', isHost: false };

function join(harness, conn = { ...identity, cloud: {}, roomCode: ready.roomCode }) {
  harness.connectWs(conn);
  const socket = harness.sockets.at(-1);
  socket.open();
  return socket;
}

test('cloud server addresses accept only root WSS and explicit local WS; cloud room codes are not direct invites', () => {
  for (const [input, expected] of [
    [' WSS://Poker.Example.com:443/ ', 'wss://poker.example.com'],
    ['wss://poker.example.com:8443', 'wss://poker.example.com:8443'],
    ['ws://localhost:8787', 'ws://localhost:8787'],
    ['ws://127.0.0.7:8787', 'ws://127.0.0.7:8787'],
    ['ws://[::1]:8787/', 'ws://[::1]:8787']
  ]) assert.equal(cloudRoom.normalizeAddress(input), expected);
  for (const input of ['', 'http://localhost', 'poker.example.com', 'ws://192.168.1.5', 'ws://localhost.example.com',
    'wss://@poker.example.com', 'wss://x:p@poker.example.com', 'wss://poker.example.com/?',
    'wss://poker.example.com/#', 'wss://poker.example.com/a', 'wss://poker.example.com:0',
    'wss://poker.example.com:65536', 'wss://poker.example.com\\@localhost']) {
    assert.equal(cloudRoom.normalizeAddress(input), '', input);
  }
  assert.equal(cloudRoom.normalizeRoomCode(' ab12cd '), 'AB12CD');
  for (const invalid of ['AB12CD-12345', 'XAB12CD', 'ABCDE', 'AB12CD#secret']) assert.equal(cloudRoom.normalizeRoomCode(invalid), '');
});

test('lobby defaults to cloud under collapsed network settings and preserves manual local modes', () => {
  const h = renderer();
  for (const prefix of ['create', 'join']) {
    const form = html.match(new RegExp(`<form id="form-${prefix}"[^>]*>([\\s\\S]*?)</form>`))[1];
    const settings = form.match(new RegExp(`<details id="${prefix}-network-settings"([^>]*)>([\\s\\S]*?)</details>`));
    assert.ok(settings, `${prefix} network settings are in their form`);
    assert.doesNotMatch(settings[1], /\bopen\b/);
    assert.match(settings[2], new RegExp(`<select id="${prefix}-room-mode"><option value="cloud">云端房间</option><option value="friend">`));
    const primary = form.slice(0, settings.index);
    assert.ok(primary.includes(`id="btn-${prefix}"`));
    assert.doesNotMatch(form, /-cloud-(?:address|key)"/);
    if (prefix === 'join') assert.match(primary, /<input id="join-invite"[^>]*\srequired(?:\s|>)/);
    h.$(`${prefix}-room-mode`).value = 'cloud';
  }
  h.bindCloudControls();
  assert.equal(h.el.createEnableP2p.disabled, true);
  assert.equal(h.$('create-local-p2p').hidden, true);
  assert.equal(h.$('create-local-restore').hidden, true);
  assert.match(h.el.joinInvite.placeholder, /6 位房间号/);
  for (const prefix of ['create', 'join']) {
    const mode = h.$(`${prefix}-room-mode`);
    assert.equal(h.$(`${prefix}-local-network`).hidden, true);
    mode.value = 'friend';
    mode.events.change();
    assert.equal(h.$(`${prefix}-local-network`).hidden, false);
  }
  assert.equal(h.el.createEnableP2p.disabled, false);
  assert.equal(h.$('create-local-p2p').hidden, false);
  assert.equal(h.$('create-local-restore').hidden, false);
  assert.match(h.el.joinInvite.placeholder, /完整房间号/);
  for (const prefix of ['create', 'join']) {
    const mode = h.$(`${prefix}-room-mode`);
    mode.value = 'cloud';
    mode.events.change();
    assert.equal(h.$(`${prefix}-local-network`).hidden, true);
  }
  assert.match(h.el.joinInvite.placeholder, /6 位房间号/);
});

test('joining cloud uses the current configured URL and just a room code, never user storage', () => {
  const h = renderer();
  h.$('join-room-mode').value = 'cloud';
  h.el.joinInvite.value = ' ab12cd ';
  h.disk.set('holdlab_cloud_address_v1', 'wss://old.example.com');
  h.handleJoinSubmit({ preventDefault() {} });
  assert.match(h.notices.at(-1), /未配置/);
  assert.equal(h.sockets.length, 0);
  h.setCloudUrl('wss://Poker.Example.com:443/');
  h.handleJoinSubmit({ preventDefault() {} });
  const socket = h.sockets.at(-1);
  assert.equal(socket.address, 'wss://poker.example.com');
  socket.open();
  assert.deepEqual(socket.frames, [{ type: 'cloud_join', roomCode: 'AB12CD', clientUid: 'HL-CLOUD1' }]);
  socket.message(ready);
  assert.equal(h.currentRoomCode(), 'AB12CD');
  assert.deepEqual([...h.disk], [['holdlab_cloud_address_v1', 'wss://old.example.com']]);
});

test('cloud create sends hello first, then ordinary join on the same socket, then ping only after welcome', () => {
  const h = renderer();
  const options = { walkEnabled: false, enableP2p: false, allowCoach: false };
  const socket = join(h, { ...identity, cloud: { createOptions: options } });
  assert.deepEqual(socket.frames, [{ type: 'cloud_create', options }]);
  assert.equal(h.sendWs({ type: 'action' }), false);
  socket.message({ ...ready, hostKey: 'host-only-key' });
  assert.equal(h.sockets.length, 1);
  assert.deepEqual(socket.frames.at(-1), { type: 'join', walk: false, clientUid: 'HL-CLOUD1',
    nickname: '客人', avatar: 'bear', roomCode: 'AB12CD', hostKey: 'host-only-key' });
  assert.equal(h.sendWs({ type: 'action' }), false);
  socket.message({ ...welcome, isHost: true, seatIndex: 0 });
  assert.equal(socket.frames.at(-1).type, 'ping');
  assert.equal(h.state.isHost, true);
  assert.equal(h.disk.size, 0);
  assert.equal(h.timers.size, 0);
});

test('drop after raise confirmation reuses the existing seat token and never resends the action', async () => {
  const h = renderer();
  const socket = join(h);
  assert.deepEqual(socket.frames, [{ type: 'cloud_join', roomCode: 'AB12CD', clientUid: 'HL-CLOUD1' }]);
  socket.message({ ...ready, hostKey: 'not-for-a-guest' });
  assert.ok(!('hostKey' in socket.frames.at(-1)));
  socket.message(welcome);
  const { preview } = logic.syncBetTarget(SAMPLE_RAISE_80_VIEW.legalActions, '80');
  assert.equal(preview.detailText, '再投入 60');
  h.sendWs(logic.buildActionMessage(SAMPLE_RAISE_80_VIEW, 'raise', 80, 'raise-1'));
  assert.equal(socket.frames.at(-1).targetStreetBet, 80);
  await socket.end(1006);
  const reconnect = [...h.timers].find(t => t.ms === 1200);
  assert.ok(reconnect);
  reconnect.fn();
  const next = h.sockets.at(-1);
  next.open();
  assert.deepEqual(next.frames, [{ type: 'cloud_join', roomCode: 'AB12CD', clientUid: 'HL-CLOUD1' }]);
  next.message(ready);
  assert.equal(next.frames.at(-1).playerToken, 'seat-token');
  next.message({ ...welcome, reconnected: true });
  assert.deepEqual(next.frames.map(f => f.type), ['cloud_join', 'join', 'ping']);
  assert.deepEqual(h.localCalls, []);
});

test('cloud rejection, timeout, unexpected identity and cancellation never invoke local services', () => {
  for (const kind of ['rejection', 'timeout', 'wrong-room', 'cancel']) {
    const h = renderer();
    const socket = join(h);
    if (kind === 'rejection') {
      socket.message({ type: 'cloud_error', message: '房间不存在' });
      assert.match(h.notices.at(-1), /房间不存在/);
    } else if (kind === 'timeout') {
      const timer = [...h.timers].find(t => t.ms === cloudRoom.JOIN_TIMEOUT_MS);
      assert.ok(timer);
      timer.fn();
      assert.match(h.notices.at(-1), /超时/);
    } else if (kind === 'wrong-room') {
      socket.message({ ...ready, roomCode: 'EF34GH' });
      assert.match(h.notices.at(-1), /房间信息/);
    } else {
      h.setJoinStatus('正在加入云端房间…', true);
      h.cancelJoin();
      socket.message(ready);
    }
    assert.deepEqual(socket.frames.map(f => f.type), ['cloud_join']);
    assert.equal(h.state.mode, 'lobby');
    assert.equal(h.state.ws, null);
    assert.deepEqual(h.localCalls, []);
  }
});

test('cloud leave and reentry use same-session credentials scoped to the server and room instance', async () => {
  const h = renderer();
  const socket = join(h);
  socket.message(ready);
  socket.message(welcome);
  socket.message({ type: protocol.SERVER_MSG.HOST_HANDOFF, snapshot: {} });
  socket.message({ type: protocol.SERVER_MSG.HOST_MIGRATED, roomCode: 'AB12CD' });
  h.state.roomInfo = { port: 37890 }; // stale local metadata must never stop a local room
  await h.leaveTable();
  assert.equal(socket.readyState, 3);
  assert.equal(socket.frames.some(frame => frame.type === protocol.CLIENT_MSG.LEAVE_ROOM), false);
  assert.equal(h.el.joinInvite.value, ready.roomCode);
  assert.equal(h.state.mode, 'lobby');
  const rejoin = join(h);
  rejoin.message(ready);
  assert.equal(rejoin.frames.at(-1).playerToken, 'seat-token');
  const newRoom = join(h);
  newRoom.message({ ...ready, roomId: 'different-instance' });
  assert.ok(!('playerToken' in newRoom.frames.at(-1)));
  const newServer = join(h, { ...identity, wsUrl: 'ws://127.0.0.1:8788', cloud: {}, roomCode: ready.roomCode });
  newServer.message(ready);
  assert.ok(!('playerToken' in newServer.frames.at(-1)));
  assert.deepEqual(h.localCalls, []);
  assert.deepEqual([...h.disk], []);
});

test('cloud: restart recalls the original identity only after a matching ready handshake', async () => {
  let saved;
  const first = renderer();
  first.window.holdlab.rememberCloudPlayer = async data => { saved = { ...data }; };
  const socket = join(first, { ...identity, cloud: { createOptions: {} } });
  socket.message({ ...ready, hostKey: 'bootstrap' });
  socket.message({ ...welcome, isHost: true });
  assert.deepEqual(saved, { address: wsUrl, roomId: ready.roomId, clientUid: first.clientUid, playerToken: welcome.playerToken });
  await first.leaveTable();
  const restarted = renderer();
  let lookups = 0;
  restarted.window.holdlab.recallCloudPlayer = async key => {
    lookups++;
    assert.deepEqual({ ...key }, { address: wsUrl, roomId: ready.roomId, clientUid: first.clientUid });
    return saved.playerToken;
  };
  const next = join(restarted);
  assert.equal(lookups, 0);
  next.message(ready);
  await new Promise(setImmediate);
  assert.equal(lookups, 1);
  assert.equal(next.frames.at(-1).playerToken, welcome.playerToken);
  assert.ok(!('hostKey' in next.frames.at(-1)));
  assert.deepEqual(next.frames.map(f => f.type), ['cloud_join', 'join']);
});

test('cloud: a delayed credential lookup cannot join a cancelled or replacement socket', async () => {
  const h = renderer();
  let resolve;
  h.window.holdlab.recallCloudPlayer = () => new Promise(r => { resolve = r; });
  const old = join(h);
  old.message(ready);
  const next = join(h);
  resolve('old-token');
  await new Promise(setImmediate);
  assert.deepEqual(old.frames.map(f => f.type), ['cloud_join']);
  assert.deepEqual(next.frames.map(f => f.type), ['cloud_join']);
  assert.equal(h.state.conn.playerToken, undefined);
});

test('restored room finds an original friend by authenticated cloud lineage or the imported local room code', async () => {
  for (const imported of [true, false]) {
    const h = renderer();
    const source = 'room-aaaaaaaaaaaa';
    h.disk.set('AB12CD', 'unrelated-local-token');
    h.disk.set('OLD456', 'original-local-token');
    h.window.holdlab.recallCloudPlayer = async ({ roomId }) => roomId === source ? 'source-token' : null;
    const socket = join(h);
    socket.message({ ...ready, ...(imported ? { localSourceCode: 'OLD456' } : { resumeFrom: [source] }) });
    await new Promise(setImmediate);
    assert.equal(socket.frames[1].playerToken, imported ? 'original-local-token' : 'source-token');
    assert.ok(!socket.frames[0].playerToken);
  }
});
