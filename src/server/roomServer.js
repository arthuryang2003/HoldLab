'use strict';

const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const protocol = require('../shared/protocol');
const network = require('./network');

const { ERROR_CODES, CLIENT_MSG, SERVER_MSG, DEFAULT_CONFIG, DEFAULT_PORT } = protocol;
const PORT_RETRIES = 10;
const MAX_NICKNAME = 16;

function sanitizeNickname(raw, fallback) {
  const s = typeof raw === 'string' ? raw.trim().slice(0, MAX_NICKNAME) : '';
  return s || fallback;
}

/**
 * RoomServer: hosts one poker table over WebSocket (see contract §3, §4).
 * The PokerEngine is authoritative; this class only routes messages,
 * manages seats/tokens/connections and sends per-seat views.
 */
class RoomServer {
  constructor(opts = {}) {
    this.opts = opts;
    this.host = opts.host || '0.0.0.0';
    this.requestedPort = opts.port === undefined || opts.port === null ? DEFAULT_PORT : Number(opts.port);
    this.config = {
      smallBlind: opts.smallBlind || DEFAULT_CONFIG.smallBlind,
      bigBlind: opts.bigBlind || DEFAULT_CONFIG.bigBlind,
      startingStack: opts.startingStack || DEFAULT_CONFIG.startingStack,
      maxSeats: opts.maxSeats || DEFAULT_CONFIG.maxSeats
    };
    this.roomCode = (opts.roomCode ? String(opts.roomCode) : network.generateRoomCode()).toUpperCase();
    this.hostKey = opts.hostKey || network.generateHostKey();
    this.roomId = network.generateRoomId();

    // Lazy require so network helpers can be used without the engine.
    const { PokerEngine } = require('../engine/game');
    const engineOpts = {};
    if (typeof opts.deckFactory === 'function') engineOpts.deckFactory = opts.deckFactory;
    this.engine = new PokerEngine({ ...this.config }, engineOpts);

    /** seatIndex -> { seatIndex, playerToken, nickname, isHost, ws } */
    this.players = new Map();
    this.sockets = new Set();
    this.httpServer = null;
    this.wss = null;
    this.port = null;
    this.info = null;
  }

  async start() {
    if (this.httpServer) return this.getInfo();
    const tryPorts = this.requestedPort === 0
      ? [0]
      : Array.from({ length: PORT_RETRIES + 1 }, (_, i) => this.requestedPort + i);
    let lastErr = null;
    for (const p of tryPorts) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const server = await this._listen(p);
        this.httpServer = server;
        this.port = server.address().port;
        break;
      } catch (err) {
        lastErr = err;
        if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
      }
    }
    if (!this.httpServer) throw lastErr || new Error('无法监听端口');

    this.wss = new WebSocketServer({ server: this.httpServer });
    this.wss.on('connection', (ws) => this._onConnection(ws));
    this.wss.on('error', () => {});

    const lanAddresses = network.getLanAddresses();
    const ip = lanAddresses.length ? lanAddresses[0] : '127.0.0.1';
    this.info = {
      port: this.port,
      roomId: this.roomId,
      roomCode: this.roomCode,
      hostKey: this.hostKey,
      inviteAddress: network.formatInviteAddress(ip, this.port),
      inviteText: network.formatInviteText(ip, this.port, this.roomCode),
      lanAddresses,
      localUrl: `ws://127.0.0.1:${this.port}`
    };
    return this.getInfo();
  }

  _listen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('HoldLab room server');
      });
      const onError = (err) => {
        server.removeListener('listening', onListening);
        server.close();
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        server.on('error', () => {});
        resolve(server);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, this.host);
    });
  }

  getInfo() {
    return this.info ? { ...this.info, lanAddresses: [...this.info.lanAddresses] } : null;
  }

  async stop() {
    for (const ws of this.sockets) {
      try { ws.terminate(); } catch (_) { /* ignore */ }
    }
    this.sockets.clear();
    for (const p of this.players.values()) p.ws = null;
    const wss = this.wss;
    const server = this.httpServer;
    this.wss = null;
    this.httpServer = null;
    if (wss) await new Promise((resolve) => wss.close(() => resolve()));
    if (server) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  }

  // ---------------------------------------------------------------- internals

  _meta() {
    const info = this.info || {};
    return {
      roomId: this.roomId,
      roomCode: this.roomCode,
      inviteAddress: info.inviteAddress || null,
      inviteText: info.inviteText || null
    };
  }

  _send(ws, msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(msg)); } catch (_) { /* ignore */ }
    }
  }

  _sendError(ws, code, message) {
    this._send(ws, { type: SERVER_MSG.ERROR, code, message });
  }

  _sendState(seatIndex) {
    const p = this.players.get(seatIndex);
    if (!p || !p.ws) return;
    this._send(p.ws, { type: SERVER_MSG.STATE, view: this.engine.getSeatView(seatIndex, this._meta()) });
  }

  _broadcast() {
    for (const seatIndex of this.players.keys()) this._sendState(seatIndex);
  }

  _onConnection(ws) {
    this.sockets.add(ws);
    ws.seatIndex = null;
    ws.on('message', (data) => this._onMessage(ws, data));
    ws.on('close', () => this._onClose(ws));
    ws.on('error', () => {});
  }

  _onClose(ws) {
    this.sockets.delete(ws);
    const seat = ws.seatIndex;
    if (seat === null || seat === undefined) return;
    ws.seatIndex = null;
    const p = this.players.get(seat);
    if (!p || p.ws !== ws) return; // replaced by a newer connection
    p.ws = null;
    try { this.engine.setPlayerConnected(seat, false); } catch (_) { /* ignore */ }
    this._broadcast();
  }

  _onMessage(ws, data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === 'string' ? data : data.toString('utf8'));
    } catch (_) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '消息格式错误（不是合法 JSON）');
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '消息缺少 type 字段');
      return;
    }
    try {
      switch (msg.type) {
        case CLIENT_MSG.PING:
          this._send(ws, { type: SERVER_MSG.PONG });
          break;
        case CLIENT_MSG.JOIN:
          this._handleJoin(ws, msg);
          break;
        case CLIENT_MSG.START_HAND:
          this._handleStartHand(ws);
          break;
        case CLIENT_MSG.ACTION:
          this._handleAction(ws, msg);
          break;
        default:
          this._sendError(ws, ERROR_CODES.BAD_MESSAGE, `未知消息类型：${msg.type}`);
      }
    } catch (err) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, `处理消息失败：${err && err.message ? err.message : err}`);
    }
  }

  _bind(ws, player, reconnected) {
    const old = player.ws;
    player.ws = ws;
    ws.seatIndex = player.seatIndex;
    if (old && old !== ws) {
      old.seatIndex = null; // its close event must not mark the seat offline
      try { old.close(4000, 'replaced'); } catch (_) { /* ignore */ }
    }
    this.engine.setPlayerConnected(player.seatIndex, true);
    const info = this.info || {};
    this._send(ws, {
      type: SERVER_MSG.WELCOME,
      roomId: this.roomId,
      roomCode: this.roomCode,
      seatIndex: player.seatIndex,
      playerToken: player.playerToken,
      isHost: player.isHost,
      inviteAddress: info.inviteAddress || null,
      inviteText: info.inviteText || null,
      reconnected
    });
    this._broadcast();
  }

  _handleJoin(ws, msg) {
    if (ws.seatIndex !== null && ws.seatIndex !== undefined) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '该连接已入座');
      return;
    }

    // 1. Reconnect by playerToken.
    if (typeof msg.playerToken === 'string' && msg.playerToken) {
      for (const p of this.players.values()) {
        if (p.playerToken === msg.playerToken) {
          this._bind(ws, p, true);
          return;
        }
      }
    }

    // 2. Host by hostKey -> seat 0.
    if (typeof msg.hostKey === 'string' && msg.hostKey && msg.hostKey === this.hostKey) {
      const existing = this.players.get(0);
      if (existing) {
        this._bind(ws, existing, true);
        return;
      }
      const player = {
        seatIndex: 0,
        playerToken: network.generateToken(),
        nickname: sanitizeNickname(msg.nickname, '房主'),
        isHost: true,
        ws: null
      };
      this.engine.addPlayer(0, { nickname: player.nickname, isHost: true });
      this.players.set(0, player);
      this._bind(ws, player, false);
      return;
    }

    // 3. Friend by roomCode -> first empty non-host seat.
    const code = typeof msg.roomCode === 'string' ? msg.roomCode.trim().toUpperCase() : '';
    if (!code || code !== this.roomCode) {
      this._sendError(ws, ERROR_CODES.BAD_ROOM_CODE, '房间码不正确');
      return;
    }
    let seat = null;
    for (let i = 1; i < this.config.maxSeats; i += 1) {
      if (!this.players.has(i)) { seat = i; break; }
    }
    if (seat === null) {
      this._sendError(ws, ERROR_CODES.ROOM_FULL, '房间已满');
      return;
    }
    const player = {
      seatIndex: seat,
      playerToken: network.generateToken(),
      nickname: sanitizeNickname(msg.nickname, '好友'),
      isHost: false,
      ws: null
    };
    this.engine.addPlayer(seat, { nickname: player.nickname, isHost: false });
    this.players.set(seat, player);
    this._bind(ws, player, false);
  }

  _handleStartHand(ws) {
    const p = this._playerOf(ws);
    if (!p) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    if (!p.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以开始新一手');
      return;
    }
    if (!this.engine.canStartHand()) {
      this._sendError(ws, ERROR_CODES.CANNOT_START, '现在无法开始新一手（需要两人入座且没有进行中的牌局）');
      return;
    }
    const res = this.engine.startHand();
    if (res && res.ok === false) {
      this._sendError(ws, res.code || ERROR_CODES.CANNOT_START, res.message || '无法开始新一手');
      return;
    }
    this._broadcast();
  }

  _handleAction(ws, msg) {
    const p = this._playerOf(ws);
    if (!p) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    const action = {
      handId: msg.handId,
      actionId: msg.actionId,
      actionType: msg.actionType
    };
    if (msg.targetStreetBet !== undefined && msg.targetStreetBet !== null) {
      action.targetStreetBet = msg.targetStreetBet;
    }
    const res = this.engine.applyAction(p.seatIndex, action);
    if (!res || res.ok === false) {
      this._sendError(ws, (res && res.code) || ERROR_CODES.ILLEGAL_ACTION, (res && res.message) || '动作不合法');
      return;
    }
    if (res.duplicate) {
      this._sendState(p.seatIndex);
      return;
    }
    this._broadcast();
  }

  _playerOf(ws) {
    if (ws.seatIndex === null || ws.seatIndex === undefined) return null;
    const p = this.players.get(ws.seatIndex);
    return p && p.ws === ws ? p : null;
  }
}

module.exports = { RoomServer };
