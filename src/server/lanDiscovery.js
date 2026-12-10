'use strict';

const dgram = require('dgram');
const os = require('os');

const DISCOVERY_PORT = 37899;
const FIND_PREFIX = 'HOLDLAB_FIND:';
const FOUND_TYPE = 'HOLDLAB_FOUND';
const RETRY_DELAY_MS = 250;

class LanDiscoveryResponder {
  constructor({ roomCode, roomPort, discoveryPort = DISCOVERY_PORT }) {
    this.roomCode = roomCode.toUpperCase();
    this.discoveryPort = discoveryPort;
    this.reply = Buffer.from(JSON.stringify({ type: FOUND_TYPE, roomCode: this.roomCode, port: roomPort }));
    this.socket = null;
  }

  start() {
    if (this.socket) return Promise.resolve();

    return new Promise((resolve) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = socket;
      socket.on('message', (message, sender) => {
        const query = message.toString('utf8');
        if (this.socket !== socket || !query.startsWith(FIND_PREFIX) ||
            query.slice(FIND_PREFIX.length).toUpperCase() !== this.roomCode) return;
        socket.send(this.reply, sender.port, sender.address, () => {});
      });
      socket.on('error', () => {
        if (this.socket === socket) this.stop();
      });
      socket.once('close', resolve);
      socket.once('listening', () => {
        socket.unref();
        resolve();
      });

      try {
        socket.bind(this.discoveryPort);
      } catch (_) {
        this.stop().then(resolve);
      }
    });
  }

  stop() {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        socket.close(resolve);
      } catch (_) {
        resolve();
      }
    });
  }
}

function getDiscoveryTargets() {
  const targets = new Set(['127.0.0.1', '255.255.255.255']);
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const { address, family, internal, netmask } of interfaces) {
      if ((family !== 'IPv4' && family !== 4) || internal || !netmask) continue;
      const mask = netmask.split('.').map(Number);
      const broadcast = address.split('.').map((part, index) => Number(part) | (255 ^ mask[index]));
      targets.add(broadcast.join('.'));
    }
  }
  return targets;
}

function discoverRoomOnLan({ roomCode, timeoutMs = 800, discoveryPort = DISCOVERY_PORT }) {
  const code = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
  if (!code || !Number.isInteger(discoveryPort) || discoveryPort < 1 || discoveryPort > 65535) {
    return Promise.resolve({ found: false });
  }

  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const query = Buffer.from(`${FIND_PREFIX}${code}`);
    const targets = getDiscoveryTargets();
    let finished = false;
    let retryTimer;
    const timeout = setTimeout(() => finish({ found: false }), timeoutMs);

    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(retryTimer);
      try {
        socket.close(() => resolve(result));
      } catch (_) {
        resolve(result);
      }
    }

    function sendQuery() {
      for (const target of targets) socket.send(query, discoveryPort, target, () => {});
    }

    socket.on('error', () => finish({ found: false }));
    socket.on('message', (message, sender) => {
      let reply;
      try {
        reply = JSON.parse(message.toString('utf8'));
      } catch (_) {
        return;
      }
      if (reply?.type !== FOUND_TYPE || typeof reply.roomCode !== 'string' ||
          reply.roomCode.toUpperCase() !== code || !Number.isInteger(reply.port) ||
          reply.port < 1 || reply.port > 65535) return;
      const host = sender.address;
      const port = reply.port;
      finish({ found: true, host, port, wsUrl: `ws://${host}:${port}`, roomCode: code });
    });
    socket.once('listening', () => {
      if (finished) return;
      try {
        socket.setBroadcast(true);
      } catch (_) {
        // Loopback discovery can still work if the system disallows broadcasts.
      }
      sendQuery();
      retryTimer = setTimeout(sendQuery, RETRY_DELAY_MS);
    });
    try {
      socket.bind(0);
    } catch (_) {
      finish({ found: false });
    }
  });
}

module.exports = { DISCOVERY_PORT, LanDiscoveryResponder, discoverRoomOnLan };
