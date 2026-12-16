'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const WebSocket = require('ws');
const { LanDiscoveryResponder, discoverRoomOnLan } = require('../src/server/lanDiscovery');
const { RoomServer } = require('../src/server/roomServer');
const { DEFAULT_PUBLIC_PEERS, EasyTierManager, discoverPublicPeers } = require('../src/main/easytierManager');
const { DEFAULT_REPO, UpdateService, compareVersions, pickReleaseAsset } = require('../src/main/updateService');

test('finds a live room by room code within 400 ms and joins using the discovered WebSocket URL', { timeout: 4000 }, async (t) => {
  const room = new RoomServer({ port: 0, roomCode: 'ABC123', disableLanDiscovery: true });
  let socket;
  let responder;
  t.after(async () => {
    socket?.terminate();
    await responder?.stop();
    await room.stop();
  });
  const info = await room.start();
  // Other test workers open rooms on the shared UDP port. Use a dedicated socket here.
  responder = new LanDiscoveryResponder({ roomCode: info.roomCode, roomPort: info.port, discoveryPort: 0 });
  await responder.start();
  const discoveryPort = responder.socket.address().port;

  const started = performance.now();
  const lan = await discoverRoomOnLan({ roomCode: 'abc123', discoveryPort });
  const elapsed = performance.now() - started;
  assert.equal(lan.found, true);
  assert.ok(elapsed < 400, `discovery took ${elapsed.toFixed(1)} ms`);
  assert.equal(lan.port, info.port);
  assert.equal(lan.roomCode, info.roomCode);
  assert.equal(lan.wsUrl, `ws://${lan.host}:${info.port}`);

  socket = new WebSocket(lan.wsUrl, { handshakeTimeout: 1000 });
  socket.once('open', () => {
    socket.send(JSON.stringify({ type: 'join', nickname: 'LAN guest', roomCode: lan.roomCode }));
  });
  const [message] = await once(socket, 'message');
  const welcome = JSON.parse(message.toString());
  assert.equal(welcome.type, 'welcome');
  assert.equal(welcome.roomId, info.roomId);
});

test('EasyTier retains all shared anchors before live nodes', async (t) => {
  const live = Array.from({ length: 6 }, (_, i) => `tcp://live${i}.example.test:11010`);
  const monitored = [...live, DEFAULT_PUBLIC_PEERS[0]];
  const status = { publicGroupList: [{ monitorList: monitored.map((name, id) => ({ id, name })) }] };
  const heartbeats = {
    heartbeatList: Object.fromEntries(monitored.map((_, id) => [id, [{ status: 1, ping: id }]]))
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () => url.includes('/heartbeat/') ? heartbeats : status
  }));

  assert.deepEqual(await discoverPublicPeers(), [...DEFAULT_PUBLIC_PEERS, ...live.slice(0, 3)]);
  assert.equal(fetchMock.mock.callCount(), 2);
  const custom = Array.from({ length: 5 }, (_, i) => `tcp://custom${i}.example.test:11010`);
  assert.deepEqual(await discoverPublicPeers({ customPeers: custom }), [...custom.slice(0, 3), ...DEFAULT_PUBLIC_PEERS]);
});

test('EasyTier client reports peer progress and distinguishes both timeout causes', async () => {
  for (const [peerIds, expectedError] of [
    [[], '无法连接公共组网节点，请检查本机网络或允许防火墙放行'],
    [['123', '123'], '已接入组网节点但未找到房主，请确认房主已开启跨网直连且房间号正确']
  ]) {
    const statuses = [];
    const manager = new EasyTierManager({ binaryPath: __filename, onStatus: (status) => statuses.push(status) });
    manager.launch = (_args, _signal, onPeer) => {
      for (const peerId of peerIds) onPeer(peerId);
      return { exited: new Promise(() => {}) };
    };
    const result = await manager.startClient({ roomCode: 'ABC123', skipRemoteFetch: true, timeoutMs: 20 });
    assert.deepEqual(result, { ok: false, error: expectedError });
    if (peerIds.length) assert.ok(statuses.some(({ state, connectedPeers }) => state === 'starting' && connectedPeers === 1));
    assert.equal(manager.getStatus().connectedPeers, peerIds.length ? 1 : 0);
  }
});

const assets = [
  { name: 'notes.txt' },
  { name: 'fallback.exe' },
  { name: 'HoldLab.exe' },
  { name: 'HoldLab-Setup.exe', browser_download_url: 'https://example.test/HoldLab-Setup.exe' }
];

test('compares SemVer precedence and picks installer or portable release assets', () => {
  assert.equal(compareVersions('v0.23.10', '0.23.2'), 1);
  assert.equal(compareVersions('0.23.0-rc.2', '0.23.0-rc.10'), -1);
  assert.equal(compareVersions('0.23.0-rc.10', '0.23.0'), -1);
  assert.equal(compareVersions('v0.23.0+build.1', '0.23.0+build.2'), 0);
  assert.equal(pickReleaseAsset(assets), assets[3]);
  assert.equal(pickReleaseAsset(assets, { preferPortable: true }), assets[2]);
  assert.equal(pickReleaseAsset(assets.slice(0, 2)), assets[1]);
  assert.equal(pickReleaseAsset(assets.slice(0, 1)), null);
  const setup = { name: 'HoldLab-Setup-v0.41.0.exe' };
  const portable = { name: 'HoldLab-v0.41.0.exe' };
  assert.equal(pickReleaseAsset([portable, ...assets, setup]), setup);
  assert.equal(pickReleaseAsset([setup, ...assets, portable], { preferPortable: true }), portable);
});

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('checks the latest GitHub release for a newer or current version', async (t) => {
  const release = {
    tag_name: 'v0.23.1', name: 'Phase 1 patch', body: 'Release notes', published_at: '2026-12-11T00:00:00Z',
    html_url: `https://github.com/${DEFAULT_REPO}/releases/tag/v0.23.1`, assets
  };
  let received;
  const apiBaseUrl = await listen(t, (req, res) => {
    received = req;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(release));
  });
  const currentVersion = '0.23.0';
  const service = new UpdateService({ currentVersion, apiBaseUrl, portableExePath: null });
  assert.deepEqual(await service.checkForUpdates(), {
    ok: true, hasUpdate: true, currentVersion, isPortable: false, latestVersion: release.tag_name,
    releaseName: release.name, notes: release.body, publishedAt: release.published_at,
    htmlUrl: release.html_url, asset: assets[3]
  });
  assert.equal(received.url, `/repos/${DEFAULT_REPO}/releases/latest`);
  assert.equal(received.headers['user-agent'], `HoldLab/${currentVersion}`);
  assert.equal(received.headers.accept, 'application/vnd.github+json');

  release.tag_name = `v${currentVersion}`;
  const latest = await service.checkForUpdates();
  assert.equal(latest.ok, true);
  assert.equal(latest.hasUpdate, false);
});

test('falls back to the first published prerelease and selects the portable asset', async (t) => {
  const draft = { tag_name: 'v1.0.0', draft: true, assets };
  const prerelease = { tag_name: 'v0.24.1-rc.1', draft: false, prerelease: true, assets };
  const requests = [];
  let releases = [draft, prerelease];
  const apiBaseUrl = await listen(t, (req, res) => {
    requests.push(req.url);
    if (req.url.endsWith('/latest')) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(releases));
  });
  const currentVersion = '0.24.0';
  const service = new UpdateService({ currentVersion, apiBaseUrl, portableExePath: 'HoldLab.exe' });
  const result = await service.checkForUpdates();
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestVersion, prerelease.tag_name);
  assert.equal(result.isPortable, true);
  assert.deepEqual(result.asset, assets[2]);
  assert.deepEqual(requests, [`/repos/${DEFAULT_REPO}/releases/latest`, `/repos/${DEFAULT_REPO}/releases?per_page=10`]);

  for (const unpublished of [[draft], []]) {
    releases = unpublished;
    assert.deepEqual(await service.checkForUpdates(), {
      ok: true, hasUpdate: false, currentVersion, isPortable: true, latestVersion: currentVersion,
      message: '当前已是最新版本（暂无已发布的安装程序）'
    });
  }
});

test('reports an inaccessible repository when both GitHub endpoints return 404', async (t) => {
  const requests = [];
  const apiBaseUrl = await listen(t, (req, res) => {
    requests.push(req.url);
    res.writeHead(404).end();
  });
  const currentVersion = '0.24.0';
  const service = new UpdateService({ currentVersion, apiBaseUrl, portableExePath: null });
  assert.deepEqual(await service.checkForUpdates(), {
    ok: false, currentVersion, isPortable: false,
    error: '无法获取版本信息：仓库当前可能为私有仓库或暂无访问权限（HTTP 404），请确认 GitHub 仓库已设为公开（Public）'
  });
  assert.deepEqual(requests, [`/repos/${DEFAULT_REPO}/releases/latest`, `/repos/${DEFAULT_REPO}/releases?per_page=10`]);
});

test('downloads a redirected installer with progress, verifies bytes, and passes it to the launcher', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'holdlab-update-'));
  t.after(() => fs.rm(downloadDir, { recursive: true, force: true }));
  const bytes = Buffer.from([0x4d, 0x5a, 0xff, 0x00, 0x12, 0x89]);
  const requests = [];
  const baseUrl = await listen(t, (req, res) => {
    requests.push(req.url);
    if (req.url === '/release') {
      res.writeHead(302, { Location: '/asset' }).end();
      return;
    }
    res.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
  });
  const launched = [];
  const updater = new UpdateService({
    currentVersion: '0.23.0', downloadDir,
    portableExePath: path.join(downloadDir, 'HoldLab.exe'),
    launcher: (filePath) => launched.push(filePath)
  });
  const progress = [];
  const fileName = 'HoldLab-Setup.exe';
  const filePath = path.join(downloadDir, fileName);
  const result = await updater.downloadUpdate({
    downloadUrl: `${baseUrl}/release`, fileName: `../${fileName}`, onProgress: (event) => progress.push(event)
  });
  assert.deepEqual(result, { ok: true, filePath, fileName, size: bytes.length });
  assert.deepEqual(requests, ['/release', '/asset']);
  assert.deepEqual(await fs.readFile(filePath), bytes);
  assert.deepEqual(await fs.readdir(downloadDir), [fileName]);
  assert.deepEqual(progress.at(-1), { received: bytes.length, total: bytes.length, percent: 100 });
  assert.deepEqual(await updater.installUpdate(filePath), { ok: true, mode: 'installer' });
  assert.deepEqual(launched, [filePath]);
});

test('tries GitHub and its mirrors in order, replacing a stale partial download', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'holdlab-update-'));
  t.after(() => fs.rm(downloadDir, { recursive: true, force: true }));
  const fileName = 'HoldLab.exe';
  const filePath = path.join(downloadDir, fileName);
  await fs.writeFile(`${filePath}.part`, 'stale');
  const downloadUrl = `https://github.com/${DEFAULT_REPO}/releases/download/v0.24.1/${fileName}`;
  const redirectedUrl = 'https://assets.example.test/HoldLab.exe';
  const bytes = Buffer.from([0x4d, 0x5a, 0x04, 0x01]);
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    switch (url.href) {
      case downloadUrl: return new Response('unavailable', { status: 503 });
      case `https://gh-proxy.com/${downloadUrl}`: throw new Error('connection failed');
      case `https://ghfast.top/${downloadUrl}`: return Response.redirect(redirectedUrl);
      case redirectedUrl: return new Response(bytes, { headers: { 'Content-Length': bytes.length } });
      default: throw new Error(`Unexpected URL ${url.href}`);
    }
  });
  const updater = new UpdateService({ currentVersion: '0.24.0', downloadDir, portableExePath: null });
  assert.deepEqual(await updater.downloadUpdate({ downloadUrl, fileName }), {
    ok: true, filePath, fileName, size: bytes.length
  });
  assert.deepEqual(fetchMock.mock.calls.map(({ arguments: [url] }) => url.href), [
    downloadUrl, `https://gh-proxy.com/${downloadUrl}`, `https://ghfast.top/${downloadUrl}`, redirectedUrl
  ]);
  assert.deepEqual(await fs.readFile(filePath), bytes);
  assert.deepEqual(await fs.readdir(downloadDir), [fileName]);
});

test('detects the portable executable, stages its update separately, and launches an in-place updater', async (t) => {
  const downloadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'holdlab-update-'));
  t.after(() => fs.rm(downloadDir, { recursive: true, force: true }));
  const fileName = 'HoldLab.exe';
  const portableExePath = path.join(downloadDir, fileName);
  const previousPortablePath = process.env.PORTABLE_EXECUTABLE_FILE;
  process.env.PORTABLE_EXECUTABLE_FILE = portableExePath;
  t.after(() => {
    if (previousPortablePath === undefined) delete process.env.PORTABLE_EXECUTABLE_FILE;
    else process.env.PORTABLE_EXECUTABLE_FILE = previousPortablePath;
  });
  await fs.writeFile(portableExePath, 'old version');
  const baseUrl = await listen(t, (_req, res) => res.writeHead(200).end('new version'));
  const launched = [];
  const updater = new UpdateService({
    currentVersion: '0.24.0', downloadDir,
    launcher: () => assert.fail('expected portable launcher'),
    portableLauncher: (scriptPath, paths) => launched.push({ scriptPath, paths })
  });
  assert.equal(updater.isPortable, true);
  const download = await updater.downloadUpdate({ downloadUrl: `${baseUrl}/${fileName}`, fileName });
  assert.deepEqual(download, {
    ok: true, filePath: path.join(downloadDir, 'HoldLab-updates', fileName), fileName, size: 11
  });
  assert.equal(await fs.readFile(portableExePath, 'utf8'), 'old version');
  assert.equal(await fs.readFile(download.filePath, 'utf8'), 'new version');
  assert.deepEqual(await updater.installUpdate(download.filePath), { ok: true, mode: 'portable' });
  assert.equal(launched.length, 1);
  const [{ scriptPath, paths }] = launched;
  assert.deepEqual(paths, { source: download.filePath, target: portableExePath });
  assert.equal(path.dirname(scriptPath), downloadDir);
  assert.equal(path.extname(scriptPath), '.cmd');
  const script = await fs.readFile(scriptPath, 'utf8');
  assert.ok(script.includes('chcp 65001'));
  assert.ok(script.includes('ping -n 3 127.0.0.1'));
  assert.ok(script.includes('move /Y "%HOLDLAB_UPDATE_SOURCE%" "%HOLDLAB_UPDATE_TARGET%"'));
  assert.ok(script.includes('start "" /b "%HOLDLAB_UPDATE_TARGET%"'));
  assert.ok(script.includes('del /f /q "%~f0"'));
});
