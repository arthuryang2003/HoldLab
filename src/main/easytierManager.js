'use strict';

const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync } = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { DEFAULT_PORT, formatRoomShareCode } = require('../shared/protocol');

const HOST_VIRTUAL_IP = '10.144.144.1';
const HOST_MAPPED_IP = '10.144.145.1';
const DEFAULT_PUBLIC_PEERS = Object.freeze([
  'tcp://183.230.36.171:11010',
  'tcp://et.sumnight.top:11010',
  'tcp://et-cn-02.kivotos.online:11010',
  'tcp://225284.xyz:11010',
  'tcp://easytier.weiai.org.cn:11010',
  'wss://et.chinokou.cn'
]);
const PEER_STATUS_ORIGIN = 'https://info.qtet.cn/uptime/api/status-page';
const CACHE_DURATION_MS = 5 * 60 * 1000;
const MAX_PUBLIC_PEERS = 9;
const DEFAULT_LISTENER = 'udp://0.0.0.0:0';
const HOST_STARTUP_GRACE_MS = 5000;
const MISSING_BINARY = '未找到内置 EasyTier 组件';
const NO_PEERS_TIMEOUT = '无法连接公共组网节点，请检查本机网络或允许防火墙放行';
const NO_HOST_TIMEOUT = '已接入组网节点但未找到房主，请确认房主已开启跨网直连且房间号正确';
const CANCELLED = '跨网直连操作已取消';
let peerCache;

function normalizeRoomCode(roomCode) {
  return String(roomCode || '').trim().toUpperCase();
}

function deriveEasyTierCredentials(roomCode) {
  const code = normalizeRoomCode(roomCode);
  return {
    networkName: 'holdlab-v1-' + code.toLowerCase(),
    networkSecret: createHash('sha256').update('holdlab-p2p-mesh-secret-v1:' + code).digest('hex').slice(0, 24)
  };
}

function parsePeer(value) {
  if (!/^(?:tcp|udp|ws|wss):\/\//i.test(value) || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password && !url.hash) return value;
  } catch {
    // A malformed address cannot be passed to EasyTier.
  }
  return null;
}

async function fetchLivePeers(timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const data = Promise.all(['/easytier', '/heartbeat/easytier'].map(async (endpoint) => {
      const response = await fetch(PEER_STATUS_ORIGIN + endpoint, { signal: controller.signal });
      if (!response.ok) throw new Error('Unable to load public peer status');
      return response.json();
    }));
    const result = await Promise.race([data, timeout]);
    if (!result) return [];
    const [statusPage, heartbeatPage] = result;
    const monitors = statusPage.publicGroupList.flatMap((group) => group.monitorList);
    const peers = monitors.flatMap(({ id, name }) => {
      if (typeof name !== 'string' || name.includes('禁中转')) return [];
      const heartbeat = heartbeatPage.heartbeatList[id]?.at(-1);
      if (heartbeat?.status !== 1) return [];
      const urls = name.match(/(?:tcp|udp|wss?):\/\/(?:\[[\da-f:.]+\]|[\w.-]+)(?::\d+)?(?:[/?][^\s,，;；)）>”"']*)?/gi) || [];
      const ping = typeof heartbeat.ping === 'number' ? heartbeat.ping : Infinity;
      return urls.map(parsePeer).filter(Boolean).map((url) => ({ url, ping }));
    });
    const urls = peers.sort((a, b) => a.ping - b.ping).map(({ url }) => url);
    peerCache = { urls, expires: Date.now() + CACHE_DURATION_MS };
    return urls;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function discoverPublicPeers({
  customPeers,
  timeoutMs = 2500,
  skipRemoteFetch = false,
  exclusiveCustom = false
} = {}) {
  const entries = Array.isArray(customPeers) ? customPeers : String(customPeers || '').split(/[,，\s]+/);
  const custom = new Set(entries.filter((entry) => typeof entry === 'string').map((entry) => parsePeer(entry.trim())).filter(Boolean));
  if (exclusiveCustom && custom.size) return [...custom].slice(0, MAX_PUBLIC_PEERS);
  // Reserve space for the shared anchors even when many custom peers are supplied.
  let extraSlots = MAX_PUBLIC_PEERS - DEFAULT_PUBLIC_PEERS.length;
  const preferred = [...custom].filter((peer) => {
    if (DEFAULT_PUBLIC_PEERS.includes(peer)) return true;
    if (extraSlots === 0) return false;
    extraSlots -= 1;
    return true;
  });
  const live = skipRemoteFetch === true
    ? []
    : peerCache?.expires > Date.now() ? peerCache.urls : await fetchLivePeers(timeoutMs);
  return [...new Set([...preferred, ...DEFAULT_PUBLIC_PEERS, ...live])].slice(0, MAX_PUBLIC_PEERS);
}

function resolveBinaryPath() {
  const packaged = process.resourcesPath && path.join(process.resourcesPath, 'easytier', 'easytier-core.exe');
  const development = path.join(__dirname, '..', '..', 'vendor', 'easytier', 'easytier-core.exe');
  return [packaged, development].find((candidate) => candidate && existsSync(candidate)) || null;
}

function idleStatus() {
  return {
    role: null,
    state: 'idle',
    connectedPeers: 0,
    peers: [],
    roomCode: null,
    shareCode: null,
    localPort: null,
    error: null
  };
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function probeHoldLab(url, timeoutMs, signal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const request = http.get(url, { signal, agent: false }, (response) => {
      if (response.statusCode !== 200) {
        finish(false);
        return;
      }
      response.setEncoding('utf8');
      let tail = '';
      response.on('data', (chunk) => {
        const text = tail + chunk;
        if (text.includes('HoldLab')) finish(true);
        tail = text.slice(-6);
      });
      response.on('end', () => finish(false));
      response.on('error', () => finish(false));
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
    request.on('error', () => finish(false));

    function finish(ready) {
      clearTimeout(timer);
      resolve(ready);
      request.destroy();
    }
  });
}

function commonArgs(roomCode, listeners, peers) {
  const { networkName, networkSecret } = deriveEasyTierCredentials(roomCode);
  return [
    '--network-name', networkName, '--network-secret', networkSecret,
    ...listeners.flatMap((listener) => ['-l', listener]),
    '--rpc-portal', '0', '--no-tun', '--use-smoltcp', '--disable-upnp',
    ...peers.flatMap((peer) => ['-p', peer])
  ];
}

function killTreeArgs(pid) {
  return ['/PID', String(pid), '/T', '/F'];
}

function terminate(proc) {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once('exit', resolve);
    const fallback = () => {
      if (proc.exitCode === null && proc.signalCode === null && !proc.kill()) resolve();
    };
    if (process.platform !== 'win32') {
      fallback();
      return;
    }
    const kill = childProcess.spawn('taskkill.exe', killTreeArgs(proc.pid), { windowsHide: true, stdio: 'ignore' });
    kill.once('error', fallback);
    kill.once('exit', (code) => {
      if (code !== 0) fallback();
    });
  });
}

class EasyTierManager {
  constructor({ binaryPath = resolveBinaryPath(), onStatus } = {}) {
    this.binaryPath = binaryPath;
    this.onStatus = onStatus;
    this.proc = null;
    this.operation = new AbortController();
    this.stopping = Promise.resolve();
    this.status = idleStatus();
  }

  getStatus() {
    return { ...this.status, peers: [...this.status.peers] };
  }

  updateStatus(fields) {
    this.status = { ...this.status, ...fields };
    this.onStatus?.(this.getStatus());
  }

  reset(preserveStatus = false) {
    this.operation.abort();
    this.operation = new AbortController();
    const proc = this.proc;
    this.proc = null;
    if (!preserveStatus) this.status = idleStatus();
    return proc;
  }

  beginStop(preserveStatus = false) {
    const proc = this.reset(preserveStatus);
    const { signal } = this.operation;
    if (proc) this.stopping = terminate(proc);
    const stopped = this.stopping;
    if (!preserveStatus) this.updateStatus({});
    return { signal, stopped };
  }

  stop() {
    return this.beginStop().stopped;
  }

  stopSync() {
    // A tree kill started by stop() is already running independently.
    const proc = this.reset();
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      const stopped = process.platform === 'win32'
        && childProcess.spawnSync('taskkill.exe', killTreeArgs(proc.pid), { windowsHide: true, stdio: 'ignore' }).status === 0;
      if (!stopped) proc.kill();
    }
    this.updateStatus({});
  }

  async prepare(role, roomCode, peerOptions) {
    const { signal, stopped } = this.beginStop();
    await stopped;
    if (signal.aborted) return { ok: false, error: CANCELLED };
    this.updateStatus({ role, roomCode, state: 'starting' });
    if (signal.aborted) return { ok: false, error: CANCELLED };
    if (!this.binaryPath || !existsSync(this.binaryPath)) return this.fail(MISSING_BINARY);
    const peers = await discoverPublicPeers(peerOptions);
    if (signal.aborted) return { ok: false, error: CANCELLED };
    this.updateStatus({ peers });
    return { ok: true, peers, signal };
  }

  fail(error) {
    this.updateStatus({ state: 'error', error });
    return { ok: false, error };
  }

  launch(args, signal, onPeer, onUnexpectedExit = (error) => this.fail(error)) {
    const proc = childProcess.spawn(this.binaryPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.proc = proc;
    let spawnedAt;
    let lastStderr = '';
    let pendingStderr = '';
    const exited = new Promise((resolve) => {
      const onExit = (error, uptime) => {
        if (this.proc === proc) {
          this.proc = null;
          if (!signal.aborted) onUnexpectedExit(error, uptime);
        }
        resolve();
      };
      proc.once('error', (error) => onExit(`EasyTier 启动失败：${error.message}`));
      proc.once('exit', (code) => {
        const uptime = performance.now() - spawnedAt;
        if (code === 3221225781 || code === -1073741515) {
          onExit('EasyTier 缺少系统依赖组件（Packet.dll），请重新安装最新版 HoldLab', uptime);
          return;
        }
        const reportExit = () => {
          const detail = pendingStderr.trim().slice(0, 160) || lastStderr;
          const message = `EasyTier 已退出（${code ?? '已终止'}）`;
          onExit(detail ? `${message}：${detail}` : message, uptime);
        };
        // The exit event can arrive before the last stderr chunk.
        if (proc.stderr.readableEnded || proc.stderr.closed) reportExit();
        else proc.stderr.once('close', reportExit);
      });
    });
    const spawned = new Promise((resolve) => {
      proc.once('spawn', () => {
        spawnedAt = performance.now();
        resolve(true);
      });
      proc.once('error', () => resolve(false));
    });
    for (const stream of [proc.stdout, proc.stderr]) {
      const isStderr = stream === proc.stderr;
      // EasyTier can split one event across multiple chunks.
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        if (signal.aborted || this.proc !== proc) return;
        const lines = (pending + chunk).split(/\r?\n/);
        pending = lines.pop().slice(-4096);
        if (isStderr) pendingStderr = pending;
        for (const line of lines) {
          if (signal.aborted) break;
          if (isStderr) {
            const detail = line.trim();
            if (detail) lastStderr = detail.slice(0, 160);
          }
          if (onPeer && /new peer (?:connection )?added/i.test(line)) {
            onPeer(line.match(/\b(?:dst_)?peer_id=(\d+)/i)?.[1]
              || line.match(/\bdst_peer_id:\s*(\d+)/i)?.[1]);
          }
        }
      });
    }
    return { spawned, exited };
  }

  async startHost({
    roomCode, roomPort = DEFAULT_PORT, listeners, maxStartupRetries = 2, retryDelayMs = 1200, ...peerOptions
  } = {}) {
    const code = normalizeRoomCode(roomCode);
    const setup = await this.prepare('host', code, peerOptions);
    if (!setup.ok) return setup;
    const { peers, signal } = setup;
    if (signal.aborted) return { ok: false, error: CANCELLED };
    this.updateStatus({ shareCode: formatRoomShareCode(code, roomPort, 'easytier') });
    if (signal.aborted) return { ok: false, error: CANCELLED };
    const args = [
      ...commonArgs(code, Array.isArray(listeners) ? listeners : [DEFAULT_LISTENER], peers),
      '-i', HOST_VIRTUAL_IP,
      '-n', `127.0.0.1/32->${HOST_MAPPED_IP}/32`
    ];
    const launchHost = (retriesLeft) => {
      if (signal.aborted) return false;
      const connected = new Set();
      const onPeer = (peerId) => {
        if (peerId && connected.has(peerId)) return;
        if (peerId) connected.add(peerId);
        this.updateStatus({ state: 'ready', connectedPeers: this.status.connectedPeers + 1 });
      };
      const onUnexpectedExit = (error, uptime) => {
        const canRetry = uptime !== undefined && retriesLeft > 0
          && (this.status.state !== 'ready' || uptime < HOST_STARTUP_GRACE_MS);
        if (!canRetry) {
          this.fail(error);
          return;
        }
        this.updateStatus({ state: 'starting', connectedPeers: 0 });
        void delay(retryDelayMs, undefined, { signal }).then(
          () => launchHost(retriesLeft - 1),
          () => {} // Cancellation ends the retry delay.
        );
      };
      try {
        return this.launch(args, signal, onPeer, onUnexpectedExit).spawned;
      } catch (error) {
        this.fail(`EasyTier 启动失败：${error.message}`);
        return false;
      }
    };
    const started = await launchHost(maxStartupRetries);
    if (signal.aborted) return { ok: false, error: CANCELLED };
    if (!started || this.status.state === 'error') return { ok: false, error: this.status.error };
    return { ok: true, ...this.getStatus() };
  }

  async startClient({ roomCode, targetPort = DEFAULT_PORT, timeoutMs = 30000, ...peerOptions } = {}) {
    const code = normalizeRoomCode(roomCode);
    const setup = await this.prepare('client', code, peerOptions);
    if (!setup.ok) return setup;
    const { peers, signal } = setup;
    let localPort;
    try {
      localPort = await findFreePort();
    } catch {
      if (signal.aborted) return { ok: false, error: CANCELLED };
      return this.fail('无法分配跨网直连本地端口');
    }
    if (signal.aborted) return { ok: false, error: CANCELLED };
    const localUrl = `ws://127.0.0.1:${localPort}`;
    const probeUrl = `http://127.0.0.1:${localPort}`;
    this.updateStatus({ localPort });
    if (signal.aborted) return { ok: false, error: CANCELLED };
    const connected = new Set();
    let exited;
    try {
      ({ exited } = this.launch([
        ...commonArgs(code, [DEFAULT_LISTENER], peers),
        '-d', '--port-forward', `tcp://127.0.0.1:${localPort}/${HOST_MAPPED_IP}:${targetPort}`
      ], signal, (peerId) => {
        if (peerId && connected.has(peerId)) return;
        if (peerId) connected.add(peerId);
        this.updateStatus({ connectedPeers: this.status.connectedPeers + 1 });
      }));
    } catch (error) {
      return this.fail(`EasyTier 启动失败：${error.message}`);
    }
    const deadline = Date.now() + timeoutMs;
    const probeController = new AbortController();
    const cancelProbe = () => probeController.abort();
    signal.addEventListener('abort', cancelProbe, { once: true });
    exited.then(cancelProbe);
    try {
      while (!probeController.signal.aborted && Date.now() < deadline) {
        const nextProbe = Date.now() + 400;
        const ready = await probeHoldLab(probeUrl, Math.min(1500, deadline - Date.now()), probeController.signal);
        if (ready && !probeController.signal.aborted) {
          this.updateStatus({ state: 'ready' });
          if (signal.aborted) return { ok: false, error: CANCELLED };
          return { ok: true, localUrl, localPort, roomCode: code, peers };
        }
        if (probeController.signal.aborted) break;
        const delay = Math.max(0, Math.min(nextProbe, deadline) - Date.now());
        if (delay) {
          await new Promise((resolve) => {
            const resume = () => {
              clearTimeout(timer);
              probeController.signal.removeEventListener('abort', resume);
              resolve();
            };
            const timer = setTimeout(resume, delay);
            probeController.signal.addEventListener('abort', resume, { once: true });
          });
        }
      }
    } finally {
      signal.removeEventListener('abort', cancelProbe);
    }
    if (signal.aborted) return { ok: false, error: CANCELLED };
    if (this.status.state === 'error') return { ok: false, error: this.status.error };
    const error = this.status.connectedPeers > 0 ? NO_HOST_TIMEOUT : NO_PEERS_TIMEOUT;
    const { signal: stoppedSignal, stopped } = this.beginStop(true);
    await stopped;
    if (stoppedSignal.aborted) return { ok: false, error: CANCELLED };
    return this.fail(error);
  }
}

module.exports = {
  EasyTierManager,
  deriveEasyTierCredentials,
  discoverPublicPeers,
  DEFAULT_PUBLIC_PEERS,
  HOST_VIRTUAL_IP,
  HOST_MAPPED_IP,
  resolveBinaryPath
};
