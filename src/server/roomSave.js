'use strict';

const { PHASES, MAX_SEATS, clubGame, isWalkRules, normalizeWalkRules } = require('../shared/protocol');

const SAVE_VERSION = 1;
const MAX_TIMER_MS = 2_147_483_647;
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
const cards = (value, maximum) => Array.isArray(value) && value.length <= maximum && value.every(card => CARD.test(card));

function invalid(section) {
  throw new Error(`存档数据无效：${section}`);
}

function copyJson(data) {
  let json;
  try {
    json = JSON.stringify(data, (key, value) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) invalid('字段');
      if (typeof value === 'object' && value !== null && !Array.isArray(value) && !isRecord(value)) invalid('字段类型');
      if (['function', 'symbol'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value)) invalid('字段类型');
      return value;
    });
    return JSON.parse(json);
  } catch (error) {
    if (error?.message?.startsWith('存档数据无效')) throw error;
    invalid('不能转换为 JSON');
  }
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

function validatePoker(snapshot) {
  const { config, engine } = snapshot;
  if (!isRecord(config) || !integer(config.maxSeats, 2, MAX_SEATS) || !['cash', 'sng'].includes(config.mode) ||
      !integer(config.startingStack, 1) || !integer(config.bigBlind, 2) || !integer(config.smallBlind, 1) ||
      config.smallBlind * 2 !== config.bigBlind || !isRecord(engine) || !isRecord(engine.config) ||
      engine.config.maxSeats !== config.maxSeats || engine.config.mode !== config.mode ||
      !Array.isArray(engine.seats) || engine.seats.length !== config.maxSeats || !PHASE_SET.has(engine.phase) ||
      !integer(engine.handId) || !cards(engine.board, 5) || !cards(engine.deck, 52) ||
      !integer(engine.deckPos, 0, engine.deck.length) || !nullable(engine.actingSeat, n => integer(n, 0, config.maxSeats - 1)) ||
      !Array.isArray(engine.actionLog) || !Array.isArray(engine.handActions) || !isRecord(engine.handStartStacks) ||
      !integer(engine.currentBet) || !integer(engine.fullRaiseCount) || !integer(engine.minRaiseIncrement, 1) ||
      !Array.isArray(engine.processedActionIds) || engine.processedActionIds.some(id => typeof id !== 'string')) invalid('德州牌局');
  for (const [index, seat] of engine.seats.entries()) {
    if (seat === null) continue;
    if (!isRecord(seat) || seat.seatIndex !== index || typeof seat.isAI !== 'boolean' || !name(seat.nickname) ||
        !integer(seat.stack) || !integer(seat.totalCommitted) || !integer(seat.streetBet) || !integer(seat.totalBuyIn) ||
        !nullable(seat.holeCards, hand => cards(hand, 2) && hand.length === 2)) invalid('德州座位');
  }
  if (engine.actingSeat !== null && !engine.seats[engine.actingSeat]) invalid('德州行动座位');
  if (config.mode === 'sng') {
    const sng = snapshot.sng;
    if (!isRecord(config.sng) || !isRecord(sng) || !['waiting', 'running', 'finished'].includes(sng.phase) ||
        !integer(sng.elapsedMs) || !integer(sng.dealtHands) || !Array.isArray(sng.rows) ||
        sng.rows.some(row => !isRecord(row) || !integer(row.seatIndex, 0, config.maxSeats - 1) ||
          (row.isAI ? row.clientUid !== null : !uid(row.clientUid)) || !name(row.nickname))) {
      invalid('锦标赛');
    }
  }
}

function validateIdentities(snapshot, owner, club) {
  if (!Array.isArray(snapshot.players) || !Array.isArray(snapshot.walkProfiles) || !Array.isArray(snapshot.departedPlayers)) invalid('房间成员');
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
  for (const [alias, canonical] of byAlias) {
    if (byUid.has(alias) && canonical !== alias) invalid('玩家身份冲突');
  }
  return { byUid, byToken, byAlias };
}

function decodeSave(data) {
  const value = copyJson(data);
  if (!isRecord(value) || value.version !== SAVE_VERSION) throw new Error('不支持此存档版本');
  const { owner, snapshot, club, summary, savedAt } = value;
  if (!ownerIsValid(owner) || !integer(savedAt, 1) || !isRecord(snapshot) || !isRecord(club) || !isRecord(summary) ||
      typeof snapshot.roomCode !== 'string' || !ROOM_CODE.test(snapshot.roomCode) || !game(snapshot.startGame) ||
      snapshot.startGame !== club.startGame || !Array.isArray(club.floors) || !integer(club.floors.length, 1, 8) ||
      !Array.isArray(club.members) ||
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
  const credentials = validateIdentities(snapshot, owner, club);
  const ownerFloorId = club.members.find(member => member?.clientUid === owner.clientUid)?.floor;
  const ownerFloor = club.floors.find(floor => floor?.id === ownerFloorId);
  if (!ownerFloor || ownerFloor.game !== summary.game || ownerFloor.number !== summary.floorNumber) invalid('房主楼层摘要');
  // Legacy cash ledgers keyed only by UID never confer a saved identity.
  for (const entry of snapshot.departedPlayers) {
    if (!Array.isArray(entry) || entry.length !== 2 || !credentials.byUid.has(entry[0]) ||
        !isRecord(entry[1]) || entry[1].clientUid !== entry[0]) invalid('离席记录');
  }
  return { owner, snapshot, club, credentials };
}

module.exports = { SAVE_VERSION, copyJson, decodeSave, publicSaveSummary };
