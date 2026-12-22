'use strict';

const { PHASES, MAX_SEATS, clubGame, isWalkRules, normalizeWalkRules, normalizeTurnTimeLimit, isSettlementMs } = require('../shared/protocol');

const SAVE_VERSION = 1;
const MAX_TIMER_MS = 2_147_483_647;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_JSON_NODES = 300_000;
const MAX_COLLECTION = 16_384;
const MAX_CHIPS = Math.floor(Number.MAX_SAFE_INTEGER / (MAX_SEATS * 2));
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PHASE_SET = new Set(Object.values(PHASES));
const SUMMARY_PHASES = new Set([...PHASE_SET, 'playing', 'finished']);
const FOG_PHASES = new Set(['night','day','vote']);
const ROOM_CODE = /^[A-Z0-9]{1,20}$/;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const CARD = /^[2-9TJQKA][shdc]$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const timer = value => integer(value, 0, MAX_TIMER_MS);
const nullable = (value, check) => value === null || check(value);
const uid = value => typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 20;
const name = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 80;
const game = value => value === 'empty' || Boolean(clubGame(value));
const cards = (value, maximum) => Array.isArray(value) && value.length <= maximum &&
  value.every(card => typeof card === 'string' && CARD.test(card));
const optional = (value, check) => value === undefined || check(value);
const boolean = value => typeof value === 'boolean';
const chips = (value, min = 0) => integer(value, min, MAX_CHIPS);
const boundedString = (value, max) => typeof value === 'string' && value.length <= max;

function invalid(section) {
  throw new Error(`存档数据无效：${section}`);
}

function copyJson(data) {
  // Bound traversal before allocating the clone. Do not run accessors or
  // toJSON hooks on objects supplied directly to the restore entry point.
  let nodes = 0, bytes = 0;
  const seen = new Set();
  function budget(cost) {
    bytes += cost;
    if (bytes > MAX_JSON_BYTES) invalid('存档过大');
  }
  function property(obj, key) {
    const field = Object.getOwnPropertyDescriptor(obj, key);
    if (!field) return undefined;
    if (!Object.hasOwn(field, 'value')) invalid('字段类型');
    return field.value;
  }
  function copy(value, depth) {
    if (++nodes > MAX_JSON_NODES || depth > 48) invalid('存档过大或层级过深');
    budget(4);
    if (value === null || value === undefined || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') { budget(Buffer.byteLength(value)); return value; }
    if (typeof value !== 'object' || seen.has(value) || (!Array.isArray(value) && !isRecord(value))) invalid('字段类型');
    seen.add(value);
    let out;
    if (Array.isArray(value)) {
      if (value.length > MAX_COLLECTION) invalid('存档列表过大');
      out = Array.from({ length: value.length }, (_, i) => copy(property(value, i), depth + 1) ?? null);
    } else {
      out = {};
      for (const key of Object.keys(value)) {
        if (FORBIDDEN_KEYS.has(key)) invalid('字段');
        budget(Buffer.byteLength(key));
        const field = copy(property(value, key), depth + 1);
        if (field !== undefined) out[key] = field;
      }
    }
    seen.delete(value);
    return out;
  }
  return copy(data, 0);
}

// Only these fields may leave the main process through the save-slot list.
// Added v1 fields are optional so old encrypted slots remain readable.
function publicSaveSummary(summary) {
  if (!isRecord(summary)) invalid('楼层摘要');
  const { game: current, floorNumber, floorCount, phase } = summary;
  if (!game(current) || !integer(floorCount, 1, 8) || !integer(floorNumber, 1, floorCount) || !(SUMMARY_PHASES.has(phase)||current==='fogbell'&&FOG_PHASES.has(phase))) {
    invalid('楼层摘要');
  }
  const visible = { game: current, floorNumber, floorCount, phase };
  if (Object.hasOwn(summary, 'roomCode')) {
    if (typeof summary.roomCode !== 'string' || !ROOM_CODE.test(summary.roomCode)) invalid('摘要房间号');
    visible.roomCode = summary.roomCode;
  }
  if (Object.hasOwn(summary, 'playerCount')) {
    if (!integer(summary.playerCount, 1)) invalid('摘要玩家人数');
    visible.playerCount = summary.playerCount;
  }
  if (Object.hasOwn(summary, 'floors')) {
    if (!Array.isArray(summary.floors) || summary.floors.length !== floorCount) invalid('摘要楼层数');
    visible.floors = Array.from(summary.floors, (floor, index) => {
      if (!isRecord(floor) || floor.number !== index + 1 || !game(floor.game)) invalid('摘要楼层玩法');
      return { number: floor.number, game: floor.game };
    });
    if (visible.floors[floorNumber - 1].game !== current) invalid('摘要当前楼层玩法');
  }
  return visible;
}

function ownerIsValid(owner) {
  return isRecord(owner) && uid(owner.clientUid) && typeof owner.playerToken === 'string' && UUID.test(owner.playerToken) &&
    name(owner.nickname) && typeof owner.avatar === 'string' && owner.avatar.length <= 32;
}

function pokerConfig(config) {
  if (!isRecord(config) || !integer(config.maxSeats, 2, MAX_SEATS) || !['cash', 'sng'].includes(config.mode) ||
      !chips(config.startingStack, 1) || !chips(config.bigBlind, 2) || !chips(config.smallBlind, 1) ||
      config.smallBlind * 2 !== config.bigBlind || !boolean(config.allowCoach) ||
      config.turnTimeLimitSec !== normalizeTurnTimeLimit(config.turnTimeLimitSec) || !boundedString(config.dealerAvatar, 32)) invalid('德州桌规');
  const s = config.sng;
  if (config.mode === 'sng' && (!isRecord(s) || !integer(s.initialBB, 2, 1e12) || s.initialBB % 2 ||
      !integer(s.entries, 1, 10) || !integer(s.minutes, 1, 60) || !['slow', 'standard', 'fast', 'custom'].includes(s.speed) ||
      !boolean(s.perHand) || !nullable(s.maxLevel, n => integer(n, 1)) || !optional(s.allowLateJoin, boolean) ||
      !Array.isArray(s.levels) || s.levels.length > 64 || s.levels.some((row, i) => !isRecord(row) ||
        !integer(row.bb, 2, 1e12) || row.bb % 2 || row.bb <= (s.levels[i - 1]?.bb ?? 0) || !integer(row.minutes, 1, 60)))) {
    invalid('锦标赛桌规');
  }
}

function validateSettlement(engine) {
  const settled = engine.settlement;
  const handSeat = n => integer(n, 0, MAX_SEATS - 1);
  const seatList = list => Array.isArray(list) && list.length <= MAX_SEATS && list.every(handSeat);
  const amounts = (map, minimum = 0) => isRecord(map) && Object.entries(map).every(([key, value]) =>
    /^[0-8]$/.test(key) && integer(value, minimum, MAX_CHIPS));
  if (!isRecord(settled) || settled.handId !== engine.handId || !['fold', 'showdown'].includes(settled.reason) ||
      !amounts(settled.payouts) || !amounts(settled.netChange, -MAX_CHIPS) || !Array.isArray(settled.pots) ||
      settled.pots.length > MAX_SEATS || !settled.pots.every(pot => isRecord(pot) && chips(pot.amount) &&
        seatList(pot.winners) && seatList(pot.eligibleSeats) && amounts(pot.payouts)) ||
      !Array.isArray(settled.showdown) || settled.showdown.length > MAX_SEATS ||
      !settled.showdown.every(hand => isRecord(hand) && handSeat(hand.seatIndex) && cards(hand.holeCards, 2) &&
        hand.holeCards.length === 2 && cards(hand.bestFive, 5) && hand.bestFive.length === 5 && name(hand.handName)) ||
      (engine.projectSettledSeats && (!Array.isArray(engine.settledSeatLayout) ||
        engine.settledSeatLayout.length > MAX_SEATS || !engine.settledSeatLayout.every(seat => isRecord(seat) &&
          handSeat(seat.handSeat) && nullable(seat.seatIndex, n => integer(n, 0, engine.config.maxSeats - 1)) && name(seat.nickname))))) {
    invalid('德州结算');
  }
}

function validatePoker({ config, engine, sng, pendingDeskSettings, settlementTimes }) {
  pokerConfig(config);
  if (!isRecord(engine)) invalid('德州牌局');
  pokerConfig(engine.config);
  const seatIndex = n => integer(n, 0, config.maxSeats - 1);
  const live = engine.phase !== PHASES.WAITING && engine.phase !== PHASES.HAND_OVER;
  if (engine.config.maxSeats !== config.maxSeats || engine.config.mode !== config.mode ||
      !Array.isArray(engine.seats) || engine.seats.length !== config.maxSeats || !PHASE_SET.has(engine.phase) ||
      !integer(engine.handId) || !cards(engine.board, 5) || !cards(engine.deck, 52) ||
      ![0, 52].includes(engine.deck.length) || new Set(engine.deck).size !== engine.deck.length ||
      !integer(engine.deckPos, 0, engine.deck.length) || !nullable(engine.actingSeat, seatIndex) ||
      ![engine.buttonSeat, engine.sbSeat, engine.bbSeat].every(i => nullable(i, seatIndex)) ||
      (live && (engine.deck.length !== 52 || engine.settlement !== null || !engine.allInRunout && engine.actingSeat === null)) ||
      (engine.phase === PHASES.HAND_OVER && !isRecord(engine.settlement)) ||
      !Array.isArray(engine.actionLog) || !Array.isArray(engine.handActions) || !isRecord(engine.handStartStacks) ||
      !chips(engine.currentBet) || !integer(engine.fullRaiseCount) || !chips(engine.minRaiseIncrement, 1) ||
      !Array.isArray(engine.processedActionIds) || engine.processedActionIds.some(id => !boundedString(id, 16_384)) ||
      !(pendingDeskSettings === null || isRecord(pendingDeskSettings) && integer(pendingDeskSettings.maxSeats, 2, MAX_SEATS) &&
        boolean(pendingDeskSettings.allowCoach)) || !isRecord(settlementTimes) ||
      !isSettlementMs(settlementTimes.foldMs) || !isSettlementMs(settlementTimes.showdownMs)) invalid('德州牌局');
  const dealt = [];
  for (const [index, seat] of engine.seats.entries()) {
    if (seat === null) continue;
    if (!isRecord(seat) || seat.seatIndex !== index || !boolean(seat.isAI) || !name(seat.nickname) ||
        !chips(seat.stack) || !chips(seat.totalCommitted) || !chips(seat.streetBet) || !chips(seat.totalBuyIn) ||
        seat.streetBet > seat.totalCommitted || !nullable(seat.holeCards, hand => cards(hand, 2) && hand.length === 2) ||
        ![seat.isHost, seat.leftTable, seat.inHand, seat.folded, seat.allIn].every(boolean)) invalid('德州座位');
    if (seat.holeCards) dealt.push(...seat.holeCards);
  }
  // The engine's cursor counts dealt hole cards only; community cards are
  // indexed separately immediately after that prefix of the deck.
  const drawn = new Set(engine.deck.slice(0, engine.deckPos));
  const boardSize = { [PHASES.WAITING]: 0, [PHASES.PREFLOP]: 0, [PHASES.FLOP]: 3, [PHASES.TURN]: 4, [PHASES.RIVER]: 5 };
  if (dealt.some(card => !drawn.has(card)) || new Set(dealt).size !== dealt.length ||
      ![0, 3, 4, 5].includes(engine.board.length) || engine.board.some((card, i) => card !== engine.deck[engine.deckPos + i]) ||
      (Object.hasOwn(boardSize, engine.phase) && engine.board.length !== boardSize[engine.phase]) ||
      (live && (engine.deckPos !== engine.seats.filter(seat => seat?.inHand).length * 2 || dealt.length !== engine.deckPos)) ||
      (engine.actingSeat !== null && !engine.seats[engine.actingSeat]?.inHand)) invalid('德州发牌或行动座位');
  if (engine.phase === PHASES.HAND_OVER) validateSettlement(engine);
  if (config.mode === 'sng') {
    if (!isRecord(sng) || !['waiting', 'running', 'finished'].includes(sng.phase) ||
        !integer(sng.elapsedMs) || !integer(sng.dealtHands) || !Array.isArray(sng.rows) ||
        sng.rows.some(row => !isRecord(row) || !seatIndex(row.seatIndex) || !boolean(row.isAI) ||
          (row.isAI ? row.clientUid !== null : !uid(row.clientUid)) || !name(row.nickname) ||
          !integer(row.entriesUsed, 1, 10) || !chips(row.startStack)) ||
        !optional(sng.minuteChanges, changes => Array.isArray(changes) && changes.length <= 512 && changes.every(change =>
          isRecord(change) && integer(change.level, 1) && integer(change.minutes, 1, 60)))) invalid('锦标赛');
  } else if (sng !== undefined) invalid('锦标赛与桌规不一致');
}

function validateIdentities(snapshot, owner, club, cloud) {
  if (!Array.isArray(snapshot.players) || !Array.isArray(snapshot.walkProfiles) || !Array.isArray(snapshot.departedPlayers) ||
      snapshot.players.length > MAX_SEATS || snapshot.walkProfiles.length > 256 || snapshot.departedPlayers.length > 256) invalid('房间成员');
  const seats = new Set(), spectators = new Set(), activeSeats = new Set();
  const byUid = new Map(), byToken = new Map(), byAlias = new Map(), hosts = [];
  function record(player) {
    if (!ownerIsValid(player) || (player.playerId != null && !uid(player.playerId)) || player.isAI === true) invalid('玩家身份');
    const { clientUid, playerToken } = player;
    if (byUid.has(clientUid) && byUid.get(clientUid) !== playerToken ||
        byToken.has(playerToken) && byToken.get(playerToken) !== clientUid) invalid('重复玩家凭据');
    byUid.set(clientUid, playerToken);
    byToken.set(playerToken, clientUid);
    const alias = player.playerId ?? clientUid;
    if (byAlias.has(alias) && byAlias.get(alias) !== clientUid) invalid('重复玩家身份');
    byAlias.set(alias, clientUid);
    if (player.isHost) hosts.push(player);
  }
  for (const player of snapshot.players) {
    if (!isRecord(player) || !integer(player.seatIndex, 0, snapshot.config.maxSeats - 1) || seats.has(player.seatIndex)) invalid('重复或无效的德州座位');
    const seat = snapshot.engine.seats[player.seatIndex];
    if (!seat || seat.clientUid !== player.clientUid || seat.isAI !== player.isAI ||
        (!player.leftTable && seat.isHost !== !!player.isHost)) invalid('德州座位与身份不一致');
    seats.add(player.seatIndex);
    if (player.isAI) {
      if (player.isHost || player.playerToken) invalid('电脑身份');
      continue;
    }
    if (!player.leftTable) {
      if (activeSeats.has(player.clientUid)) invalid('重复入座');
      activeSeats.add(player.clientUid);
    } else if (player.isHost) invalid('房主座位');
    record(player);
  }
  if (seats.size !== snapshot.engine.seats.filter(Boolean).length) invalid('缺少德州座位身份');
  for (const profile of snapshot.walkProfiles) {
    if (!isRecord(profile) || profile.seatIndex !== null || spectators.has(profile.clientUid) || activeSeats.has(profile.clientUid)) invalid('重复或无效的观战身份');
    record(profile);
    spectators.add(profile.clientUid);
  }
  if (hosts.length !== 1 || hosts[0].clientUid !== owner.clientUid || hosts[0].playerToken !== owner.playerToken ||
      hosts[0].nickname !== owner.nickname || hosts[0].avatar !== owner.avatar ||
      !club.members.some(member => isRecord(member) && member.clientUid === owner.clientUid)) invalid('存档房主');
  const departed = new Set();
  for (const entry of snapshot.departedPlayers) {
    if (!Array.isArray(entry) || entry.length !== 2 || !isRecord(entry[1])) invalid('离席记录');
    const [key, player] = entry;
    if (!uid(key) || key !== player.clientUid || departed.has(key) || !chips(player.stack) || !chips(player.totalBuyIn) ||
        !integer(player.lastSeatIndex, 0, MAX_SEATS - 1)) invalid('离席记录');
    departed.add(key);
    if (cloud && player.playerToken !== undefined) {
      if (player.isHost) invalid('离席房主');
      record(player);
    } else if (!byUid.has(key)) invalid('离席记录');
  }
  for (const [alias, canonical] of byAlias) {
    if (byUid.has(alias) && canonical !== alias) invalid('玩家身份冲突');
  }
  return { byUid, byToken, byAlias };
}

function decodeSave(data, { cloud = false } = {}) {
  const value = copyJson(data);
  if (!isRecord(value) || value.version !== SAVE_VERSION) throw new Error('不支持此存档版本');
  const { owner, snapshot, club, summary, savedAt } = value;
  if (!ownerIsValid(owner) || !integer(savedAt, 1) || !isRecord(snapshot) || !isRecord(club) || !isRecord(summary) ||
      typeof snapshot.roomCode !== 'string' || !ROOM_CODE.test(snapshot.roomCode) || !game(snapshot.startGame) ||
      snapshot.startGame !== club.startGame || !Array.isArray(club.floors) || !integer(club.floors.length, 1, 8) ||
      !Array.isArray(club.members) || club.members.length > 256 || !boolean(snapshot.paused) ||
      ![snapshot.autoStart, snapshot.walkEnabled, snapshot.walkModeLocked].every(boolean) ||
      !optional(snapshot.enableP2p, boolean) || !optional(snapshot.clubPractice, boolean) ||
      !optional(snapshot.flatTable, boolean) || !optional(snapshot.practiceGame, g => Boolean(clubGame(g))) ||
      !optional(snapshot.transport, t => t === 'eos') ||
      !optional(snapshot.p2pPeers, peers => boundedString(peers, 4096) || Array.isArray(peers) &&
        peers.length <= 64 && peers.every(peer => boundedString(peer, 512))) ||
      !timer(snapshot.aiDelayMs) || !nullable(snapshot.handOverCooldownOverrideMs, timer) ||
      !timer(snapshot.turnTimeLimitMs) || !timer(snapshot.allInRunoutDelayMs) || typeof snapshot.steppedAllInRunout !== 'boolean' ||
      !nullable(snapshot.clubPracticeAiCount, n => integer(n, 0, MAX_SEATS - 1)) ||
      !nullable(snapshot.pausedRemainingMs, timer) || !nullable(snapshot.pausedHandOverMs, timer) || !nullable(snapshot.pausedRunoutMs, timer)) invalid('房间或计时');
  if (Object.hasOwn(snapshot, 'walkRules')) {
    snapshot.walkRules = normalizeWalkRules(snapshot.walkRules);
    if (!isWalkRules(snapshot.walkRules)) invalid('房间体力设置');
  }
  const visible = publicSaveSummary(summary);
  if (visible.floorCount !== club.floors.length ||
      (visible.roomCode !== undefined && visible.roomCode !== snapshot.roomCode) ||
      (visible.playerCount !== undefined && visible.playerCount !== club.members.length) ||
      visible.floors?.some((floor, i) => floor.number !== club.floors[i]?.number || floor.game !== club.floors[i]?.game)) {
    invalid('整房摘要与存档不一致');
  }
  validatePoker(snapshot);
  if (snapshot.pausedTurn !== null) {
    const turn = snapshot.pausedTurn;
    if (!isRecord(turn) || turn.handId !== snapshot.engine.handId || turn.phase !== snapshot.engine.phase ||
        turn.seatIndex !== snapshot.engine.actingSeat || !integer(turn.seatIndex, 0, snapshot.config.maxSeats - 1)) invalid('当前行动计时');
  }
  const credentials = validateIdentities(snapshot, owner, club, cloud);
  const ownerFloorId = club.members.find(member => member?.clientUid === owner.clientUid)?.floor;
  const ownerFloor = club.floors.find(floor => floor?.id === ownerFloorId);
  if (!ownerFloor || ownerFloor.game !== summary.game || ownerFloor.number !== summary.floorNumber) invalid('房主楼层摘要');
  return { owner, snapshot, club, credentials };
}

module.exports = { SAVE_VERSION, copyJson, decodeSave, publicSaveSummary, validatePoker };
