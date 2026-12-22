'use strict';

const http = require('http');
const { randomUUID } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const protocol = require('../shared/protocol');
const network = require('./network');
const { LanDiscoveryResponder } = require('./lanDiscovery');
const { WalkRoom } = require('./walk');
const { SitAndGo } = require('../games/poker/sng');
const { flushDeskSettings } = require('../games/poker/deskSettings');
const { SocialFloors } = require('./socialFloors');
const { SAVE_VERSION, copyJson, decodeSave } = require('./roomSave');

const { ERROR_CODES, CLIENT_MSG, SERVER_MSG, DEFAULT_CONFIG, DEFAULT_PORT, AVATARS, AI_DIFFICULTIES, PHASES, GIFT_TYPES } = protocol;
const PORT_RETRIES = 10;
const HANDOFF_TIMEOUT_MS = 10_000;
const MIGRATION_SHUTDOWN_MS = 250;
const MAX_NICKNAME = 16;
const NICKNAME_FIELDS = new Set(['type', 'nickname', 'floorId']);
// Reject line/bidi/format controls; joiners are valid within a visible name.
const NICKNAME_CONTROL = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf}/u;
const DEFAULT_AI_DELAY_MS = 1000;
const GIFT_COOLDOWN_MS = 450;
const VALID_AVATAR_IDS = new Set(AVATARS.map((a) => a.id));
const VALID_DIFFICULTY_IDS = new Set(AI_DIFFICULTIES.map((d) => d.id));

function sanitizeNickname(raw, fallback) {
  const s = typeof raw === 'string' ? raw.trim().slice(0, MAX_NICKNAME) : '';
  return s || fallback;
}

function sanitizeClientUid(raw) {
  return typeof raw === 'string' ? raw.trim().slice(0, 20) : '';
}

function sanitizeAvatar(raw, fallback = 'bear') {
  return typeof raw === 'string' && VALID_AVATAR_IDS.has(raw) ? raw : fallback;
}

function sanitizeDifficulty(raw, fallback = 'standard') {
  return typeof raw === 'string' && VALID_DIFFICULTY_IDS.has(raw) ? raw : fallback;
}

/**
 * RoomServer: hosts one poker table over WebSocket (see contract §3, §4).
 * The PokerEngine is authoritative; this class only routes messages,
 * manages seats/tokens/connections and sends per-seat views.
 */
class RoomServer {
  constructor(opts = {}) {
    this.cloud = opts.cloud === true;
    // Child poker tables inherit the cloud room's no-coaching setting.
    this.opts = this.cloud ? { ...opts, allowCoach: false } : opts;
    this.embedded = false;
    this._startPromise = null;
    this.social = new SocialFloors(this, opts.mahjongDelayMs);
    const snapshot = opts.snapshot;
    this.enableP2p = !this.cloud && Boolean(opts.enableP2p ?? snapshot?.enableP2p);
    this.p2pPeers = this.cloud ? '' : opts.p2pPeers ?? snapshot?.p2pPeers ?? '';
    this.hostRng = typeof opts.hostRng === 'function' ? opts.hostRng : Math.random;
    this.onRoomEmpty = typeof opts.onRoomEmpty === 'function' ? opts.onRoomEmpty : null;
    this.pendingHandoff = null;
    this.roomClosing = false;
    this.roomShutdownTimer = null;
    this.hostSeatReserved = !snapshot;
    this.hostHasConnected = false;
    this.saveCredentials = null;
    this.saveProfiles = null;
    this.saveSeatHold = null;
    this.saveManualStart = false;
    this.eosOnly = this.enableP2p && (opts.transport ?? snapshot?.transport) === 'eos';
    this.host = this.eosOnly ? '127.0.0.1' : opts.host || undefined;
    this.requestedPort = opts.port === undefined || opts.port === null ? DEFAULT_PORT : Number(opts.port);

    const rawAiCount = Math.floor(Number(opts.aiCount) || 0);
    this.aiCount = Math.max(0, Math.min(protocol.MAX_SEATS - 1, Number.isFinite(rawAiCount) ? rawAiCount : 0));
    this.aiDifficulty = sanitizeDifficulty(opts.aiDifficulty, 'standard');
    const rawDelay = Number(opts.aiDelayMs ?? snapshot?.aiDelayMs ?? DEFAULT_AI_DELAY_MS);
    this.aiDelayMs = Number.isFinite(rawDelay) ? Math.max(0, rawDelay) : DEFAULT_AI_DELAY_MS;
    const override = opts.handOverCooldownMs;
    const rawCooldown = override !== undefined ? Number(override) : snapshot?.handOverCooldownOverrideMs;
    this.handOverCooldownOverrideMs = Number.isFinite(rawCooldown) ? Math.max(0, rawCooldown) : null;
    const walkRules = protocol.normalizeWalkRules(snapshot?.walkRules);
    this.walkRules = protocol.isWalkRules(walkRules) ? walkRules : { ...protocol.WALK_RULE_DEFAULTS };
    const { foldMs, showdownMs } = snapshot?.settlementTimes ?? {};
    this.settlementTimes = {
      foldMs: protocol.isSettlementMs(foldMs) ? foldMs : protocol.SETTLEMENT_DEFAULTS.foldMs,
      showdownMs: protocol.isSettlementMs(showdownMs) ? showdownMs : protocol.SETTLEMENT_DEFAULTS.showdownMs
    };
    this.allInRunoutDelayMs = opts.allInRunoutDelayMs !== undefined
      ? Math.max(0, Number(opts.allInRunoutDelayMs)) : 1500;
    this.offlineLeaveMs = opts.offlineLeaveMs !== undefined ? Math.max(0, Number(opts.offlineLeaveMs)) : 15_000;
    this.offlineTimers = new Map();
    this.autoStart = Boolean(opts.autoStart ?? snapshot?.autoStart);
    this.walkModeLocked = snapshot?.walkModeLocked ?? (typeof opts.walkEnabled === 'boolean');
    this.startGame = this.social.startGame;
    this.pendingDeskSettings = snapshot?.pendingDeskSettings ?? null;
    if (this.cloud && this.pendingDeskSettings) this.pendingDeskSettings = { ...this.pendingDeskSettings, allowCoach: false };
    this.walkEnabled = this.startGame!=='poker' || Boolean(snapshot?.walkEnabled ?? opts.walkEnabled);
    if(this.startGame!=='poker')this.walkModeLocked=true;
    this.aiRng = typeof opts.aiRng === 'function' ? opts.aiRng : null;

    const requestedMaxSeats = Math.floor(Number(opts.maxSeats) || DEFAULT_CONFIG.maxSeats);
    const effectiveMaxSeats = Math.max(2, Math.min(protocol.MAX_SEATS, Math.max(requestedMaxSeats, this.aiCount + 1)));

    this.config = {
      ...protocol.normalizeBlinds(opts),
      turnTimeLimitSec: protocol.normalizeTurnTimeLimit(opts.turnTimeLimitSec),
      startingStack: opts.startingStack || DEFAULT_CONFIG.startingStack,
      maxSeats: effectiveMaxSeats,
      dealerAvatar: opts.dealerAvatar || DEFAULT_CONFIG.dealerAvatar,
      allowCoach: opts.allowCoach !== false,
      ...protocol.normalizeTournament(opts),
      ...snapshot?.config
    };
    if (this.cloud) this.config.allowCoach = false;
    Object.assign(this.config, protocol.normalizeTournament(this.config));
    this.sng = this.config.mode === 'sng' ? new SitAndGo(this.config, snapshot?.sng) : null;
    this.sngTimer = null;
    this.turnTimeLimitMs = Number.isFinite(opts.turnTimeLimitMs)
      ? Math.max(0, opts.turnTimeLimitMs)
      : this.config.turnTimeLimitSec * 1000;
    this.roomCode = snapshot?.roomCode || (opts.roomCode ? String(opts.roomCode) : network.generateRoomCode()).toUpperCase();
    this.hostKey = opts.hostKey || network.generateHostKey();
    this.roomId = snapshot?.roomId || network.generateRoomId();

    // Lazy require so network helpers can be used without the engine.
    const { PokerEngine } = require('../games/poker/engine/game');
    const { chooseAiAction } = require('../games/poker/engine/ai');
    this.chooseAiAction = chooseAiAction;
    this.departedPlayers = new Map(structuredClone(snapshot?.departedPlayers ?? []));
    const engineOpts = {
      snapshot: snapshot?.engine,
      aiRng: this.aiRng,
      steppedAllInRunout: opts.steppedAllInRunout !== undefined
        ? Boolean(opts.steppedAllInRunout) : this.allInRunoutDelayMs > 0,
      onPlayerRemoved: (seat) => this._saveDepartedPlayer(seat)
    };
    if (typeof opts.deckFactory === 'function') engineOpts.deckFactory = opts.deckFactory;
    this.engineOptions = { ...engineOpts, snapshot: undefined };
    this.engine = new PokerEngine({ ...this.config }, engineOpts);
    if (this.sng?.state.phase === 'waiting') this._setSngBlinds(this.config.sng.initialBB);

    /** seatIndex -> { seatIndex, playerToken, clientUid, nickname, isHost, isAI, aiDifficulty, aiPersona, avatar, ws } */
    this.players = new Map();
    for (const player of snapshot?.players || []) {
      const { seatIndex } = player;
      const restored = { ...player, playerId: player.playerId ?? player.clientUid, ws: null };
      if (restored.isAI) {
        if (typeof restored.aiId !== 'string' || !restored.aiId) restored.aiId = randomUUID();
        restored.aiPersona = this.engine.seats[seatIndex]?.aiPersona;
      }
      this.players.set(seatIndex, restored);
      if (!player.isAI) this.engine.setPlayerConnected(seatIndex, false);
    }
    this.spectators = new Map();
    this.walkProfiles = new Map((snapshot?.walkProfiles ?? []).map((profile) => [profile.clientUid, { ...profile, ws: null }]));
    this.localHost = this._currentHost();
    this.walkEmptyTimer = null;
    this.walk = new WalkRoom(this);
    this.sockets = new Set();
    this.httpServer = null;
    this.wss = null;
    this.lanDiscovery = null;
    this.port = null;
    this.info = null;
    this.aiTimer = null;
    this.runoutTimer = null;
    this.runoutDeadlineMs = null;
    this.pausedRunoutMs = null;
    const restoredHandOver = snapshot && this.engine.phase === PHASES.HAND_OVER;
    this.cooldownHandId = restoredHandOver ? this.engine.handId : null;
    this.nextHandAllowedAt = restoredHandOver ? snapshot.nextHandAllowedAt || 0 : 0;
    this.pausedHandOverMs = restoredHandOver && snapshot.paused
      ? snapshot.pausedHandOverMs ?? Math.max(0, this.nextHandAllowedAt - Date.now())
      : null;
    this.handOverTimer = null;
    this.turnTimer = null;
    this.turnDeadlineMs = null;
    this.timedTurn = null;
    this.paused = Boolean(snapshot?.paused);
    this.pausedRemainingMs = snapshot?.pausedRemainingMs ?? null;
    this.pausedTurn = snapshot?.pausedTurn ?? null;
    this._stopped = false;

    if (!snapshot) this._seatAiPlayers();
  }

  /** Instantiate a v1 checkpoint without listening, dealing, or running clocks. */
  static fromSave(data, options = {}) {
    const cloud = options.cloud === true;
    const { owner, snapshot, club, credentials } = decodeSave(data, { cloud });
    const { host, port, disableLanDiscovery, enableP2p, p2pPeers, onRoomEmpty, mahjongDelayMs, liftTimes } = options;
    delete snapshot.roomId;
    snapshot.nextHandAllowedAt = null;
    if (cloud) {
      if (typeof options.roomCode !== 'string' || !/^[A-Z0-9]{6}$/.test(options.roomCode)) {
        throw new Error('恢复云端存档需要新分配的六位房间号');
      }
      if (snapshot.practiceGame || snapshot.clubPractice || club.practice || club.clubPractice) {
        throw new Error('云端不能恢复本机练习存档');
      }
      snapshot.roomCode = options.roomCode;
      snapshot.autoStart = false;
      snapshot.config.allowCoach = snapshot.engine.config.allowCoach = false;
    }
    const { phase } = snapshot.engine;
    snapshot.paused ||= phase !== PHASES.WAITING && snapshot.sng?.phase !== 'finished';
    let room;
    try {
      const runtimeOptions = cloud
        ? { cloud, disableLanDiscovery: true, offlineLeaveMs: options.offlineLeaveMs ?? 60_000, onRoomEmpty }
        : { host, port, disableLanDiscovery, enableP2p, p2pPeers, onRoomEmpty, mahjongDelayMs, liftTimes };
      room = new RoomServer({ ...runtimeOptions,
        snapshot, aiCount: cloud ? undefined : snapshot.clubPracticeAiCount ?? undefined, turnTimeLimitMs: snapshot.turnTimeLimitMs,
        allInRunoutDelayMs: snapshot.allInRunoutDelayMs,
        steppedAllInRunout: snapshot.steppedAllInRunout });
      room.saveCredentials = credentials;
      room.saveProfiles = new Map([...room.players.values()].filter(player => !player.isAI).map(player => [player.clientUid, player]));
      for (const profile of room.walkProfiles.values()) room.saveProfiles.set(profile.clientUid, profile);
      room.saveSeatHold = new Set(room._remainingHumans().map(player => player.clientUid));
      room.saveManualStart = phase === PHASES.WAITING;
      room.pausedRunoutMs = snapshot.pausedRunoutMs;
      room.social.restoreSave(club);
      if (room._currentHost()?.clientUid !== owner.clientUid) throw new Error('存档房主与房间身份不一致');
    } catch (error) {
      room?.social.close();
      room?.walk.stop();
      throw new Error(`无法恢复存档：${error.message}`);
    }
    return room;
  }

  _seatAiPlayers() {
    for (let i = 0; i < this.aiCount; i += 1) {
      const seatIndex = i + 1;
      if (seatIndex >= this.config.maxSeats) break;
      this._addAi(seatIndex, this.aiDifficulty, undefined, this.opts.aiPersona);
    }
  }

  _addAi(seatIndex, difficulty, avatar, aiPersona) {
    const index = Math.max(0, seatIndex - 1);
    const avatarId = sanitizeAvatar(avatar, AVATARS[index % AVATARS.length].id);
    const avatarName = AVATARS.find((entry) => entry.id === avatarId).name;
    const suffix = index >= AVATARS.length ? String(Math.floor(index / AVATARS.length) + 1) : '';
    const player = {
      seatIndex,
      playerToken: null,
      clientUid: null,
      playerId: null,
      aiId: randomUUID(),
      nickname: `${avatarName}AI${suffix}`,
      isHost: false,
      isAI: true,
      aiDifficulty: sanitizeDifficulty(difficulty, this.aiDifficulty),
      avatar: avatarId,
      ws: null
    };
    const seat = this.engine.addPlayer(seatIndex, { ...player, aiPersona });
    player.aiPersona = seat.aiPersona;
    this.players.set(seatIndex, player);
    if (this.sng?.state.phase === 'running') this.sng.addEntrant(player);
  }

  async start() {
    if (this.cloud || this.embedded) throw new Error('嵌入式房间不能自行监听');
    if (this._startPromise) return this._startPromise;
    if (this.httpServer) return this.getInfo();
    this._startPromise = this._startListening();
    try {
      return await this._startPromise;
    } finally {
      this._startPromise = null;
    }
  }

  async _startListening() {
    this._stopped = false;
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

    this.wss = new WebSocketServer({ server: this.httpServer, maxPayload: 64 * 1024 });
    this.wss.on('connection', (ws) => this._onConnection(ws));
    this.wss.on('error', () => {});
    this._initializeRoom();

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
    if (!this.eosOnly && this.opts.disableLanDiscovery !== true) {
      this.lanDiscovery = new LanDiscoveryResponder({ roomCode: this.roomCode, roomPort: this.port });
      await this.lanDiscovery.start();
    }
    return this.getInfo();
  }

  /** Activate room logic without owning an HTTP, WebSocket or LAN listener. */
  async startEmbedded() {
    if (this._startPromise || this.httpServer || this.wss) throw new Error('房间已经自行监听');
    if (this._stopped || this.roomClosing) throw new Error('房间已关闭');
    if (this.embedded) return this.getInfo();
    this.info = { roomCode: this.roomCode, roomId: this.roomId, hostKey: this.hostKey };
    this.embedded = true;
    this._initializeRoom();
    return this.getInfo();
  }

  /** The owning gateway authenticates the upgrade and sets its WSS maxPayload. */
  acceptSocket(ws) {
    if (!this.embedded || this._stopped || this.roomClosing ||
        ws?.readyState !== WebSocket.OPEN || this.sockets.has(ws)) return false;
    this._onConnection(ws);
    return true;
  }

  _initializeRoom() {
    if (!this.saveCredentials) this._completeSeatMoves();
    this._scheduleHandOverCooldown();
    if (!this.saveCredentials || !this.paused) this._syncSng();
    for (const player of this._remainingHumans()) {
      if (!player.ws) this._scheduleOfflineLeave(player);
    }
    if (this.cloud && this.saveCredentials) this._scheduleRestoredRoomEmpty();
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
    if (!this.info) return null;
    return this.embedded ? { ...this.info } : { ...this.info, lanAddresses: [...this.info.lanAddresses] };
  }

  hasOtherOnlineHumans() {
    return !this._stopped && !this.roomClosing && this._onlineHumans().some((player) => player !== this.localHost);
  }

  async prepareHostQuit(timeoutMs = 2500) {
    if (this.cloud || !this.hasOtherOnlineHumans()) return;
    if (!this.pendingHandoff) {
      const host = this.localHost;
      if (host?.ws && this.spectators.get(host.ws) === host) {
        this._handleLeave(host.ws);
      } else if (host && this.players.get(host.seatIndex) === host && !host.leftTable) {
        this._leavePlayer(host, true);
      } else {
        this._beginHandoff(this._promoteHost(this._onlineHumans()));
        this._broadcast();
      }
    }
    const handoff = this.pendingHandoff;
    if (!handoff) return;
    let timer;
    try {
      await Promise.race([handoff.completed, new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  exportSave(ownerUid) {
    if (this.cloud) throw new Error('云端房间不能下载服务端存档');
    return this._exportCheckpoint(this._checkpointOwner(ownerUid));
  }

  // Server-side gateway only; this object contains the deck and reconnect credentials.
  exportCloudCheckpoint(ownerUid, playerToken) {
    if (!this.cloud || !this.embedded) throw new Error('只有云端房间可以创建云端存档');
    const owner = this._checkpointOwner(ownerUid);
    if (typeof playerToken !== 'string' || owner.playerToken !== playerToken) {
      throw new Error('只有已连接并持有原有凭据的房主可以保存房间');
    }
    return this._exportCheckpoint(owner);
  }

  _checkpointOwner(ownerUid) {
    const owner = this._currentHost();
    if (!owner || owner.clientUid !== ownerUid || owner.ws?.readyState !== WebSocket.OPEN ||
        this._memberOf(owner.ws) !== owner || this.social.members.get(owner.ws)?.player !== owner) {
      throw new Error('只有已连接的房主可以保存房间');
    }
    if (this.pendingHandoff || this.roomClosing || this._stopped) throw new Error('房间正在迁移或关闭，暂时无法保存');
    return owner;
  }

  _exportCheckpoint(owner) {
    const savedAt = Date.now();
    const club = this.social.exportSave();
    const snapshot = this._snapshot(savedAt);
    // All admitted spectators (including the 2D chooser) are recoverable via
    // token. Never serialize a live socket or a historical UID-only claim.
    const profiles = new Map(this.walkProfiles);
    for (const player of this.spectators.values()) profiles.set(player.clientUid, player);
    snapshot.walkProfiles = [...profiles.values()].map(({ ws, ...profile }) => ({
      ...profile, seatIndex: null, avatar: sanitizeAvatar(profile.avatar)
    }));
    const recoverable = new Set([...snapshot.players, ...snapshot.walkProfiles].map(player => player.clientUid));
    snapshot.departedPlayers = snapshot.departedPlayers.filter(([uid, player]) => recoverable.has(uid) ||
      (this.cloud && typeof player.playerToken === 'string'));
    snapshot.clubPracticeAiCount = Number.isInteger(this.opts.aiCount) ? this.aiCount : null;
    snapshot.turnTimeLimitMs = this.turnTimeLimitMs;
    snapshot.allInRunoutDelayMs = this.allInRunoutDelayMs;
    snapshot.steppedAllInRunout = this.engine.steppedAllInRunout;
    snapshot.pausedTurn = this.timedTurn ?? snapshot.pausedTurn;
    snapshot.pausedRemainingMs = this.turnDeadlineMs === null ? this.pausedRemainingMs : Math.max(0, this.turnDeadlineMs - savedAt);
    snapshot.pausedHandOverMs = this.engine.phase === PHASES.HAND_OVER
      ? this.pausedHandOverMs ?? Math.max(0, this.nextHandAllowedAt - savedAt) : null;
    snapshot.pausedRunoutMs = this.engine.allInRunout
      ? this.pausedRunoutMs ?? (this.runoutDeadlineMs === null ? this.allInRunoutDelayMs : Math.max(0, this.runoutDeadlineMs - savedAt)) : null;
    snapshot.nextHandAllowedAt = null;
    const { clientUid, nickname, avatar, playerToken } = owner;
    const floor = this.social.floors.get(this.social.members.get(owner.ws).floor);
    const phase = floor.table?.phase ?? (this.social.isBasePoker(floor.id) ? this.engine.phase : PHASES.WAITING);
    const summary = { game: floor.game, floorNumber: floor.number, floorCount: club.floors.length, phase,
      roomCode: this.roomCode, playerCount: club.members.length,
      floors: club.floors.map(({ number, game }) => ({ number, game })) };
    return copyJson({ version: SAVE_VERSION, savedAt, owner: { clientUid, nickname, avatar, playerToken }, snapshot, club, summary });
  }

  exportSnapshot() {
    if (this.cloud) throw new Error('云端房间不能导出迁移快照');
    this._scheduleHandOverCooldown();
    return this._snapshot(Date.now());
  }

  _snapshot(now) {
    return {
      roomId: this.roomId,
      roomCode: this.roomCode,
      config: { ...this.config },
      autoStart: this.autoStart,
      walkEnabled: this.walkEnabled,
      walkModeLocked: this.walkModeLocked,
      enableP2p: this.enableP2p,
      ...(this.eosOnly ? { transport: 'eos' } : {}),
      p2pPeers: Array.isArray(this.p2pPeers) ? [...this.p2pPeers] : this.p2pPeers,
      engine: this.engine.exportSnapshot(),
      ...(this.sng ? { sng: this.sng.snapshot(now) } : {}),
      aiDelayMs: this.aiDelayMs,
      handOverCooldownOverrideMs: this.handOverCooldownOverrideMs,
      ...(this.walkEnabled ? { walkRules: { ...this.walkRules } } : {}),
      settlementTimes: { ...this.settlementTimes },
      voiceCrossFloor: this.social.crossFloor,
      startGame: this.startGame,
      startFloorInstance: this.social.floors.get(1).instance,
      nextFloorId: this.social.nextFloorId,
      ...(this.social.practiceGame ? { practiceGame: this.social.practiceGame } : {}),
      clubPractice: this.social.clubPractice,
      flatTable: this.social.flatTable,
      ...(this.social.flatTable ? { flatTableConfig: { ...this.social.floors.get(1).table.config } } : {}),
      pendingDeskSettings: this.pendingDeskSettings ? { ...this.pendingDeskSettings } : null,
      nextHandAllowedAt: this._nextHandAllowedAt(),
      pausedHandOverMs: this.pausedHandOverMs,
      departedPlayers: structuredClone([...this.departedPlayers]),
      paused: this.paused,
      pausedRemainingMs: this.pausedRemainingMs,
      pausedTurn: this.pausedTurn ? { ...this.pausedTurn } : null,
      players: Array.from(this.players.values(), ({ ws, ...player }) => player),
      walkProfiles: Array.from(this.walkProfiles.values(), ({ ws, ...profile }) => profile)
    };
  }

  async stop() {
    this._stopped = true;
    this.social.close();
    this.walk.stop();
    clearTimeout(this.walkEmptyTimer);
    this.walkEmptyTimer = null;
    this._clearHandoff();
    this._clearOfflineTimers();
    clearTimeout(this.roomShutdownTimer);
    this.roomShutdownTimer = null;
    this._clearAiTimer();
    this._clearTurnTimer();
    this._clearRunoutTimer();
    this._clearHandOverCooldown();
    this._clearSngTimer();
    this.sng?.setClock(false, Date.now());
    for (const ws of this.sockets) {
      try { ws.terminate(); } catch (_) { /* ignore */ }
    }
    this.sockets.clear();
    this.spectators.clear();
    for (const p of this.players.values()) {
      p.ws = null;
      if (this.embedded && !p.isAI) this.engine.setPlayerConnected(p.seatIndex, false);
    }
    if (this.embedded) {
      for (const profile of this.walkProfiles.values()) profile.ws = null;
      this.info = null;
    }
    const wss = this.wss;
    const server = this.httpServer;
    const lanDiscovery = this.lanDiscovery;
    this.wss = null;
    this.httpServer = null;
    this.lanDiscovery = null;
    if (lanDiscovery) await lanDiscovery.stop();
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
      inviteText: info.inviteText || null,
      paused: this.paused,
      turnDeadlineMs: this.turnDeadlineMs,
      onlineHumanCount: this._onlineHumans().length,
      nextHandAllowedAt: this._nextHandAllowedAt(),
      nextHandRemainingMs: this._nextHandRemainingMs(),
      ...(this._savedPokerWaiting() ? { waitReason: '请等待存档中的玩家回到原座' } : {}),
      ...(this.walkEnabled ? { walkRules: { ...this.walkRules } } : {}),
      settlementTimes: { ...this.settlementTimes }
    };
  }

  _send(ws, msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify(msg)); } catch (_) { /* ignore */ }
    }
  }

  _sendError(ws, code, message, request) {
    this._send(ws, { type: SERVER_MSG.ERROR, code, message, ...(request ? { request } : {}) });
  }

  _sendState(seatIndex, meta = this._meta()) {
    const p = this.players.get(seatIndex);
    if (!p || !p.ws) return;
    this._send(p.ws, { type: SERVER_MSG.STATE, view: this._seatView(seatIndex, this._memberMeta(p, meta)) });
  }

  _seatView(seatIndex, meta) {
    const view = this.engine.getSeatView(seatIndex, meta);
    view.pendingDeskSettings = this.pendingDeskSettings ? { ...this.pendingDeskSettings } : null;
    const hasDealtHand = this.engine.phase !== PHASES.WAITING && this.sng?.state.phase !== 'finished';
    for (const [index, player] of this.players) {
      const seat = view.seats[index];
      if (!seat) continue;
      if (seat.isAI) {
        seat.aiId = player.aiId;
        seat.pendingRemoval = Boolean(this.sng?.row(index)?.pendingRemoval);
      }
      if (player.leftTable) seat.leftTable = true;
      const source = this.engine.seats[player.movedFromSeat];
      if (source) {
        view.seats[player.movedFromSeat].movedToSeat = index;
        seat.stack = source.stack;
        seat.totalBuyIn = source.totalBuyIn;
        seat.rebuyCount = source.rebuyCount;
        seat.netProfit = source.stack - source.totalBuyIn;
        seat.needsRebuy = !source.isAI && source.stack <= 0 && !this.engine.isHandInProgress();
        seat.stats = { ...source.stats };
      }
      // The current hand's dealt seats stay frozen. Project who will join the
      // next deal after applying any pending seat move's stack to this view.
      seat.waitingForNextHand = hasDealtHand && !seat.inHand && !seat.leftTable &&
        !this.engine.seats[index].sittingOut && (seat.stack > 0 || (seat.isAI && !this.sng));
    }
    return view;
  }

  canPeekCards(ws) {
    return !this._playerOf(ws) && this._canSpectatorPeekCards(this.spectators.get(ws), this.cloud);
  }

  _canSpectatorPeekCards(spectator, cloud) {
    if (!spectator || spectator.seatIndex !== null) return false;
    // Cloud rooms only allow actual former players at this table. Local
    // rooms also retain the original peek interaction for regular walkers.
    if (spectator.pokerSpectator !== true) {
      if (cloud || spectator.peekBlockedHandId === this.engine.handId) return false;
      // An older local snapshot may only have the original seat and current hand.
      const original = this.engine.seats[spectator.lastSeatIndex];
      if (spectator.peekBlockedHandId === undefined && this.sng?.state.phase === 'running' &&
          original?.sittingOut && original.inHand) return false;
    }
    // Leaving a chair does not necessarily remove a live hand (e.g. all-in).
    // Once the player has actually folded and cannot act, they may peek this hand.
    return !this.engine.isHandInProgress() || !this.engine.seats.some((seat, index) =>
      seat?.clientUid === spectator.clientUid &&
      ((seat.inHand && !seat.folded) || this.engine.actingSeat === index));
  }

  _memberMeta(player, meta) {
    const seats = this.engine.seats;
    const joinSeats = player.seatIndex == null ? seats.flatMap((_, index) =>
      this.canJoinSngSeat(player.clientUid, index) || this.canMoveSeat(player.clientUid, index) ? [index] : []) : [];
    const returnSeat = player.seatIndex == null
      ? seats.findIndex((_, index) => this.canReturnToSeat(player.clientUid, index))
      : -1;
    return {
      ...meta,
      isHost: Boolean(player.isHost),
      canAddAI: Boolean(player.isHost) && this._canAddAi(),
      canRemoveAI: Boolean(player.isHost) && (Boolean(this.sng) || !this.engine.isHandInProgress()),
      joinSeats,
      returnSeat: returnSeat >= 0 ? returnSeat : null,
      ...(this.sng ? { sng: this.sng.view(player, this.engine.seats, this.players.values(), Date.now(),
        this.engine.seats.flatMap((_, index) => this.canMoveSeat(player.clientUid, index) ? [index] : []),
        this._sngWaitingForSeats(),
        joinSeats, returnSeat >= 0 ? returnSeat : null) } : {})
    };
  }

  _broadcast() {
    this._completeSeatMoves();
    this._pruneDepartedSeats();
    const deskChange = flushDeskSettings(this, this.walk);
    if (deskChange) {
      const host = this._currentHost();
      if (host?.ws && deskChange.message) this.social.notice(host.ws, deskChange.message);
      this.social.publishFloors();
    }
    if (!this.saveSeatHold || !this.paused) this._syncSng();
    this._scheduleHandOverCooldown();
    this._scheduleHumanTurn();
    this._publishPokerViews();
    this._scheduleAiTurn();
    this._scheduleRunoutStep();
    this.walk.sync();
  }

  _publishPokerViews() {
    const meta = this._meta();
    for (const seatIndex of this.players.keys()) this._sendState(seatIndex, meta);
    for (const [ws, spectator] of this.spectators) {
      if (this.social.isUpstairs(ws)) continue;
      const view = this._seatView(null, this._memberMeta(spectator, meta));
      this._send(ws, { type: SERVER_MSG.STATE, view });
    }
  }

  hasPoolCue(clientUid) {
    return this.social.hasPoolCue?.(clientUid) === true;
  }

  canJoinSngSeat(clientUid, seatIndex) {
    if (this.hasPoolCue(clientUid) || !this._vacantSeat(seatIndex)) return false;
    if (!this.sng || this.sng.state.phase === 'waiting') return true;
    if (this.sng.state.phase === 'finished') return Boolean(this.walkProfiles.get(clientUid)?.isHost);
    return this.config.sng.allowLateJoin && !this.sng.state.rows.some(row => row.clientUid === clientUid);
  }

  _canAddAi() {
    return !this._sngUnderwayOrFinished() ||
      (this.sng.state.phase === 'running' && this.config.sng.allowLateJoin);
  }

  _sngUnderwayOrFinished() {
    return this.sng && this.sng.state.phase !== 'waiting';
  }

  _clearSngTimer() {
    clearTimeout(this.sngTimer);
    this.sngTimer = null;
  }

  _setSngBlinds(bb) {
    const blinds = protocol.normalizeBlinds({ bigBlind: bb });
    Object.assign(this.config, blinds);
    Object.assign(this.engine.config, blinds);
  }

  _forfeitSng(seatIndex) {
    if (this.sng?.state.phase !== 'running') return;
    const row = this.sng.row(seatIndex);
    if (!row || row.eliminatedHandId !== null) return;
    const handId = row.reentryPending ? row.bustedHandId : this.engine.handId;
    this.sng.eliminate(row, handId, this.engine.handStartStacks[seatIndex] ?? 0);
  }

  _sngSpectate(seatIndex) {
    const player = this.players.get(seatIndex);
    this.engine.removePlayer(seatIndex);
    if (!player) return;
    this._clearOfflineTimer(seatIndex);
    this.players.delete(seatIndex);
    if (player.isAI) return;
    if (player.leftTable && this.walkProfiles.has(player.clientUid)) return;
    const { ws } = player;
    player.lastSeatIndex = seatIndex;
    player.seatIndex = null;
    player.pokerSpectator = true;
    this.walkProfiles.set(player.clientUid, player);
    if (!ws) return;
    ws.seatIndex = null;
    this.spectators.set(ws, player);
    this._sendWelcome(ws, player);
  }

  _knockOutSng(row) {
    this.sng.eliminate(row, row.bustedHandId, row.startStack);
    if (!this.engine.isHandInProgress()) this._sngSpectate(row.seatIndex);
  }

  _removeSngAi(seatIndex) {
    const seat = this.engine.seats[seatIndex];
    if (!seat?.isAI || !this.players.get(seatIndex)?.isAI) return;
    this.sng.removeAI(this.sng.row(seatIndex), this.engine.handId,
      this.engine.handStartStacks[seatIndex] ?? 0, seat.stack);
    // The settled payout and reveal still belong to the removed entrant,
    // not to a different player who can now sit in the same chair.
    if (this.engine.settledSeatLayout?.some(entry => entry.seatIndex === seatIndex)) {
      this.engine.projectSettledSeats = true;
    }
    this._sngSpectate(seatIndex);
  }

  _syncSng() {
    if (!this.sng) return;
    this._clearSngTimer();
    const now = Date.now();
    const ticking = !this.paused && !this.pendingHandoff && !this._stopped && !this.roomClosing;
    const state = this.sng.state;
    if (state.phase !== 'running' || this.pendingHandoff || this._stopped || this.roomClosing) {
      this.sng.setClock(false, now);
      return;
    }
    if (this.engine.phase === PHASES.HAND_OVER && state.settledHandId !== this.engine.handId) {
      state.settledHandId = this.engine.handId;
      for (const row of state.rows) {
        const seat = this.engine.seats[row.seatIndex];
        if (row.eliminatedHandId !== null || row.reentryPending || !seat || seat.stack > 0) continue;
        row.startStack = this.engine.handStartStacks[row.seatIndex] ?? 0;
        row.bustedHandId = this.engine.handId;
        if (row.pendingRemoval) {
          // Preserve normal bust ordering, without auto-rebuying an AI that
          // the host already asked to remove.
          this._removeSngAi(row.seatIndex);
        } else if (row.entriesUsed >= this.config.sng.entries) {
          this._knockOutSng(row);
        } else if (seat.isAI) {
          if (this.engine.rebuyPlayer(row.seatIndex).ok) row.entriesUsed += 1;
        } else {
          row.moveSeat = null;
          row.reentryPending = true;
        }
      }
    }
    if (!this.engine.isHandInProgress()) {
      for (const row of state.rows) {
        // An empty chair can be reused. In particular, old and new AI both have a null UID.
        if (row.eliminatedHandId !== null && !row.removedByHost && !this.sng.row(row.seatIndex) &&
            this.players.get(row.seatIndex)?.clientUid === row.clientUid) {
          this._sngSpectate(row.seatIndex);
        } else if (row.reentryPending && row.reentryQueued) {
          this._completeSngReentry(row);
        }
      }
      // A natural winner, or the last entrant left by earlier removals,
      // remains champion even if their own removal is still queued.
      this.sng.updateRanks(now);
      for (const row of state.rows.filter(row => row.pendingRemoval).sort((a, b) => a.pendingRemoval - b.pendingRemoval)) {
        this._removeSngAi(row.seatIndex);
        if (state.phase === 'running') this.sng.updateRanks(now);
      }
    }
    const clockRunning = ticking && state.phase === 'running' && !this._sngWaitingForSeats();
    this.sng.setClock(clockRunning, now);
    if (!clockRunning) return;
    const { remainingMs, nextBB } = this.sng.blinds(now);
    const expiry = this.config.sng.perHand || nextBB === null ? Infinity : remainingMs;
    if (Number.isFinite(expiry)) {
      this.sngTimer = setTimeout(() => this._broadcast(), Math.max(1, expiry));
      this.sngTimer.unref?.();
    }
  }

  _completeSngReentry(row) {
    const seatPlayer = this.players.get(row.seatIndex);
    const spectator = seatPlayer?.leftTable ? this.walkProfiles.get(row.clientUid) : null;
    if (!(spectator ?? seatPlayer)?.ws || (spectator && this.hasPoolCue(row.clientUid))) return null;
    const result = this.engine.rebuyPlayer(row.seatIndex);
    if (!result.ok) return result;
    row.reentryPending = false;
    row.reentryQueued = false;
    row.entriesUsed += 1;
    if (spectator) this._returnStoodSeat(spectator.ws, spectator, seatPlayer, false);
    return result;
  }

  _handleSngReentry(ws, player, accept) {
    const row = player && this.sng?.state.rows.find(row => row.clientUid === player.clientUid);
    if (!row?.reentryPending) {
      this._sendError(ws, ERROR_CODES.CANNOT_REBUY, '当前没有可确认的重入');
      return;
    }
    if (accept) {
      if (this.hasPoolCue(player.clientUid)) {
        this._sendError(ws, ERROR_CODES.CANNOT_REBUY, '请先归还球杆，再回到德州座位');
        return;
      }
      if (row.reentryQueued) return;
      row.reentryQueued = true;
      const result = this.engine.isHandInProgress() ? null : this._completeSngReentry(row);
      if (result && !result.ok) {
        row.reentryQueued = false;
        this._sendError(ws, result.code, result.message);
        return;
      }
    } else {
      this._knockOutSng(row);
    }
    this._broadcast();
  }

  _handleSngDecline(ws) {
    const member = this._memberOf(ws);
    const row = this.sng?.state.rows.find(candidate => candidate.clientUid === member?.clientUid);
    if (this.sng?.state.phase !== 'running' || !row || row.eliminatedHandId !== null) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '当前没有可退出的比赛');
      return;
    }
    if (row.reentryPending) {
      this._handleSngReentry(ws, member, false);
      return;
    }
    this._forfeitSng(row.seatIndex);
    if (this._playerOf(ws)) this._standPlayer(ws, member);
    else this._broadcast();
  }

  _handleGameConfiguration(ws, config, start) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以设置牌局');
      return;
    }
    if (this.engine.phase !== PHASES.WAITING && this.sng?.state.phase !== 'finished') {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '请先结束当前牌局');
      return;
    }
    const { mode, startingStack, bigBlind, sng } = config || {};
    if (!['cash', 'sng'].includes(mode) || !Number.isSafeInteger(startingStack) || startingStack < 1 ||
        !Number.isSafeInteger(bigBlind) || bigBlind < 2 || bigBlind % 2 !== 0 || bigBlind > 1_000_000_000_000) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '请检查起始筹码和盲注设置');
      return;
    }
    const tournament = protocol.normalizeTournament({ mode, bigBlind, sng: { ...sng, initialBB: bigBlind } });
    this._resetTable({ ...protocol.normalizeBlinds({ bigBlind }), startingStack, ...tournament });
    if (start === true) this._handleStartHand(ws);
  }

  _handleEndGame(ws) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以结束牌局');
      return;
    }
    this._resetTable(this.sng ? protocol.normalizeBlinds({ bigBlind: this.config.sng.initialBB }) : {});
  }

  _handleSetBlindMinutes(ws, minutes) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以设置升盲时间');
      return;
    }
    if (!this.sng || this.sng.config.sng.perHand || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '每级升盲时间应为 1–60 分钟');
      return;
    }
    this.sng.setBlindMinutes(minutes, Date.now());
    this._broadcast();
  }

  _resetTable(settings) {
    // Only the last AI in a chair can return, and not if the host removed it.
    const ai = new Map(this.sng?.state.rows.filter(row => row.isAI).map(row => [row.seatIndex, row]));
    this._clearHandOverCooldown();
    this._clearTurnTimer();
    this._clearAiTimer();
    this._clearSngTimer();
    this._clearRunoutTimer();
    this._clearOfflineTimers();
    this.pendingDeskSettings = null;
    this.paused = false;
    this.pausedTurn = null;
    this.pausedRemainingMs = null;
    this.pausedRunoutMs = null;
    this.saveManualStart = false;
    this.departedPlayers.clear();
    Object.assign(this.config, settings);
    if (this.config.mode !== 'sng') delete this.config.sng;
    const { PokerEngine } = require('../games/poker/engine/game');
    const nextEngine = new PokerEngine(this.config, this.engineOptions);
    nextEngine.handId = this.engine.handId;
    this.engine = nextEngine;
    this.sng = this.config.mode === 'sng' ? new SitAndGo(this.config) : null;
    for (const player of [...this.players.values()]) {
      delete player.movedFromSeat;
      if (player.leftTable) {
        this.players.delete(player.seatIndex);
      } else {
        delete player.movedFromSeat;
        const seat = this.engine.addPlayer(player.seatIndex, player);
        seat.connected = player.isAI || Boolean(player.ws);
        if (!seat.connected) this._scheduleOfflineLeave(player);
      }
    }
    for (const row of ai.values()) {
      if (!row.removedByHost && !this.players.has(row.seatIndex)) {
        this._addAi(row.seatIndex, row.aiDifficulty, row.avatar, row.aiPersona);
      }
    }
    for (const spectator of this.walkProfiles.values()) {
      delete spectator.peekBlockedHandId;
      delete spectator.restoredProfile;
      delete spectator.stack;
      delete spectator.totalBuyIn;
      delete spectator.rebuyCount;
    }
    this._broadcast();
  }

  _handleSngRestart(ws) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以重新开放报名');
      return;
    }
    if (this.sng?.state.phase !== 'finished') {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '比赛结束后才能重新开放报名');
      return;
    }
    this._resetTable(protocol.normalizeBlinds({ bigBlind: this.config.sng.initialBB }));
  }

  _nextHandAllowedAt() {
    return this._nextHandRemainingMs() > 0 && this.pausedHandOverMs === null ? this.nextHandAllowedAt : null;
  }

  _nextHandRemainingMs() {
    if (this.engine.phase !== PHASES.HAND_OVER || this.cooldownHandId !== this.engine.handId) return null;
    return this.pausedHandOverMs ?? Math.max(0, this.nextHandAllowedAt - Date.now());
  }

  _clearHandOverTimer() {
    clearTimeout(this.handOverTimer);
    this.handOverTimer = null;
  }

  _clearHandOverCooldown() {
    this._clearHandOverTimer();
    this.cooldownHandId = null;
    this.nextHandAllowedAt = 0;
    this.pausedHandOverMs = null;
  }

  _savedPokerWaiting() {
    return !!this.saveSeatHold && this._remainingHumans().some(player => this.saveSeatHold.has(player.clientUid) &&
      player.ws?.readyState !== WebSocket.OPEN);
  }

  _readySeats() {
    return this.engine.eligibleSeats().filter(seatIndex => {
      const player = this.players.get(seatIndex);
      return player?.isAI || player?.ws?.readyState === WebSocket.OPEN;
    });
  }

  _sngWaitingForSeats() {
    return this.sng?.state.phase === 'running' &&
      this.engine.seats.some(seat => seat?.sittingOut && (seat.stack > 0 || seat.allIn)) &&
      this._readySeats().length < 2;
  }

  _canAutoDealNext() {
    if (this.engine.phase !== PHASES.HAND_OVER || this.paused || this.pendingHandoff ||
        this.roomClosing || this._stopped || !this.engine.canStartHand()) return false;
    if (this._readySeats().length < 2) return false;
    return this.sng
      ? this.sng.state.phase === 'running' && this._onlineHumans().length > 0
      : this._hasSeatedParticipant();
  }

  _scheduleHandOverCooldown() {
    const { phase, handId, settlement } = this.engine;
    if (this._stopped || this.roomClosing || phase !== PHASES.HAND_OVER) {
      this._clearHandOverCooldown();
      return;
    }
    if (this.cooldownHandId !== handId) {
      this._clearHandOverCooldown();
      const delay = this.handOverCooldownOverrideMs ?? (settlement?.reason === 'fold'
        ? this.settlementTimes.foldMs : this.settlementTimes.showdownMs);
      this.cooldownHandId = handId;
      this.nextHandAllowedAt = Date.now() + delay;
    }
    if (this.paused) {
      this.pausedHandOverMs ??= Math.max(0, this.nextHandAllowedAt - Date.now());
    } else if (this.pausedHandOverMs !== null) {
      this.nextHandAllowedAt = Date.now() + this.pausedHandOverMs;
      this.pausedHandOverMs = null;
    }
    if (this.paused || this.pendingHandoff) {
      this._clearHandOverTimer();
      return;
    }
    const remainingMs = this._nextHandRemainingMs();
    if (this.handOverTimer !== null || (!remainingMs && !this._canAutoDealNext())) return;
    this.handOverTimer = setTimeout(() => {
      this.handOverTimer = null;
      if (this.engine.handId === handId && this._nextHandRemainingMs() === 0 && this._canAutoDealNext()) {
        if (this.sng) this._setSngBlinds(this.sng.blinds(Date.now(), true).bb);
        if (this.engine.startHand().ok) {
          this.sng?.handDealt();
          this._clearHandOverCooldown();
        }
      }
      this._broadcast();
    }, Math.min(2_147_483_647, remainingMs));
    this.handOverTimer.unref?.();
  }

  _clearRunoutTimer() {
    clearTimeout(this.runoutTimer);
    this.runoutTimer = null;
    this.runoutDeadlineMs = null;
  }

  _scheduleRunoutStep() {
    if (!this.engine.allInRunout) this.pausedRunoutMs = null;
    if (this._stopped || this.pendingHandoff || this.roomClosing || this.paused || !this.engine.allInRunout) {
      this._clearRunoutTimer();
      return;
    }
    if (this.runoutTimer !== null) return;
    const delay = this.pausedRunoutMs ?? this.allInRunoutDelayMs;
    this.pausedRunoutMs = null;
    this.runoutDeadlineMs = Date.now() + delay;
    this.runoutTimer = setTimeout(() => {
      this._clearRunoutTimer();
      if (this.engine.advanceRunoutStep().ok) this._broadcast();
    }, delay);
  }

  _clearTurnTimer() {
    clearTimeout(this.turnTimer);
    this.turnTimer = null;
    this.turnDeadlineMs = null;
    this.timedTurn = null;
  }

  _scheduleHumanTurn() {
    const { actingSeat, handId, phase } = this.engine;
    const player = this.players.get(actingSeat);
    if (this._stopped || this.pendingHandoff || this.roomClosing || this.paused || !(this.turnTimeLimitMs > 0) || !player || player.isAI ||
        !this.engine.computeLegalActions(actingSeat)) {
      this._clearTurnTimer();
      return;
    }
    // A broadcast can occur without advancing the turn, including on reconnect.
    const current = this.timedTurn;
    if (current?.seatIndex === actingSeat && current.handId === handId && current.phase === phase) return;

    this._clearTurnTimer();
    const turn = { seatIndex: actingSeat, handId, phase };
    const paused = this.pausedTurn;
    const remainingMs = paused?.seatIndex === actingSeat && paused.handId === handId && paused.phase === phase
      ? this.pausedRemainingMs : null;
    const delay = remainingMs ?? this.turnTimeLimitMs;
    this.pausedRemainingMs = null;
    this.pausedTurn = null;
    this.timedTurn = turn;
    this.turnDeadlineMs = Date.now() + delay;
    this.turnTimer = setTimeout(() => this._runHumanTimeout(turn), delay);
  }

  _runHumanTimeout(turn) {
    if (this.timedTurn !== turn) return;
    this._clearTurnTimer();
    const { seatIndex, handId, phase } = turn;
    if (this._stopped || this.pendingHandoff || this.roomClosing || this.paused || this.engine.handId !== handId || this.engine.actingSeat !== seatIndex ||
        this.engine.phase !== phase) return;
    const legal = this.engine.computeLegalActions(seatIndex);
    if (!legal) return;
    const { CHECK, FOLD } = protocol.ACTION_TYPES;
    const result = this.engine.applyAction(seatIndex, {
      handId,
      actionId: protocol.newActionId(),
      actionType: legal.canCheck ? CHECK : FOLD
    });
    if (result.ok) {
      this.engine.log(seatIndex, `${this.players.get(seatIndex).nickname} 超时自动${legal.canCheck ? '过牌' : '弃牌'}`);
      this._broadcast();
    }
  }

  _clearAiTimer() {
    if (this.aiTimer) {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
    }
  }

  _scheduleAiTurn() {
    this._clearAiTimer();
    if (this._stopped || this.pendingHandoff || this.roomClosing || this.paused) return;
    const acting = this.engine.actingSeat;
    if (acting === null || acting === undefined) return;
    const seat = this.engine.seats[acting];
    if (!seat || !seat.isAI) return;
    const expectedHandId = this.engine.handId;
    this.aiTimer = setTimeout(() => {
      this.aiTimer = null;
      this._runAiTurn(acting, expectedHandId);
    }, this.aiDelayMs);
  }

  _runAiTurn(seatIndex, expectedHandId) {
    if (this._stopped || this.pendingHandoff || this.roomClosing || this.paused) return;
    if (this.engine.handId !== expectedHandId || this.engine.actingSeat !== seatIndex) return;
    const seat = this.engine.seats[seatIndex];
    if (!seat || !seat.isAI) return;
    const view = this.engine.getSeatView(seatIndex, this._meta());
    if (!view.legalActions) return;

    const decision = this.chooseAiAction(view, {
      difficulty: seat.aiDifficulty || this.aiDifficulty,
      aiPersona: seat.aiPersona,
      rng: this.aiRng
    });
    const action = {
      handId: this.engine.handId,
      actionId: protocol.newActionId(),
      actionType: decision.actionType
    };
    if (decision.targetStreetBet !== undefined) {
      action.targetStreetBet = decision.targetStreetBet;
    }

    let res = this.engine.applyAction(seatIndex, action);
    if (!res || res.ok === false) {
      // Defensive fallback if anything unexpected occurs
      const fallbackType = view.legalActions.canCheck
        ? protocol.ACTION_TYPES.CHECK
        : protocol.ACTION_TYPES.FOLD;
      res = this.engine.applyAction(seatIndex, {
        handId: this.engine.handId,
        actionId: protocol.newActionId(),
        actionType: fallbackType
      });
    }
    if (res && res.ok) {
      this._broadcast();
    }
  }

  _maybeAutoStart() {
    if (this.sng) return;
    if (!this.autoStart || this.saveManualStart || this._stopped || this.pendingHandoff || this.roomClosing || this.paused) return;
    if (this.engine.handId !== 0) return;
    if (this.walkEnabled ? !this._hasSeatedParticipant() : !this._remainingHumans().some((player) => player.isHost)) return;
    if (!this.engine.canStartHand()) return;
    const res = this.engine.startHand();
    if (res && res.ok) {
      this._clearHandOverCooldown();
      this._broadcast();
    }
  }

  _onConnection(ws) {
    this.sockets.add(ws);
    ws.seatIndex = null;
    ws.on('message', (data) => this._onMessage(ws, data));
    ws.on('close', () => this._onClose(ws));
    ws.on('error', () => {});
  }

  _onClose(ws) {
    this.social.remove(ws);
    this.sockets.delete(ws);
    const spectator = this.spectators.get(ws);
    this.spectators.delete(ws);
    const seat = ws.seatIndex;
    if (seat === null || seat === undefined) {
      if (!spectator || this._stopped || this.roomClosing) return;
      if (spectator.ws === ws) spectator.ws = null;
      if (this.cloud && this.saveCredentials) this._scheduleRestoredRoomEmpty();
      if ((this.cloud || spectator.walk || this.sng) && !this._hasRoomHumans() && !this.walkEmptyTimer) {
        clearTimeout(this.walkEmptyTimer);
        this.walkEmptyTimer = setTimeout(() => {
          if (!this._hasRoomHumans()) this._triggerRoomEmpty();
        }, this.offlineLeaveMs || 15_000);
        this.walkEmptyTimer.unref?.();
      } else if (!this._hasRoomHumans() && !this.walkEmptyTimer) {
        this._triggerRoomEmpty();
        return;
      }
      if (!this.pendingHandoff) this._replaceOfflineHost();
      this._broadcast();
      return;
    }
    ws.seatIndex = null;
    const p = this.players.get(seat);
    if (!p || p.ws !== ws) return; // replaced by a newer connection
    p.ws = null;
    if (this._stopped || this.roomClosing) return;
    try { this.engine.setPlayerConnected(seat, false); } catch (_) { /* ignore */ }
    if (!p.leftTable) this._scheduleOfflineLeave(p);
    if (this.cloud && this.saveCredentials) this._scheduleRestoredRoomEmpty();
    if (!this._hasRoomHumans() && !this.walkEmptyTimer) {
      this._triggerRoomEmpty();
      return;
    }
    if (!this.pendingHandoff) this._replaceOfflineHost();
    this._broadcast();
  }

  _scheduleRestoredRoomEmpty() {
    if (this._stopped || this.roomClosing || this.walkEmptyTimer || this._onlineHumans().length > 0) return;
    // Saved seats are held until authenticated members return; do not let
    // those reservations keep an entirely empty restored cloud room alive.
    this.walkEmptyTimer = setTimeout(() => {
      this.walkEmptyTimer = null;
      if (this._onlineHumans().length === 0) this._triggerRoomEmpty();
    }, this.offlineLeaveMs || 60_000);
    this.walkEmptyTimer.unref?.();
  }

  _remainingHumans() {
    return [...this.players.values()].filter((player) => !player.isAI && !player.leftTable);
  }

  _onlineHumans(excludeSeat = null) {
    return [...this._remainingHumans(), ...[...this.spectators.values()].filter((player) => player.walk || this.sng || this.walkProfiles.get(player.clientUid) === player)]
      .filter((player) => (excludeSeat === null || player.seatIndex !== excludeSeat) && player.ws?.readyState === WebSocket.OPEN);
  }

  _currentHost() {
    return this._remainingHumans().find((player) => player.isHost) ||
      [...this.walkProfiles.values()].find((player) => player.isHost);
  }

  _hasRoomHumans() {
    return this._remainingHumans().length > 0 || [...this.spectators.values()].some((player) => player.walk || this.sng || this.walkProfiles.get(player.clientUid) === player);
  }

  _hasSeatedParticipant() {
    return this._remainingHumans().some((player) => player.ws?.readyState === WebSocket.OPEN &&
      this.engine.seats[player.seatIndex]?.stack > 0);
  }

  _clearOfflineTimer(seatIndex) {
    clearTimeout(this.offlineTimers.get(seatIndex));
    this.offlineTimers.delete(seatIndex);
  }

  _clearOfflineTimers() {
    for (const timer of this.offlineTimers.values()) clearTimeout(timer);
    this.offlineTimers.clear();
  }

  _scheduleOfflineLeave(player) {
    if (this.saveSeatHold?.has(player.clientUid) || this.sng?.state.phase === 'running') return;
    if (!(this.offlineLeaveMs > 0)) return;
    const { seatIndex } = player;
    this._clearOfflineTimer(seatIndex);
    const timer = setTimeout(() => {
      const seatIndex = player.seatIndex;
      this.offlineTimers.delete(seatIndex);
      if (this._stopped || this.roomClosing || this.players.get(seatIndex) !== player || player.ws || player.leftTable) return;
      // Keep the offered snapshot stable while a new host is taking over.
      if (this.pendingHandoff) this._scheduleOfflineLeave(player);
      else this._leavePlayer(player);
    }, this.offlineLeaveMs);
    this.offlineTimers.set(seatIndex, timer);
  }

  _pruneDepartedSeats() {
    for (const [seatIndex, player] of this.players) {
      if (player.leftTable && !this.engine.seats[seatIndex]) this.players.delete(seatIndex);
    }
  }

  _saveDepartedPlayer(seat) {
    if (this.sng) return;
    const { clientUid, playerId, nickname, avatar, stack, totalBuyIn, rebuyCount, stats, seatIndex, isAI } = seat;
    if (isAI || !clientUid) return;
    const member = this.players.get(seatIndex);
    const playerToken = this.cloud && ((member?.clientUid === clientUid ? member.playerToken : null) ??
      this.departedPlayers.get(clientUid)?.playerToken);
    this.departedPlayers.set(clientUid, {
      clientUid, playerId, nickname, avatar, stack, totalBuyIn, rebuyCount, stats: { ...stats }, lastSeatIndex: seatIndex,
      ...(playerToken ? { playerToken } : {})
    });
  }

  _replaceOfflineHost() {
    if (this.saveCredentials && !this.hostHasConnected) return;
    const host = this._currentHost();
    if ((host || this.hostHasConnected) && host?.ws?.readyState !== WebSocket.OPEN) this._promoteHost(this._onlineHumans());
  }

  _promoteHost(candidates) {
    if (candidates.length === 0) return null;
    const index = Math.min(candidates.length - 1, Math.floor(this.hostRng() * candidates.length));
    const nextHost = candidates[index];
    for (const player of this.players.values()) {
      if (!player.isHost) continue;
      player.isHost = false;
      this.engine.setPlayerHost(player.seatIndex, false);
    }
    for (const profile of this.walkProfiles.values()) profile.isHost = false;
    nextHost.isHost = true;
    if (this.cloud) this.localHost = nextHost;
    this.engine.setPlayerHost(nextHost.seatIndex, true);
    this.engine.log(nextHost.seatIndex, `房主已变更为 ${nextHost.nickname}`);
    this.social.publishFloors();
    const floor = this.social.members.get(nextHost.ws)?.floor;
    if (floor != null) this.social.publishTable(floor);
    return nextHost;
  }

  _clearHandoff() {
    clearTimeout(this.pendingHandoff?.timer);
    this.pendingHandoff = null;
  }

  _beginHandoff(nextHost) {
    if (this.cloud || !nextHost) return;
    const { promise: completed, resolve: complete } = Promise.withResolvers();
    const handoff = {
      targetSeat: nextHost.seatIndex,
      targetUid: nextHost.clientUid,
      targetNickname: nextHost.nickname,
      completed,
      complete,
      timer: setTimeout(() => {
        if (this.pendingHandoff !== handoff) return;
        this._clearHandoff();
        this._replaceOfflineHost();
        this._broadcast();
      }, HANDOFF_TIMEOUT_MS)
    };
    this.pendingHandoff = handoff;
    this.sng?.setClock(false, Date.now());
    this._sendHandoff(nextHost);
  }

  _sendHandoff(nextHost) {
    if (this.cloud) return;
    this._send(nextHost.ws, {
      type: SERVER_MSG.HOST_HANDOFF,
      roomCode: this.roomCode,
      shareCode: protocol.formatRoomShareCode(this.roomCode, this.port, this.eosOnly ? 'eos' : 'easytier'),
      newHostSeat: nextHost.seatIndex,
      snapshot: this.exportSnapshot()
    });
  }

  _handleHandoffAck(ws, msg) {
    if (this.cloud) return;
    const handoff = this.pendingHandoff;
    const player = this._memberOf(ws);
    if (!handoff || !player || player.clientUid !== handoff.targetUid) return;
    const migrated = {
      type: SERVER_MSG.HOST_MIGRATED,
      roomCode: this.roomCode,
      shareCode: msg.shareCode || this.roomCode,
      newHostSeat: handoff.targetSeat,
      newHostName: handoff.targetNickname,
      lanUrl: msg.lanUrl || null
    };
    for (const human of this._onlineHumans()) {
      if (human !== player) this._send(human.ws, migrated);
    }
    for (const [spectatorWs, spectator] of this.spectators) {
      if (!spectator.walk && !this.sng) this._send(spectatorWs, migrated);
    }
    this._triggerRoomEmpty('migrated');
  }

  _handleLeave(ws) {
    this.social.remove(ws, false);
    const spectator = this.spectators.get(ws);
    if (spectator) {
      const row = this.sng?.state.rows.find(row => row.clientUid === spectator.clientUid && row.eliminatedHandId === null);
      if (row) this._forfeitSng(row.seatIndex);
      this.spectators.delete(ws);
      this.walkProfiles.delete(spectator.clientUid);
      ws.close(1000, 'left room');
      if (!this._hasRoomHumans()) {
        this._triggerRoomEmpty();
        return;
      }
      if (spectator.isHost) {
        this._clearHandoff();
        this._beginHandoff(this._promoteHost(this._onlineHumans()));
      }
      if (this.cloud && this.saveCredentials) this._scheduleRestoredRoomEmpty();
      this._broadcast();
      return;
    }
    const player = this._playerOf(ws);
    if (!player) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    this._leavePlayer(player);
  }

  _leavePlayer(player, handoffHost = player.isHost) {
    const { seatIndex, ws } = player;
    this._clearOfflineTimer(seatIndex);
    const released = this._releaseUnplayedSeat(player);
    const result = released ? { ok: true, removed: true }
      : this.engine.leavePlayer(seatIndex, { preserveAllIn: Boolean(this.sng) });
    if (!result.ok) {
      this._sendError(ws, result.code || ERROR_CODES.BAD_MESSAGE, result.message || '无法离开房间');
      return;
    }
    this._forfeitSng(player.movedFromSeat ?? seatIndex);
    const retainedSeat = this.engine.seats[seatIndex];
    if (retainedSeat) this._saveDepartedPlayer(retainedSeat);
    // A seated departure invalidates the transfer snapshot. Keep authority
    // here unless the selected host itself left and needs a replacement.
    this._clearHandoff();
    player.ws = null;
    player.leftTable = true;
    player.isHost = false;
    if (ws) {
      ws.seatIndex = null;
      ws.close(1000, 'left room');
    }
    if (result.removed) this.players.delete(seatIndex);
    this._pruneDepartedSeats();

    if (!this._hasRoomHumans()) {
      this._triggerRoomEmpty();
      return;
    }
    if (this.cloud && this.saveCredentials) this._scheduleRestoredRoomEmpty();
    const nextHost = handoffHost ? this._promoteHost(this._onlineHumans()) : null;
    this._syncSng();
    if (nextHost) this._beginHandoff(nextHost);
    else this._replaceOfflineHost();
    this._broadcast();
  }

  _triggerRoomEmpty(reason = '所有真人玩家已离开房间') {
    if (this._stopped || this.roomClosing) return;
    this.roomClosing = true;
    clearTimeout(this.walkEmptyTimer);
    this.walkEmptyTimer = null;
    const handoff = this.pendingHandoff;
    this._clearHandoff();
    this._clearOfflineTimers();
    this._clearAiTimer();
    this._clearTurnTimer();
    this._clearRunoutTimer();
    this._clearHandOverCooldown();
    this._clearSngTimer();
    if (reason !== 'migrated') {
      for (const spectator of this.spectators.keys()) this._send(spectator, { type: SERVER_MSG.ROOM_CLOSED, reason });
    }
    this.roomShutdownTimer = setTimeout(async () => {
      try { await this.stop(); } catch (_) { /* continue with owner cleanup */ }
      if (reason === 'migrated') handoff?.complete();
      try { await this.onRoomEmpty?.(this, reason); } catch (_) { /* owner cleanup is isolated */ }
    }, MIGRATION_SHUTDOWN_MS);
  }

  _onMessage(ws, data) {
    if (this._stopped || this.roomClosing || (this.cloud && ws.readyState !== WebSocket.OPEN)) return;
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
      if (msg.type === CLIENT_MSG.PING) {
        this._send(ws, { type: SERVER_MSG.PONG, ts: Number(msg.ts) || Date.now(), serverTs: Date.now() });
        return;
      }
      if (this.pendingHandoff &&
          ![CLIENT_MSG.JOIN, CLIENT_MSG.LEAVE_ROOM, CLIENT_MSG.HOST_HANDOFF_ACK].includes(msg.type)) {
        if (msg.type === CLIENT_MSG.SEND_GIFT || msg.type === CLIENT_MSG.WALK_INPUT) return;
        this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '房主正在迁移，请稍后操作',
          msg.type === CLIENT_MSG.SET_NICKNAME ? msg.type : undefined);
        return;
      }
      if (!this.social.isUpstairs(ws) && msg.floorId !== undefined && msg.floorId !== 1 &&
          ![CLIENT_MSG.LEAVE_ROOM, CLIENT_MSG.JOIN, CLIENT_MSG.HOST_HANDOFF_ACK, CLIENT_MSG.SET_WALK_RULES, CLIENT_MSG.SET_NICKNAME].includes(msg.type)) return;
      if (msg.type === CLIENT_MSG.SET_NICKNAME) {
        this._handleSetNickname(ws, msg);
        return;
      }
      if (this.cloud && msg.type === CLIENT_MSG.DESK_CONFIG && msg.allowCoach === true) {
        // Preserve seat resizing while ensuring neither base nor upper floor
        // desk settings can re-enable coaching on a cloud room.
        msg.allowCoach = false;
      }
      if (this.cloud && msg.type === CLIENT_MSG.ACTION && msg.actionId != null &&
          (typeof msg.actionId !== 'string' || msg.actionId.length > 16_384)) {
        this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '动作编号无效');
        return;
      }
      if (msg.type === CLIENT_MSG.SEND_GIFT || msg.type === CLIENT_MSG.PEEK_CARDS) {
        const entry = this.social.members.get(ws);
        if (!entry || entry.ride || entry.joining ||
            (msg.floorId !== undefined && msg.floorId !== entry.floor)) return;
      }
      // Non-base poker tables authenticate and publish their own gifts/peeks.
      // They must see valid commands before the fallback base-table filter.
      if (this.social.handle(ws, msg)) return;
      if (this.social.isUpstairs(ws) && ![CLIENT_MSG.LEAVE_ROOM, CLIENT_MSG.HOST_HANDOFF_ACK, CLIENT_MSG.SET_WALK_RULES].includes(msg.type)) return;
      switch (msg.type) {
        case CLIENT_MSG.JOIN:
          this._handleJoin(ws, msg);
          break;
        case CLIENT_MSG.LEAVE_ROOM:
          this._handleLeave(ws);
          break;
        case CLIENT_MSG.HOST_HANDOFF_ACK:
          this._handleHandoffAck(ws, msg);
          break;
        case CLIENT_MSG.CONFIGURE_GAME:
          this._handleGameConfiguration(ws, msg.config, msg.start);
          break;
        case CLIENT_MSG.END_GAME:
          this._handleEndGame(ws);
          break;
        case CLIENT_MSG.SET_BLIND_MINUTES:
          this._handleSetBlindMinutes(ws, msg.minutes);
          break;
        case CLIENT_MSG.START_HAND:
          this._handleStartHand(ws);
          break;
        case CLIENT_MSG.SNG_DECLINE:
          this._handleSngDecline(ws);
          break;
        case CLIENT_MSG.SNG_RESTART:
          this._handleSngRestart(ws);
          break;
        case CLIENT_MSG.ACTION:
          this._handleAction(ws, msg);
          break;
        case CLIENT_MSG.SHOW_CARDS:
          this._handleShowCards(ws, msg);
          break;
        case CLIENT_MSG.SEND_GIFT:
          this._handleSendGift(ws, msg);
          break;
        case CLIENT_MSG.SET_AVATAR:
          this._handleSetAvatar(ws, msg);
          break;
        case CLIENT_MSG.SET_DEALER:
          this._handleSetDealer(ws, msg);
          break;
        case CLIENT_MSG.SET_WALK_RULES:
          this._handleSetWalkRules(ws, msg);
          break;
        case CLIENT_MSG.SET_SETTLEMENT_TIMES:
          this._handleSetSettlementTimes(ws, msg);
          break;
        case CLIENT_MSG.SET_PAUSED:
          this._handleSetPaused(ws, msg);
          break;
        case CLIENT_MSG.SET_TURN_TIME_LIMIT:
          this._handleSetTurnTimeLimit(ws, msg);
          break;
        case CLIENT_MSG.REBUY:
          this._handleRebuy(ws, msg);
          break;
        case CLIENT_MSG.PEEK_CARDS: {
          // Never put private cards in WALK_STATE, shared seat views or the action log.
          const near = this.walkEnabled && this.spectators.has(ws) ? this.walk.nearPeekSeat(ws) : null;
          const allowed = Number.isInteger(near) && near === msg.seatIndex && this.engine.handId === msg.handId;
          this._send(ws, {
            type: SERVER_MSG.PEEK_CARDS, handId: this.engine.handId,
            seatIndex: allowed ? near : null,
            cards: allowed ? this.engine.seats[near].holeCards.slice() : null
          });
          break;
        }
        case CLIENT_MSG.TAKE_SEAT:
          this._handleTakeSeat(ws, msg);
          break;
        case CLIENT_MSG.STAND_UP:
          this._handleStandUp(ws);
          break;
        case CLIENT_MSG.WALK_INPUT:
          this.walk.input(ws, msg);
          break;
        case CLIENT_MSG.ADD_AI:
        case CLIENT_MSG.REMOVE_AI:
          this._handleManageAi(ws, msg);
          break;
        default:
          this._sendError(ws, ERROR_CODES.BAD_MESSAGE, `未知消息类型：${msg.type}`);
      }
    } catch (err) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, `处理消息失败：${err && err.message ? err.message : err}`,
        msg.type === CLIENT_MSG.SET_NICKNAME ? msg.type : undefined);
    }
  }

  _handleSetNickname(ws, msg) {
    const reject = (message, code = ERROR_CODES.BAD_MESSAGE) => this._sendError(ws, code, message, CLIENT_MSG.SET_NICKNAME);
    const member = this._memberOf(ws, { includeChoosingSeat: true });
    const entry = this.social.members.get(ws);
    if (!member || entry?.player !== member) return reject('请先加入房间', ERROR_CODES.NOT_JOINED);
    if (entry.ride || entry.joining) return reject('请在到站后修改昵称');
    if (msg.floorId !== undefined && msg.floorId !== entry.floor) return reject('楼层已变化，请在当前楼层重试');
    if (Object.keys(msg).some(key => !NICKNAME_FIELDS.has(key))) return reject('只能修改自己的昵称');
    const nickname = typeof msg.nickname === 'string' ? msg.nickname.trim() : '';
    if (!nickname.replace(/[\u200c\u200d]/g, '').trim() || nickname.length > MAX_NICKNAME || NICKNAME_CONTROL.test(msg.nickname)) {
      return reject(`昵称须为 1–${MAX_NICKNAME} 字且不能包含控制字符`);
    }

    const { clientUid: uid } = member;
    // JOIN may still carry an old local preference after an interrupted ACK.
    // A nickname accepted in-room belongs to this identity, not to its socket.
    const renameIdentity = player => {
      if (player?.clientUid !== uid || player.isAI) return;
      player.nickname = nickname;
      player.nicknameSetInRoom = true;
    };
    renameIdentity(member);
    renameIdentity(this.localHost);
    renameIdentity(this.walkProfiles.get(uid));
    for (const spectator of this.spectators.values()) renameIdentity(spectator);
    for (const player of this.players.values()) renameIdentity(player);
    const departed = this.departedPlayers.get(uid);
    if (departed) departed.nickname = nickname;

    let baseChanged = this.social.isBasePoker(entry.floor);
    this.engine.seats.forEach((seat, index) => {
      if (seat?.clientUid === uid && !seat.isAI) baseChanged = this.engine.setPlayerNickname(index, nickname) || baseChanged;
    });
    for (const row of this.sng?.state.rows ?? []) {
      if (row.clientUid !== uid || row.isAI) continue;
      row.nickname = nickname;
      baseChanged = true;
    }

    const changedTables = [];
    const changedWorlds = [];
    for (const floor of this.social.floors.values()) {
      for (const walker of floor.walkers?.values() ?? []) renameIdentity(walker);
      const world = this.social.world(floor.id);
      let walkChanged = false;
      for (const actor of world?.actors.values() ?? []) {
        if (actor.clientUid !== uid) continue;
        actor.nickname = nickname;
        walkChanged = true;
      }
      if (walkChanged) changedWorlds.push(world);
      const { table } = floor;
      if (!table) continue;
      if (floor.game === 'poker') {
        if (table.setNickname(uid, nickname)) changedTables.push(floor.id);
      } else {
        const player = table.members.get(uid);
        if (player) {
          renameIdentity(player);
          changedTables.push(floor.id);
        }
      }
    }

    this._send(ws, { type: SERVER_MSG.NICKNAME_UPDATED, nickname });
    this.social.publishFloors();
    // Publishing a profile must not restart turn timers, flush desk changes,
    // or modify a result. These are read-only per-recipient view sends.
    if (baseChanged) this._publishPokerViews();
    for (const floorId of changedTables) this.social.publishTable(floorId);
    for (const world of changedWorlds) world.send();
  }

  _bind(ws, player, reconnected, msg = {}) {
    this._clearOfflineTimer(player.seatIndex);
    if (this.cloud) {
      clearTimeout(this.walkEmptyTimer);
      this.walkEmptyTimer = null;
    }
    if (this.pendingHandoff) msg = {};
    if (this.walkModeLocked) player.walk = this.walkEnabled;
    else if (msg.walk === true) player.walk = true;
    if (player.walk) {
      this.walkEnabled = true;
    }
    if (VALID_AVATAR_IDS.has(msg.avatar)) {
      player.avatar = msg.avatar;
      this.engine.setPlayerAvatar(player.seatIndex, msg.avatar);
    }
    const nickname = player.nicknameSetInRoom ? player.nickname : sanitizeNickname(msg.nickname, player.nickname);
    if (nickname !== player.nickname) {
      this.engine.setPlayerNickname(player.seatIndex, nickname);
      player.nickname = nickname;
    }
    const old = player.ws;
    player.ws = ws;
    ws.seatIndex = player.seatIndex;
    if (old && old !== ws) {
      old.seatIndex = null; // its close event must not mark the seat offline
      try { old.close(4000, 'replaced'); } catch (_) { /* ignore */ }
    }
    this.engine.setPlayerConnected(player.seatIndex, true);
    if (player.isHost) this.hostHasConnected = true;
    if (this.hostHasConnected && !this.pendingHandoff) this._replaceOfflineHost();
    this._sendWelcome(ws, player, reconnected);
    if (this.pendingHandoff?.targetUid === player.clientUid) this._sendHandoff(player);
    this._broadcast();
    this._maybeAutoStart();
  }

  _sendWelcome(ws, player, reconnected = false) {
    const info = this.info || {};
    const seatIndex = player.seatIndex ?? null;
    this._send(ws, {
      type: SERVER_MSG.WELCOME,
      roomId: this.roomId,
      roomCode: this.roomCode,
      seatIndex,
      choosingSeat: seatIndex === null,
      walk: player.walk === true,
      playerToken: player.playerToken,
      clientUid: player.clientUid,
      playerId: player.playerId ?? player.clientUid,
      isHost: !!player.isHost,
      allowCoach: this.config.allowCoach,
      inviteAddress: info.inviteAddress || null,
      inviteText: info.inviteText || null,
      reconnected
    });
    this.social.join(ws, player);
  }

  _handleJoin(ws, msg) {
    if (ws.seatIndex != null || this.spectators.has(ws)) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '该连接已加入房间');
      return;
    }

    if (this.walkModeLocked) msg = { ...msg, walk: this.walkEnabled };
    const clientUid = sanitizeClientUid(msg.clientUid) || sanitizeClientUid(msg.playerId);
    const suppliedToken = typeof msg.playerToken === 'string' ? msg.playerToken : null;
    if (this.saveCredentials) {
      if (this.cloud && !this.hostHasConnected) {
        const savedHost = this._currentHost();
        if (!savedHost || savedHost.clientUid !== clientUid || savedHost.playerToken !== suppliedToken) {
          this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '请等待房主使用原有连接凭据恢复房间');
          return;
        }
      }
      const { byUid, byToken, byAlias } = this.saveCredentials;
      const claimedUid = byAlias.get(clientUid) ?? clientUid;
      const expected = byUid.get(claimedUid);
      const tokenUid = byToken.get(suppliedToken);
      if ((expected && (clientUid !== claimedUid || suppliedToken !== expected)) ||
          (tokenUid && tokenUid !== clientUid) ||
          (msg.hostKey === this.hostKey && this._currentHost()?.clientUid !== clientUid)) {
        this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '恢复存档成员需要原有玩家 ID 和连接凭据');
        return;
      }
      if (expected) msg = { ...msg, nickname: undefined, avatar: undefined };
    }

    // Floor restoration requires the original token, not merely a room code and UID.
    ws.socialJoinToken = suppliedToken;
    if (!this.social.allowsJoin(clientUid, ws.socialJoinToken)) {
      this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '恢复楼层需要原有连接凭据');
      return;
    }
    // 1. Reconnect by playerToken. In cloud rooms an optional UID must
    // agree with the token; it never serves as a credential on its own.
    const tokenMatches = (p) => Boolean(suppliedToken && p?.playerToken === suppliedToken &&
      (!this.cloud || !clientUid || p.clientUid === clientUid || p.playerId === clientUid));
    const readmission = this.departedPlayers.get(clientUid);
    if (suppliedToken) {
      for (const p of this.players.values()) {
        if (!p.isAI && !p.leftTable && tokenMatches(p)) {
          this._bind(ws, p, true, msg);
          return;
        }
      }
      const profile = [...this.walkProfiles.values()].find(tokenMatches);
      if (profile) {
        this._bindSpectator(ws, profile, true, msg);
        return;
      }
    }

    // 2. The local host key follows the room's current host. In cloud
    // rooms it is only a bootstrap credential and never follows promotions.
    if (this.cloud && msg.hostKey != null && msg.hostKey !== '' &&
        (msg.hostKey !== this.hostKey || !this.hostSeatReserved || this.hostHasConnected || suppliedToken)) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '房主凭据无效或已使用；重连请使用原有连接凭据');
      return;
    }
    if (typeof msg.hostKey === 'string' && msg.hostKey && msg.hostKey === this.hostKey) {
      const existing = this._currentHost();
      if (existing && !this.cloud) {
        if (clientUid && clientUid !== existing.clientUid && clientUid !== existing.playerId) {
          this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '玩家 ID 与房主座位不匹配');
          return;
        }
        if (existing.seatIndex === null) this._bindSpectator(ws, existing, true, msg);
        else this._bind(ws, existing, true, msg);
        return;
      }
      if (this.hostSeatReserved && !this.players.has(0)) {
        if (clientUid && (this._uidInUse(clientUid) || (this.cloud && readmission))) {
          this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '玩家 ID 已被使用');
          return;
        }
        const identity = this._newIdentity(msg, clientUid, '房主');
        if (msg.walk === true) {
          this.hostSeatReserved = false;
          identity.isHost = true;
          this.localHost = identity;
          this._bindSpectator(ws, identity);
        } else {
          this._seatHuman(ws, 0, identity, true);
        }
        return;
      }
    }

    // 3. Check the room code for new admissions and legacy local reconnects.
    const code = typeof msg.roomCode === 'string' ? msg.roomCode.trim().toUpperCase() : '';
    if (!code || code !== this.roomCode) {
      this._sendError(ws, ERROR_CODES.BAD_ROOM_CODE, '房间码不正确');
      return;
    }
    const profile = this.walkProfiles.get(clientUid);
    if (profile?.pokerSpectator === true && !tokenMatches(profile)) {
      this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '恢复观战需要原有连接凭据');
      return;
    }
    if (!this.cloud && profile && !profile.ws) {
      this._bindSpectator(ws, profile, true, msg);
      return;
    }
    const matching = clientUid ? [...this.players.values()].filter(p =>
      !p.isAI && (p.clientUid === clientUid || p.playerId === clientUid)) : [];
    const existing = matching.find(p => !p.leftTable) ?? matching[0];
    if (this.cloud && ((existing && !tokenMatches(existing)) ||
        (readmission && !tokenMatches(readmission)) ||
        (suppliedToken && !tokenMatches(existing) && !tokenMatches(readmission)))) {
      this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '恢复玩家需要原有连接凭据');
      return;
    }
    if (existing && !existing.ws) {
      if (existing.leftTable) {
        if (this.pendingHandoff) {
          this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '房主正在迁移，请稍后加入房间');
          return;
        }
        if (msg.walk === true || this._sngUnderwayOrFinished()) {
          const { playerToken, playerId, nickname, nicknameSetInRoom, avatar, seatIndex } = existing;
          this._bindSpectator(ws, { playerToken, playerId, clientUid, nickname, nicknameSetInRoom, avatar, walk: msg.walk === true, lastSeatIndex: seatIndex }, true, msg);
          return;
        }
        existing.leftTable = false;
        this.engine.seats[existing.seatIndex].leftTable = false;
        this.departedPlayers.delete(existing.clientUid);
      }
      this._bind(ws, existing, true, msg);
      return;
    }
    if (existing || (clientUid && this._uidInUse(clientUid))) {
      this._sendError(ws, ERROR_CODES.PLAYER_ID_IN_USE, '玩家 ID 已被使用');
      return;
    }
    if (this.pendingHandoff) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '房主正在迁移，请稍后加入房间');
      return;
    }

    // 4. New friend chooses a seat, requests one directly, or uses auto-assignment.
    const restoredProfile = readmission;
    const identity = this._newIdentity(msg, clientUid, restoredProfile?.nickname || '好友');
    if (restoredProfile) {
      identity.playerId = restoredProfile.playerId ?? clientUid;
      if (this.cloud) identity.playerToken = restoredProfile.playerToken;
      identity.avatar = VALID_AVATAR_IDS.has(msg.avatar) ? msg.avatar : restoredProfile.avatar;
      identity.restoredProfile = restoredProfile;
    }
    if (this._sngUnderwayOrFinished() || msg.walk === true || (msg.seatIndex == null && (this.walkModeLocked || msg.chooseSeat === true))) {
      this._bindSpectator(ws, identity);
      return;
    }
    if (msg.seatIndex != null) {
      if (this._validateSeat(ws, msg.seatIndex, { vacant: true })) this._seatHuman(ws, msg.seatIndex, identity);
      return;
    }
    const firstSeat = this.hostSeatReserved ? 1 : 0;
    const previousSeat = restoredProfile?.lastSeatIndex;
    if (Number.isInteger(previousSeat) && previousSeat >= firstSeat && previousSeat < this.config.maxSeats &&
        !this.players.has(previousSeat)) {
      this._seatHuman(ws, previousSeat, identity);
      return;
    }
    for (let i = firstSeat; i < this.config.maxSeats; i += 1) {
      if (!this.players.has(i)) {
        this._seatHuman(ws, i, identity);
        return;
      }
    }
    this._sendError(ws, ERROR_CODES.ROOM_FULL, '房间已满');
  }

  _uidInUse(clientUid, exceptPlayer) {
    const matches = (player) => player !== exceptPlayer && (player.clientUid === clientUid || player.playerId === clientUid);
    return [...this.players.values(), ...this.spectators.values()].some(matches) ||
      (this.cloud && [...this.walkProfiles.values()].some(matches));
  }

  _newIdentity(msg, clientUid, fallbackNickname) {
    if (!clientUid || this._uidInUse(clientUid)) {
      do { clientUid = protocol.generateClientUid(); }
      while (this._uidInUse(clientUid) || this.departedPlayers.has(clientUid));
    }
    return {
      clientUid,
      playerId: clientUid,
      nickname: sanitizeNickname(msg.nickname, fallbackNickname),
      avatar: msg.avatar,
      playerToken: this.saveCredentials?.byUid.get(clientUid) ?? network.generateToken(),
      ...(msg.walk === true ? { walk: true } : {})
    };
  }

  _bindSpectator(ws, profile, reconnected = false, msg = {}) {
    const old = profile.ws;
    const pendingProfile = this.walkProfiles.get(profile.clientUid);
    if (old && old !== ws) {
      this.spectators.delete(old);
      try { old.close(4000, 'replaced'); } catch (_) { /* ignore */ }
    }
    profile.ws = ws;
    profile.seatIndex = null;
    if (this.walkModeLocked) profile.walk = this.walkEnabled;
    this.spectators.set(ws, profile);
    if (profile.walk) {
      this.walkEnabled = true;
      profile.avatar = sanitizeAvatar(this.pendingHandoff ? undefined : msg.avatar, sanitizeAvatar(profile.avatar));
      if (!this.pendingHandoff && !profile.nicknameSetInRoom) profile.nickname = sanitizeNickname(msg.nickname, profile.nickname);
      this.walkProfiles.set(profile.clientUid, profile);
      clearTimeout(this.walkEmptyTimer);
      this.walkEmptyTimer = null;
    }
    if (this.sng || this.cloud || profile.pokerSpectator) this.walkProfiles.set(profile.clientUid, profile);
    if (this.cloud) {
      clearTimeout(this.walkEmptyTimer);
      this.walkEmptyTimer = null;
    }
    if (profile.isHost) {
      this.hostHasConnected = true;
      if (!this.localHost || this.localHost === pendingProfile) this.localHost = profile;
    }
    if (this.hostHasConnected && !this.pendingHandoff) this._replaceOfflineHost();
    this._sendWelcome(ws, profile, reconnected);
    if (this.pendingHandoff?.targetUid === profile.clientUid) this._sendHandoff(profile);
    this._broadcast();
  }

  _seatHuman(ws, seatIndex, { restoredProfile, lastSeatIndex, pokerSpectator, peekBlockedHandId, ...identity }, isHost = false, previous = null) {
    const player = {
      ...identity,
      seatIndex,
      isHost,
      isAI: false,
      aiDifficulty: null,
      avatar: sanitizeAvatar(identity.avatar, AVATARS[seatIndex % AVATARS.length].id),
      ws: null
    };
    if (!previous && !this.canJoinSngSeat(player.clientUid, seatIndex) && !(isHost && seatIndex === 0 && this.hostSeatReserved)) {
      this._sendError(ws, ERROR_CODES.INVALID_SEAT, '此座位当前无法入座');
      return;
    }
    const profile = this.sng ? null : this.departedPlayers.get(player.clientUid) ?? restoredProfile;
    if (previous) {
      player.movedFromSeat = previous.seatIndex;
      this.engine.addPlayer(seatIndex, { ...player, stack: 0, totalBuyIn: 0 });
    } else {
      this.engine.addPlayer(seatIndex, { ...profile, ...player });
      if (profile) this.departedPlayers.delete(player.clientUid);
    }
    this.players.set(seatIndex, player);
    if (this.sng?.state.phase === 'running' && !previous) this.sng.addEntrant(player);
    if (isHost) {
      this.hostSeatReserved = false;
      if (!this.localHost || this.localHost === this.spectators.get(ws)) this.localHost = player;
    }
    this.spectators.delete(ws);
    this.walkProfiles.delete(player.clientUid);
    this._bind(ws, player, false);
  }

  _validateSeat(ws, seatIndex, { vacant = false } = {}) {
    if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= this.config.maxSeats) {
      this._sendError(ws, ERROR_CODES.INVALID_SEAT, '无效座位');
      return false;
    }
    if (vacant && !this._vacantSeat(seatIndex)) {
      this._sendError(ws, ERROR_CODES.SEAT_TAKEN, '座位已被占用');
      return false;
    }
    return true;
  }

  _canChangeSeats(ws) {
    if (!this.engine.isHandInProgress()) return true;
    this._sendError(ws, ERROR_CODES.HAND_IN_PROGRESS, '手牌进行中，无法更改座位');
    return false;
  }

  _returnStoodSeat(ws, spectator, player, broadcast = true) {
    const { seatIndex } = player;
    const seat = this.engine.seats[seatIndex];
    player.leftTable = seat.leftTable = false;
    seat.sittingOut = false;
    const sngRow = this.sng?.row(seatIndex);
    if (sngRow) sngRow.moveSeat = null;
    player.isHost = seat.isHost = Boolean(spectator.isHost);
    player.nickname = seat.nickname = spectator.nickname;
    player.nicknameSetInRoom = spectator.nicknameSetInRoom;
    player.avatar = seat.avatar = spectator.avatar;
    player.ws = ws;
    this.engine.setPlayerConnected(seatIndex, true);
    ws.seatIndex = seatIndex;
    this.spectators.delete(ws);
    this.walkProfiles.delete(player.clientUid);
    this.departedPlayers.delete(player.clientUid);
    if (this.localHost === spectator) this.localHost = player;
    this._sendWelcome(ws, player);
    if (broadcast) this._broadcast();
  }

  canReturnToSeat(clientUid, seatIndex) {
    if (this.hasPoolCue(clientUid)) return false;
    const player = this.players.get(seatIndex);
    const seat = this.engine.seats[seatIndex];
    if (!player?.leftTable || player.clientUid !== clientUid || !seat) return false;
    if (!this.sng || this.sng.state.phase === 'waiting') return seat.leftTable;
    const row = this.sng.row(seatIndex);
    if (this.sng.state.phase === 'finished') return Boolean(row && this.walkProfiles.get(clientUid)?.isHost);
    return Boolean(row && (seat.sittingOut || row.reentryPending) &&
      (seat.stack > 0 || seat.allIn || row.reentryPending));
  }

  _vacantSeat(seatIndex) {
    return Number.isInteger(seatIndex) && this.engine.seats[seatIndex] === null &&
      !this.players.has(seatIndex) && !(seatIndex === 0 && this.hostSeatReserved);
  }

  _oldSeat(clientUid) {
    return [...this.players.values()].find(player => this.canReturnToSeat(clientUid, player.seatIndex));
  }

  canMoveSeat(clientUid, seatIndex) {
    return this._vacantSeat(seatIndex) && Boolean(this._oldSeat(clientUid));
  }

  _completeSeatMoves() {
    if (this.engine.isHandInProgress()) return;
    for (const player of this.players.values()) {
      const from = player.movedFromSeat;
      if (!Number.isInteger(from)) continue;
      const { seatIndex, clientUid } = player;
      const source = this.engine.seats[from] ?? this.departedPlayers.get(clientUid);
      const target = this.engine.seats[seatIndex];
      // The source still owns this hand's commitments and payout. Only the persistent
      // amounts travel to the new seat, which was never dealt into this hand.
      if (source && target) {
        const { stack, totalBuyIn, rebuyCount, stats } = source;
        Object.assign(target, { stack, totalBuyIn, rebuyCount, stats: { ...stats } });
      }
      if (this.engine.seats[from]) this.engine.removePlayer(from);
      this.players.delete(from);
      this.departedPlayers.delete(clientUid);
      delete player.movedFromSeat;
      const row = this.sng?.state.rows.find(row => row.clientUid === clientUid && row.seatIndex === from);
      if (row) {
        row.seatIndex = seatIndex;
        row.moveSeat = null;
        this.engine.handStartStacks[seatIndex] = this.engine.handStartStacks[from] ?? 0;
      }
    }
  }

  _releaseUnplayedSeat(player) {
    if (!Number.isInteger(player.movedFromSeat)) return false;
    if (!this.engine.releaseUnplayedSeat(player.seatIndex)) return false;
    this.players.delete(player.seatIndex);
    return true;
  }

  _handleTakeSeat(ws, { seatIndex }) {
    const spectator = this.spectators.get(ws);
    if (!spectator) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先进入选座状态');
      return;
    }
    if (this.hasPoolCue(spectator.clientUid)) {
      this._sendError(ws, ERROR_CODES.INVALID_SEAT, '请先归还球杆，再入座德州');
      return;
    }
    if (!this._validateSeat(ws, seatIndex)) return;
    const occupied = this.players.get(seatIndex);
    const returning = this.canReturnToSeat(spectator.clientUid, seatIndex) && occupied.playerToken === spectator.playerToken;
    const previous = this._oldSeat(spectator.clientUid);
    const moving = previous?.playerToken === spectator.playerToken && this._vacantSeat(seatIndex);
    if (!returning && !moving && !this._validateSeat(ws, seatIndex, { vacant: true })) return;
    if (!returning && !moving && !this.canJoinSngSeat(spectator.clientUid, seatIndex)) {
      this._sendError(ws, ERROR_CODES.INVALID_SEAT, '此座位当前无法入座');
      return;
    }
    if (spectator.walk && !this.walk.canSit(ws, seatIndex)) {
      this._sendError(ws, ERROR_CODES.INVALID_SEAT, '请走到该座位旁再入座');
      return;
    }
    if (returning) this._returnStoodSeat(ws, spectator, occupied);
    else this._seatHuman(ws, seatIndex, spectator, Boolean(spectator.isHost), moving ? previous : null);
  }

  _handleStandUp(ws) {
    const player = this._playerOf(ws);
    if (!player) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先入座');
      return;
    }
    if (this.walkModeLocked && !this.walkEnabled && !this.sng) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '此房间不支持离座');
      return;
    }
    this._standPlayer(ws, player);
  }

  _standPlayer(ws, player) {
    const { seatIndex, playerToken, clientUid, playerId, nickname, nicknameSetInRoom, isHost, avatar } = player;
    this._clearOfflineTimer(seatIndex);
    const waitingToReenter = this.sng?.row(seatIndex)?.reentryPending === true;
    // A busted SNG player can wait away from the table while retaining the entry option.
    const released = this._releaseUnplayedSeat(player);
    const result = released ? { ok: true, removed: true } : waitingToReenter ? { ok: true, removed: false }
      : this.engine.leavePlayer(seatIndex, { standing: true, keepSeat: this.sng?.state.phase === 'running' });
    if (!result.ok) {
      this._sendError(ws, result.code || ERROR_CODES.BAD_MESSAGE, result.message || '无法离座');
      return;
    }
    if (waitingToReenter) this.engine.setPlayerConnected(seatIndex, false);
    player.ws = null;
    player.leftTable = true;
    player.isHost = false;
    ws.seatIndex = null;
    if (result.removed) this.players.delete(seatIndex);
    const spectator = {
      playerToken, clientUid, playerId, nickname, nicknameSetInRoom, isHost, avatar,
      walk: player.walk, lastSeatIndex: seatIndex, pokerSpectator: true
    };
    if (this.localHost === player) this.localHost = spectator;
    this._bindSpectator(ws, spectator);
  }

  _handleManageAi(ws, { type, seatIndex, difficulty, avatar, aiPersona, aiId }) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以管理 AI 座位');
      return;
    }
    const adding = type === CLIENT_MSG.ADD_AI;
    if (adding && !this._canAddAi()) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, this.sng.state.phase === 'running'
        ? '本场 SNG 已关闭迟到报名' : '请在开赛前调整 AI 座位');
      return;
    }
    if ((!adding && !this.sng && !this._canChangeSeats(ws)) || !this._validateSeat(ws, seatIndex, { vacant: adding })) return;
    if (adding) {
      this._addAi(seatIndex, difficulty, avatar, aiPersona);
    } else {
      const player = this.players.get(seatIndex);
      if (!player?.isAI || !this.engine.seats[seatIndex]?.isAI || (aiId !== undefined && aiId !== player.aiId)) {
        this._sendError(ws, ERROR_CODES.INVALID_SEAT, '该座位的 AI 已更换或不在座');
        return;
      }
      const row = this.sng?.row(seatIndex);
      if (this.engine.isHandInProgress()) {
        if (!row?.isAI || this.sng.state.phase !== 'running') {
          this._sendError(ws, ERROR_CODES.HAND_IN_PROGRESS, '手牌进行中，无法更改座位');
          return;
        }
        if (row.pendingRemoval) return; // Duplicate confirmation is harmless.
        row.pendingRemoval = 1 + Math.max(0, ...this.sng.state.rows.map(row => row.pendingRemoval ?? 0));
      } else if (this._sngUnderwayOrFinished()) {
        // A paused, restored desk can skip synchronization during broadcast.
        const now = Date.now();
        if (this.sng.state.phase === 'running') this.sng.updateRanks(now);
        this._removeSngAi(seatIndex);
        if (this.sng.state.phase === 'running') this.sng.updateRanks(now);
      } else {
        this.engine.removePlayer(seatIndex);
        this.players.delete(seatIndex);
      }
    }
    this._broadcast();
    if (adding) this._maybeAutoStart();
  }

  _handleStartHand(ws) {
    if (this.paused) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '牌局已暂停，请等待房主恢复');
      return;
    }
    const p = this._memberOf(ws);
    if (!p) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    if (!p.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以开始新一手');
      return;
    }
    if (this._savedPokerWaiting()) {
      this._sendError(ws, ERROR_CODES.CANNOT_START, '请等待存档中的玩家回到原座');
      return;
    }
    if (this._nextHandAllowedAt() !== null) {
      this._sendError(ws, ERROR_CODES.CANNOT_START, '本局刚结束，请稍候查看牌面');
      return;
    }
    if (this.engine.phase === PHASES.HAND_OVER) {
      this._sendError(ws, ERROR_CODES.CANNOT_START, '下一手将自动开始');
      return;
    }
    if (this.sng?.state.phase === 'finished' ||
        !this.engine.canStartHand() || (this.walkEnabled && !this.sng && !this._hasSeatedParticipant())) {
      this._sendError(ws, ERROR_CODES.CANNOT_START, '现在无法开始新一手（需要两人入座且没有进行中的牌局）');
      return;
    }
    if (this.sng) {
      const now = Date.now();
      if (this.sng.state.phase === 'waiting') {
        this._clearOfflineTimers();
        this.sng.start(this.players.values(), this.engine.seats, now);
      }
      this._setSngBlinds(this.sng.blinds(now, true).bb);
    }
    const res = this.engine.startHand();
    if (res && res.ok === false) {
      this._sendError(ws, res.code || ERROR_CODES.CANNOT_START, res.message || '无法开始新一手');
      return;
    }
    this.saveManualStart = false;
    this.saveSeatHold = null;
    this.sng?.handDealt();
    this._clearHandOverCooldown();
    this._broadcast();
  }

  _handleAction(ws, msg) {
    if (this.paused) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '牌局已暂停，请等待房主恢复');
      return;
    }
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

  _handleShowCards(ws, { handId }) {
    const player = this._playerOf(ws);
    if (!player) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先入座');
      return;
    }
    const result = this.engine.showCards(player.seatIndex, handId);
    if (!result.ok) {
      this._sendError(ws, result.code, result.message);
      return;
    }
    this._broadcast();
  }

  _handleSendGift(ws, { toSeat, giftType }) {
    const player = this._playerOf(ws);
    if (!player || !Number.isInteger(toSeat) || !GIFT_TYPES.includes(giftType)) return;

    const target = this.players.get(toSeat);
    if (!target || target.leftTable || target === player) return;

    const timestamp = Date.now();
    if (player.lastGiftAt !== undefined && timestamp - player.lastGiftAt < GIFT_COOLDOWN_MS) return;

    player.lastGiftAt = timestamp;
    const event = { type: SERVER_MSG.GIFT_EVENT, id: network.generateToken(), fromSeat: player.seatIndex, toSeat, giftType, timestamp };
    const floor = this.social.members.get(ws)?.floor;
    for (const [recipient, entry] of this.social.members) {
      if (entry.floor === floor && !entry.ride && !entry.joining) this._send(recipient, event);
    }
  }

  _handleSetAvatar(ws, { avatar }) {
    const player = this._memberOf(ws);
    if (!player) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    if (!VALID_AVATAR_IDS.has(avatar)) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '无效的玩家形象');
      return;
    }
    player.avatar = avatar;
    if (player.seatIndex !== null) this.engine.setPlayerAvatar(player.seatIndex, avatar);
    this._broadcast();
  }

  _handleSetPaused(ws, msg) {
    const player = this._memberOf(ws);
    if (!player?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以暂停或恢复牌局');
      return;
    }
    if (typeof msg.paused !== 'boolean') {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '暂停状态必须为布尔值');
      return;
    }
    if (this.paused === msg.paused) return;
    if (!msg.paused && this._savedPokerWaiting()) {
      this._sendError(ws, ERROR_CODES.CANNOT_START, '请等待存档中的玩家回到原座');
      return;
    }
    this.paused = msg.paused;
    if (!this.paused) this.saveSeatHold = null;
    if (this.paused) {
      this.pausedTurn = this.timedTurn;
      this.pausedRemainingMs = this.turnDeadlineMs === null ? null : Math.max(1000, this.turnDeadlineMs - Date.now());
      this.pausedRunoutMs = this.runoutDeadlineMs === null ? null : Math.max(0, this.runoutDeadlineMs - Date.now());
      this._clearTurnTimer();
      this._clearAiTimer();
      this._clearRunoutTimer();
    }
    this.engine.log(player.seatIndex, this.paused ? '房主暂停了牌局' : '房主恢复了牌局');
    this._broadcast();
    if (!this.paused) {
      this.pausedTurn = null;
      this.pausedRemainingMs = null;
      this._maybeAutoStart();
    }
  }

  _handleSetWalkRules(ws, { rules }) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以调整房间体力与拾取设置');
      return;
    }
    rules = protocol.normalizeWalkRules(rules && { ...rules,
      maxStamina: Object.hasOwn(rules, 'maxStamina') ? rules.maxStamina : this.walkRules.maxStamina,
      sprintCostPerSec: Object.hasOwn(rules, 'sprintCostPerSec') ? rules.sprintCostPerSec : this.walkRules.sprintCostPerSec });
    if (!this.walkEnabled || !protocol.isWalkRules(rules)) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '请检查 3D 房间的体力消耗和拾取等待时间');
      return;
    }
    this.walkRules = Object.fromEntries(Object.keys(protocol.WALK_RULE_DEFAULTS).map(key => [key, rules[key]]));
    this.social.publishFloors();
    for (const floor of this.social.floors.values()) this.social.world(floor.id)?.send();
    this._broadcast();
  }

  _handleSetSettlementTimes(ws, { foldMs, showdownMs }) {
    if (!this._memberOf(ws)?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以调整结算时间');
      return;
    }
    if (!protocol.isSettlementMs(foldMs) || !protocol.isSettlementMs(showdownMs)) {
      this._sendError(ws, ERROR_CODES.BAD_MESSAGE, '结算时间必须为 1 至 30 秒，步长 0.5 秒');
      return;
    }
    this.settlementTimes = { foldMs, showdownMs };
    this._broadcast();
  }

  _handleSetTurnTimeLimit(ws, msg) {
    const player = this._memberOf(ws);
    if (!player?.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以设置行动时限');
      return;
    }
    const seconds = protocol.normalizeTurnTimeLimit(msg.turnTimeLimitSec);
    this.config.turnTimeLimitSec = seconds;
    this.engine.config.turnTimeLimitSec = seconds;
    this.turnTimeLimitMs = seconds * 1000;
    this._clearTurnTimer();
    if (seconds === 0) {
      this.pausedTurn = null;
      this.pausedRemainingMs = null;
    }
    this.engine.log(player.seatIndex, seconds === 0 ? '房主取消了行动时限' : `房主将行动时限设为 ${seconds} 秒`);
    this._broadcast();
  }

  _handleSetDealer(ws, msg) {
    const p = this._memberOf(ws);
    if (!p) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    if (!p.isHost) {
      this._sendError(ws, ERROR_CODES.NOT_HOST, '只有房主可以切换荷官形象');
      return;
    }
    const avatarId = msg.dealerAvatar !== undefined ? msg.dealerAvatar : msg.avatarId;
    const res = this.engine.setDealerAvatar(avatarId);
    if (!res || res.ok === false) {
      this._sendError(ws, (res && res.code) || ERROR_CODES.BAD_MESSAGE, (res && res.message) || '无效荷官形象');
      return;
    }
    this.config.dealerAvatar = res.dealerAvatar;
    this._broadcast();
  }

  _handleRebuy(ws, msg) {
    if (this.sng) {
      this._handleSngReentry(ws, this._memberOf(ws), true);
      return;
    }
    const p = this._playerOf(ws);
    if (!p) {
      this._sendError(ws, ERROR_CODES.NOT_JOINED, '请先加入房间');
      return;
    }
    const res = this.engine.rebuyPlayer(p.seatIndex, msg.amount);
    if (!res.ok) {
      this._sendError(ws, res.code, res.message);
      return;
    }
    this._broadcast();
  }

  _playerOf(ws) {
    if (ws.seatIndex === null || ws.seatIndex === undefined) return null;
    const p = this.players.get(ws.seatIndex);
    return p && p.ws === ws ? p : null;
  }

  _memberOf(ws, { includeChoosingSeat = false } = {}) {
    const spectator = this.spectators.get(ws);
    return this._playerOf(ws) ?? (spectator?.walk || this.sng || includeChoosingSeat ||
      (this.cloud && spectator?.isHost) ? spectator : null);
  }
}

module.exports = { RoomServer };
