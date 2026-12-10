'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');
const { RELAY_MSG, isRoomCodeOnly } = require('../shared/protocol');

const DEFAULT_PORT = 37900;

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

class RelayServer {
  constructor({ port = DEFAULT_PORT, host = '0.0.0.0', heartbeatIntervalMs = 30000 } = {}) {
    this.port = port;
    this.host = host;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.rooms = new Map();
  }

  async start() {
    if (this.stopping) await this.stopping;
    if (this.starting) return this.starting;
    this.httpServer = http.createServer((request, response) => {
      if (request.method !== 'GET' || request.url !== '/health') {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok: true, rooms: this.rooms.size }));
    });
    this.wss = new WebSocketServer({ server: this.httpServer, maxPayload: 1024 * 1024 });
    this.wss.on('connection', (ws) => this._onConnection(ws));
    this.httpServer.on('error', () => {});
    this.wss.on('error', () => {});
    this.starting = new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(this.port, this.host, () => {
        this.httpServer.removeListener('error', reject);
        this.heartbeat = setInterval(() => this._heartbeat(), this.heartbeatIntervalMs);
        this.heartbeat.unref();
        resolve(this.getInfo());
      });
    });
    try {
      return await this.starting;
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  getInfo() {
    const address = this.httpServer?.address();
    if (!address) return null;
    const { port } = address;
    const host = this.host === '0.0.0.0' ? '127.0.0.1' : this.host === '::' ? '::1' : this.host;
    const wsUrl = `ws://${host.includes(':') ? `[${host}]` : host}:${port}`;
    return { port, host: this.host, wsUrl, url: wsUrl };
  }

  async stop() {
    if (this.stopping) return this.stopping;
    const server = this.httpServer;
    if (!server) return;
    this.stopping = (async () => {
      await this.starting?.catch(() => {});
      clearInterval(this.heartbeat);
      for (const ws of this.wss.clients) ws.terminate();
      await new Promise((resolve) => this.wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
      this.rooms.clear();
      this.wss = null;
      this.httpServer = null;
      this.starting = null;
    })();
    try {
      await this.stopping;
    } finally {
      this.stopping = null;
    }
  }

  _onConnection(ws) {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this._removeSocket(ws));
    ws.on('message', (data) => this._onMessage(ws, data));
  }

  _heartbeat() {
    for (const ws of this.wss.clients) {
      if (!ws.alive) {
        ws.terminate();
      } else if (ws.readyState === WebSocket.OPEN) {
        ws.alive = false;
        ws.ping();
      }
    }
  }

  _error(ws, code, message) {
    send(ws, { type: RELAY_MSG.ERROR, code, message });
  }

  _onMessage(ws, data) {
    if (ws.readyState !== WebSocket.OPEN) return;
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (_) {
      this._error(ws, 'bad_message', 'Invalid JSON');
      return;
    }
    switch (message?.type) {
      case RELAY_MSG.PING:
        send(ws, { type: RELAY_MSG.PONG });
        break;
      case RELAY_MSG.PONG:
        ws.alive = true;
        break;
      case RELAY_MSG.REGISTER_HOST:
        this._registerHost(ws, message);
        break;
      case RELAY_MSG.JOIN_ROOM:
        this._joinRoom(ws, message);
        break;
      case RELAY_MSG.FORWARD:
        this._forward(ws, message);
        break;
      case RELAY_MSG.CLOSE_CLIENT:
        this._closeClient(ws, message);
        break;
      default:
        this._error(ws, 'bad_message', 'Unknown relay message');
    }
  }

  _registerHost(ws, { roomCode, hostKey }) {
    if (ws.room || !isRoomCodeOnly(roomCode) || typeof hostKey !== 'string' || !hostKey.trim()) {
      this._error(ws, 'bad_registration', 'Invalid host registration');
      return;
    }
    roomCode = roomCode.trim().toUpperCase();
    const previous = this.rooms.get(roomCode);
    if (previous && previous.hostKey !== hostKey) {
      this._error(ws, 'room_code_in_use', 'Room code is already registered');
      return;
    }
    if (previous) {
      this._removeSocket(previous.host);
      previous.host.close(4000, 'replaced');
    }
    const room = { roomCode, hostKey, host: ws, clients: new Map() };
    ws.room = room;
    this.rooms.set(roomCode, room);
    send(ws, { type: RELAY_MSG.HOST_REGISTERED, roomCode });
  }

  _joinRoom(ws, { roomCode }) {
    if (ws.room || !isRoomCodeOnly(roomCode)) {
      this._error(ws, 'bad_join', 'Invalid relay room join');
      return;
    }
    roomCode = roomCode.trim().toUpperCase();
    const room = this.rooms.get(roomCode);
    if (!room || room.host.readyState !== WebSocket.OPEN) {
      this._error(ws, 'room_not_found', 'Relay room is unavailable');
      return;
    }
    const clientId = randomUUID();
    ws.room = room;
    ws.clientId = clientId;
    room.clients.set(clientId, ws);
    send(room.host, { type: RELAY_MSG.CLIENT_JOINED, clientId });
    send(ws, { type: RELAY_MSG.RELAY_READY, roomCode });
  }

  _forward(ws, { clientId, payload }) {
    const room = ws.room;
    if (!room || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
      this._error(ws, 'bad_forward', 'Invalid relay forward');
      return;
    }
    if (ws === room.host) {
      const guest = room.clients.get(clientId);
      if (guest) send(guest, { type: RELAY_MSG.FORWARD, payload });
      return;
    }
    send(room.host, { type: RELAY_MSG.FORWARD, clientId: ws.clientId, payload });
  }

  _closeClient(ws, { clientId, code, reason }) {
    if (ws.room?.host !== ws) {
      this._error(ws, 'forbidden', 'Only the room host can close clients');
      return;
    }
    const guest = ws.room.clients.get(clientId);
    if (!guest) return;
    this._removeSocket(guest);
    const standardCode = code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code);
    const privateCode = code >= 3000 && code <= 4999;
    if (!Number.isInteger(code) || (!standardCode && !privateCode)) code = 1000;
    if (typeof reason !== 'string' || Buffer.byteLength(reason) > 123) reason = '';
    guest.close(code, reason);
  }

  _removeSocket(ws) {
    const room = ws.room;
    if (!room) return;
    ws.room = null;
    if (ws !== room.host) {
      room.clients.delete(ws.clientId);
      send(room.host, { type: RELAY_MSG.CLIENT_LEFT, clientId: ws.clientId });
      return;
    }
    this.rooms.delete(room.roomCode);
    for (const client of room.clients.values()) {
      client.room = null;
      client.close(4001, 'host disconnected');
    }
    room.clients.clear();
  }
}

if (require.main === module) {
  const relay = new RelayServer({ port: Number(process.env.PORT || DEFAULT_PORT) });
  relay.start().then(({ host, port }) => {
    console.log(`HoldLab relay listening on ${host}:${port}`);
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  process.once('SIGINT', () => relay.stop());
  process.once('SIGTERM', () => relay.stop());
}

module.exports = { RelayServer };
