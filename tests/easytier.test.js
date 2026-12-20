'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { existsSync } = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const WebSocket = require('ws');
const {
  DEFAULT_PUBLIC_PEERS,
  EasyTierManager,
  deriveEasyTierCredentials,
  discoverPublicPeers
} = require('../src/main/easytierManager');
const { RoomServer } = require('../src/server/roomServer');
const { getPrimaryLanAddress } = require('../src/server/network');
const {
  CLIENT_MSG, DEFAULT_PORT, SERVER_MSG, formatRoomShareCode, isRoomCodeOnly, parseRoomCodeTarget
} = require('../src/shared/protocol');

const corePath = path.join(__dirname, '..', 'vendor', 'easytier', 'easytier-core.exe');

test('room-code targets use the default or an explicit valid port', () => {
  assert.deepEqual(parseRoomCodeTarget('AB12CD'), { roomCode: 'AB12CD', port: DEFAULT_PORT });
  assert.deepEqual(parseRoomCodeTarget('  ab12cd-37895  '), { roomCode: 'AB12CD', port: 37895 });
  assert.deepEqual(parseRoomCodeTarget('invalid'), { roomCode: 'INVALID', port: DEFAULT_PORT });
  assert.equal(formatRoomShareCode('AB12CD', DEFAULT_PORT), 'AB12CD');
  assert.equal(formatRoomShareCode('AB12CD', 37895), 'AB12CD-37895');
  assert.equal(formatRoomShareCode('AB12CD', 37895, 'eos'), 'AB12CD');
  assert.equal(formatRoomShareCode('AB12CD', DEFAULT_PORT, 'easytier'), `AB12CD-${DEFAULT_PORT}`);
  assert.equal(isRoomCodeOnly('ab12cd-37895'), true);

  for (const input of ['192.168.1.5:37890/AB12CD', 'not a code', 'AB12CD-0', 'AB12CD-65536', 'AB1', 'ABCDEFGHIJKLM']) {
    assert.equal(parseRoomCodeTarget(input), null, input);
    assert.equal(isRoomCodeOnly(input), false, input);
  }
});

test('EasyTier credentials are stable for a room and distinct across rooms', () => {
  const credentials = deriveEasyTierCredentials('AB12CD');
  assert.deepEqual(deriveEasyTierCredentials('  ab12cd  '), credentials);
  assert.equal(credentials.networkName, 'holdlab-v1-ab12cd');
  assert.match(credentials.networkSecret, /^[a-f0-9]{24}$/);
  const other = deriveEasyTierCredentials('AB12CE');
  assert.notEqual(other.networkName, credentials.networkName);
  assert.notEqual(other.networkSecret, credentials.networkSecret);
});

test('offline peer discovery prioritizes custom peers and deduplicates defaults', async () => {
  const customPeer = 'tcp://127.0.0.1:24000';
  const defaultPeer = DEFAULT_PUBLIC_PEERS[0];
  const customPeers = [customPeer, defaultPeer, customPeer, 'https://example.invalid'];
  const options = { customPeers, skipRemoteFetch: true };
  assert.deepEqual(await discoverPublicPeers(options), [customPeer, ...DEFAULT_PUBLIC_PEERS]);
  assert.deepEqual(await discoverPublicPeers({ ...options, exclusiveCustom: true }), [customPeer, defaultPeer]);
});

test('empty custom peers fall back to the default and live public peers', async (t) => {
  const livePeer = 'tcp://live.example.invalid:11010';
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () => url.includes('/heartbeat/')
      ? { heartbeatList: { 1: [{ status: 1, ping: 10 }] } }
      : { publicGroupList: [{ monitorList: [{ id: 1, name: livePeer }] }] }
  }));

  for (const customPeers of ['', []]) {
    assert.deepEqual(
      await discoverPublicPeers({ customPeers, exclusiveCustom: true }),
      [...DEFAULT_PUBLIC_PEERS, livePeer]
    );
  }
});

test('EasyTier reports a missing Packet.dll or the last stderr line on exit', async (t) => {
  const missingDll = 'EasyTier 缺少系统依赖组件（Packet.dll），请重新安装最新版 HoldLab';
  const cases = [
    { code: 3221225781, stderr: 'loader error', error: missingDll },
    { code: -1073741515, stderr: '', error: missingDll },
    { code: 1, stderr: 'denied  \r\n  \r\n', error: 'EasyTier 已退出（1）：Permission denied' },
    { code: 2, stderr: 'x'.repeat(200), error: `EasyTier 已退出（2）：Permission ${'x'.repeat(149)}` },
    { code: null, stderr: '', error: 'EasyTier 已退出（已终止）' }
  ];

  const spawn = t.mock.method(childProcess, 'spawn');
  for (const { code, stderr, error } of cases) {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    spawn.mock.mockImplementation(() => proc);
    const manager = new EasyTierManager({ binaryPath: corePath });
    const { spawned, exited } = manager.launch([], new AbortController().signal);
    proc.emit('spawn');
    assert.equal(await spawned, true);
    proc.stdout.end('stdout is not an exit diagnostic\n');
    if (code === 1 || code === 2) proc.stderr.write('older error\r\n  Permission ');
    proc.emit('exit', code);
    proc.stderr.end(stderr);
    await exited;
    assert.equal(manager.getStatus().state, 'error');
    assert.equal(manager.getStatus().error, error);
  }
});

test('host retries an EasyTier startup exit during handover and becomes ready', { timeout: 5000 }, async (t) => {
  const statuses = [];
  const { promise: ready, resolve: resolveReady } = Promise.withResolvers();
  const manager = new EasyTierManager({
    binaryPath: process.execPath,
    onStatus(status) {
      statuses.push(status);
      if (status.state === 'ready') resolveReady(status);
    }
  });
  t.after(() => manager.stop());

  const hostArgs = [];
  const launch = manager.launch.bind(manager);
  t.mock.method(manager, 'launch', (args, ...options) => {
    hostArgs.push(args);
    // Use ordinary Node processes to exercise the same spawn, exit, and log handlers.
    const script = hostArgs.length === 1
      ? 'process.exit(1)'
      : 'console.log("new peer connection added dst_peer_id=42"); setInterval(() => {}, 1000)';
    return launch(['-e', script], ...options);
  });

  const result = await manager.startHost({
    roomCode: 'AB12CD', roomPort: 37895, customPeers: '', skipRemoteFetch: true, retryDelayMs: 5
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state, 'starting');
  assert.equal(result.shareCode, 'AB12CD-37895');
  assert.deepEqual(result.peers, DEFAULT_PUBLIC_PEERS);

  const status = await ready;
  assert.equal(status.connectedPeers, 1);
  assert.equal(hostArgs.length, 2);
  assert.deepEqual(hostArgs[1], hostArgs[0]);
  assert.ok(statuses.every(({ state, error }) => state !== 'error' && error === null));
});

async function getFreePort(host) {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, host, resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((err) => err ? reject(err) : resolve()));
  return port;
}

function joinRoom(socket, roomCode, clientUid) {
  return new Promise((resolve, reject) => {
    let welcome;
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${welcome ? SERVER_MSG.STATE : SERVER_MSG.WELCOME}`));
    }, 8000);
    const finish = (err, state) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve({ welcome, state });
    };

    socket.once('error', finish);
    socket.once('close', () => finish(new Error('WebSocket closed before the room sent its initial state')));
    socket.once('open', () => {
      socket.send(JSON.stringify({ type: CLIENT_MSG.JOIN, roomCode, clientUid, nickname: 'EasyTier test' }), (err) => {
        if (err) finish(err);
      });
    });
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === SERVER_MSG.ERROR) finish(new Error(`Room server rejected JOIN: ${message.code}`));
      if (message.type === SERVER_MSG.WELCOME) welcome = message;
      if (message.type === SERVER_MSG.STATE && welcome) finish(null, message);
    });
  });
}

function assertProcessExited(pid) {
  assert.ok(Number.isInteger(pid) && pid > 0, 'the EasyTier process has a PID');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
}

const skipOffline = process.platform !== 'win32'
  ? 'the bundled executable targets Windows'
  : !existsSync(corePath) && 'the bundled EasyTier executable is absent';

test('EasyTier joins a real room through a local peer and shuts down both processes', {
  skip: skipOffline,
  timeout: 45_000
}, async (t) => {
  const room = new RoomServer({ port: 0, host: '127.0.0.1' });
  const hostEt = new EasyTierManager({ binaryPath: corePath });
  const clientEt = new EasyTierManager({ binaryPath: corePath });
  let socket;
  let hostPid;
  let clientPid;
  t.after(async () => {
    socket?.terminate();
    const results = await Promise.allSettled([clientEt.stop(), hostEt.stop(), room.stop()]);
    const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, 'Failed to stop the EasyTier room test');
    if (hostPid !== undefined) assertProcessExited(hostPid);
    if (clientPid !== undefined) assertProcessExited(clientPid);
  });

  const info = await room.start();
  const lanIp = getPrimaryLanAddress();
  const listener = `tcp://${lanIp}:${await getFreePort(lanIp)}`;
  const hostResult = await hostEt.startHost({
    roomCode: info.roomCode,
    roomPort: info.port,
    listeners: [listener],
    customPeers: [listener],
    exclusiveCustom: true,
    skipRemoteFetch: true
  });
  assert.equal(hostResult.ok, true, hostResult.error);
  assert.deepEqual(parseRoomCodeTarget(hostResult.shareCode), { roomCode: info.roomCode, port: info.port });
  hostPid = hostEt.proc?.pid;
  assert.ok(Number.isInteger(hostPid) && hostPid > 0, 'host is running a real EasyTier process');

  const clientResult = await clientEt.startClient({
    roomCode: info.roomCode,
    targetPort: info.port,
    customPeers: [listener],
    exclusiveCustom: true,
    skipRemoteFetch: true
  });
  assert.equal(clientResult.ok, true, clientResult.error);
  clientPid = clientEt.proc?.pid;
  assert.ok(Number.isInteger(clientPid) && clientPid > 0, 'client is running a real EasyTier process');
  assert.notEqual(hostPid, clientPid);
  assert.equal(clientResult.localUrl, `ws://127.0.0.1:${clientResult.localPort}`);
  assert.notEqual(clientResult.localUrl, info.localUrl);

  const clientUid = 'easytier-offline';
  socket = new WebSocket(clientResult.localUrl, { handshakeTimeout: 8000 });
  const { welcome, state } = await joinRoom(socket, info.roomCode, clientUid);
  assert.equal(welcome.roomId, info.roomId);
  assert.equal(welcome.roomCode, info.roomCode);
  assert.equal(welcome.clientUid, clientUid);
  assert.equal(welcome.seatIndex, 1);
  assert.equal(state.view.seats[welcome.seatIndex].nickname, 'EasyTier test');
});
