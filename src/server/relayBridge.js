'use strict';

const { EventEmitter } = require('node:events');
const { WebSocket } = require('ws');
const { RELAY_MSG } = require('../shared/protocol');

class VirtualRelaySocket extends EventEmitter {
  constructor(bridge, clientId) {
    super();
    this.bridge = bridge;
    this.clientId = clientId;
    this.readyState = WebSocket.OPEN;
  }

  send(data) {
    if (this.readyState !== WebSocket.OPEN) return;
    const payload = JSON.parse(data.toString());
    this.bridge._send({ type: RELAY_MSG.FORWARD, clientId: this.clientId, payload });
  }

  close(code = 1000, reason = '') {
    if (this.readyState !== WebSocket.OPEN) return;
    this.bridge._send({ type: RELAY_MSG.CLOSE_CLIENT, clientId: this.clientId, code, reason });
    this._remoteClose(code, reason);
  }

  terminate() {
    this.close(4001, 'connection terminated');
  }

  _remoteClose(code = 1006, reason = '') {
    if (this.readyState !== WebSocket.OPEN) return;
    this.readyState = WebSocket.CLOSED;
    this.bridge.clients.delete(this.clientId);
    this.emit('close', code, Buffer.from(reason));
  }
}

class HostRelayBridge {
  constructor({ relayUrl, roomCode, hostKey, roomServer, reconnectDelayMs = 1000 }) {
    this.relayUrl = relayUrl;
    this.roomCode = roomCode;
    this.hostKey = hostKey;
    this.roomServer = roomServer;
    this.reconnectDelayMs = reconnectDelayMs;
    this.relayConnected = false;
    this.relayError = null;
    this.clients = new Map();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.relayError = null;
    this._connect();
  }

  stop() {
    this.running = false;
    clearTimeout(this.retry);
    clearTimeout(this.registrationTimeout);
    clearTimeout(this.heartbeatTimeout);
    const ws = this.ws;
    this.ws = null;
    this.relayConnected = false;
    this.relayError = null;
    for (const client of this.clients.values()) client._remoteClose();
    ws?.terminate();
  }

  getStatus() {
    return { relayConnected: this.relayConnected, relayError: this.relayError };
  }

  _connect() {
    let ws;
    try {
      ws = new WebSocket(this.relayUrl, { handshakeTimeout: 10000, maxPayload: 1024 * 1024 });
    } catch (error) {
      this.relayError = error.message;
      this._retry();
      return;
    }
    this.ws = ws;
    const resetHeartbeat = () => {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = setTimeout(() => {
        this.relayError = 'Relay heartbeat timed out';
        ws.terminate();
      }, 70000);
      this.heartbeatTimeout.unref();
    };
    ws.on('open', () => {
      if (ws !== this.ws) return;
      resetHeartbeat();
      this._send({ type: RELAY_MSG.REGISTER_HOST, roomCode: this.roomCode, hostKey: this.hostKey });
      this.registrationTimeout = setTimeout(() => {
        this.relayError = 'Relay registration timed out';
        ws.terminate();
      }, 10000);
      this.registrationTimeout.unref();
    });
    ws.on('message', (data) => {
      if (ws === this.ws) this._onMessage(data);
    });
    ws.on('ping', () => {
      if (ws === this.ws) resetHeartbeat();
    });
    ws.on('error', (error) => {
      if (ws === this.ws) this.relayError = error.message;
    });
    ws.on('close', (code, reason) => {
      if (ws !== this.ws) return;
      clearTimeout(this.registrationTimeout);
      clearTimeout(this.heartbeatTimeout);
      this.ws = null;
      this.relayConnected = false;
      this.relayError ||= reason.toString() || 'Relay disconnected';
      for (const client of this.clients.values()) client._remoteClose();
      if (code !== 4000 || reason.toString() !== 'replaced') this._retry();
      else this.running = false;
    });
  }

  _retry() {
    if (!this.running) return;
    this.retry = setTimeout(() => this._connect(), this.reconnectDelayMs);
    this.retry.unref();
  }

  _send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  _onMessage(data) {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (_) {
      return;
    }
    if (message?.type === RELAY_MSG.PING) {
      this._send({ type: RELAY_MSG.PONG });
      return;
    }
    if (message?.type === RELAY_MSG.ERROR) {
      this.relayError = message.message || message.code || 'Relay error';
      if (!this.relayConnected) this.ws.terminate();
      return;
    }
    if (message?.type === RELAY_MSG.HOST_REGISTERED) {
      clearTimeout(this.registrationTimeout);
      this.relayConnected = true;
      this.relayError = null;
      return;
    }
    if (!this.relayConnected || typeof message?.clientId !== 'string') return;
    const client = this.clients.get(message.clientId);
    switch (message.type) {
      case RELAY_MSG.CLIENT_JOINED:
        if (!client) {
          const socket = new VirtualRelaySocket(this, message.clientId);
          this.clients.set(message.clientId, socket);
          this.roomServer._onConnection(socket);
        }
        break;
      case RELAY_MSG.FORWARD:
        if (client && Object.hasOwn(message, 'payload')) client.emit('message', JSON.stringify(message.payload));
        break;
      case RELAY_MSG.CLIENT_LEFT:
        client?._remoteClose();
        break;
    }
  }
}

module.exports = { HostRelayBridge, VirtualRelaySocket };
