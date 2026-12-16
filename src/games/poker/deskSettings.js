'use strict';

const { MAX_SEATS } = require('../../shared/protocol');

const rejected = message => ({ ok: false, status: 'rejected', message });

// Human seats (including disconnected/stood reservations) take priority over AI.
// Keep the lowest seats of each group where possible and move displaced players
// in ascending old-seat order into the lowest available positions.
function planSeats(desk, maxSeats) {
  const slots = new Map();
  for (const [index, player] of desk.engine.seats.entries()) {
    if (player && !player.leftTable) slots.set(index, player);
  }
  for (const [index, player] of desk.players ?? []) {
    if (!player.leftTable && !slots.has(index)) slots.set(index, player);
  }
  const byIndex = [...slots.keys()].sort((a, b) => a - b);
  const humans = byIndex.filter(index => !slots.get(index).isAI);
  const hostReserved = desk.hostSeatReserved && !slots.has(0);
  const capacity = maxSeats - Number(Boolean(hostReserved));
  if (humans.length > capacity) return null;

  const ai = byIndex.filter(index => slots.get(index).isAI);
  const kept = [...humans, ...ai.slice(0, capacity - humans.length)].sort((a, b) => a - b);
  const mapping = new Map(kept.filter(i => i < maxSeats).map(i => [i, i]));
  const taken = new Set(mapping.values());
  if (hostReserved) taken.add(0);
  let next = 0;
  for (const old of kept) {
    if (mapping.has(old)) continue;
    while (taken.has(next)) next++;
    mapping.set(old, next);
    taken.add(next);
  }
  return mapping;
}

function resizeRoomPlayers(desk, mapping) {
  if (desk.players) {
    const rows = [...desk.players];
    const timers = new Map();
    for (const [from, player] of rows) {
      const to = mapping.get(from);
      if (to === from) continue;
      if (desk.offlineTimers?.has(from)) {
        const timer = desk.offlineTimers.get(from);
        desk.offlineTimers.delete(from);
        if (to === undefined) clearTimeout(timer);
        else timers.set(to, timer);
      }
      desk.players.delete(from);
      if (to === undefined && player.ws?.seatIndex === from) player.ws.seatIndex = null;
    }
    for (const [from, player] of rows) {
      const to = mapping.get(from);
      if (to === undefined || to === from) continue;
      player.seatIndex = to;
      if (player.ws) player.ws.seatIndex = to;
      desk.players.set(to, player);
      const profile = desk.walkProfiles?.get(player.clientUid);
      if (profile?.lastSeatIndex === from) profile.lastSeatIndex = to;
    }
    // Timeout callbacks resolve the player's current index while preserving
    // the original reconnect grace period.
    for (const [to, timer] of timers) desk.offlineTimers.set(to, timer);
  }
  if (desk.members) {
    for (const [uid, from] of desk.members) {
      const to = mapping.get(from);
      if (to !== undefined) desk.members.set(uid, to);
    }
  }
}

function commit(desk, walk, { maxSeats, allowCoach }, mapping) {
  if (mapping) {
    desk.engine.resizeSeats(maxSeats, mapping);
    resizeRoomPlayers(desk, mapping);
    desk.config.maxSeats = maxSeats;
    if (walk) {
      // Scene overlays are indexed independently of the socket/table maps.
      if (walk.seatHits) {
        const hits = [...walk.seatHits];
        walk.seatHits.clear();
        for (const [from, hit] of hits) {
          const to = from === -1 ? from : mapping.get(from);
          if (to !== undefined) walk.seatHits.set(to, hit);
        }
      }
      walk.room.config.maxSeats = maxSeats;
      walk.reconfigureSeats(maxSeats, false);
    }
  }
  desk.engine.config.allowCoach = desk.config.allowCoach = allowCoach;
  desk.pendingDeskSettings = null;
  return { ok: true, status: 'applied', message: `桌面设置已保存（${maxSeats} 人桌）。` };
}

function applyDeskSettings(desk, walk, { maxSeats, allowCoach } = {}) {
  if (typeof allowCoach !== 'boolean' || !Number.isInteger(maxSeats) || maxSeats < 2 || maxSeats > MAX_SEATS) {
    return rejected(`请选择 2–${MAX_SEATS} 个座位。`);
  }
  if (maxSeats === desk.config.maxSeats) return commit(desk, walk, { maxSeats, allowCoach }, null);
  if (desk.sng && desk.sng.state.phase !== 'waiting') {
    return rejected('锦标赛已开始或结束，不能调整桌内人数。');
  }
  const mapping = planSeats(desk, maxSeats);
  if (!mapping) return rejected('所选人数少于真人及保留座位数，不能缩桌。');
  if (desk.engine.isHandInProgress()) {
    desk.pendingDeskSettings = { maxSeats, allowCoach };
    return { ok: true, status: 'queued', message: `已排队，本手结束后调整为 ${maxSeats} 人桌。` };
  }
  return commit(desk, walk, { maxSeats, allowCoach }, mapping);
}

function flushDeskSettings(desk, walk) {
  if (!desk.pendingDeskSettings || desk.engine.isHandInProgress() || desk.pendingHandoff) return null;
  const settings = desk.pendingDeskSettings;
  desk.pendingDeskSettings = null;
  return applyDeskSettings(desk, walk, settings);
}

module.exports = { applyDeskSettings, flushDeskSettings };
