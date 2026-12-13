'use strict';

const { blindLevel } = require('../shared/protocol');

const REENTRY_MS = 20_000;

class SitAndGo {
  constructor(config, snapshot) {
    this.config = config;
    this.state = snapshot ? structuredClone(snapshot) : {
      phase: 'waiting',
      elapsedMs: 0,
      settledHandId: null,
      rows: []
    };
    this.resumedAt = null;
  }

  elapsed(now) {
    return this.state.elapsedMs + (this.resumedAt === null ? 0 : Math.max(0, now - this.resumedAt));
  }

  setClock(active, now) {
    if (active && this.state.phase === 'running') {
      this.resumedAt ??= now;
    } else {
      this.state.elapsedMs = this.elapsed(now);
      this.resumedAt = null;
    }
  }

  snapshot(now) {
    return structuredClone({ ...this.state, elapsedMs: this.elapsed(now) });
  }

  blinds(now) {
    const elapsedMs = this.elapsed(now);
    let level = 1;
    let current = blindLevel(this.config, level);
    let end = current.minutes * 60_000;
    let next = blindLevel(this.config, level + 1);
    while (elapsedMs >= end && next && next.bb !== current.bb) {
      level += 1;
      current = next;
      end += current.minutes * 60_000;
      next = blindLevel(this.config, level + 1);
    }
    return {
      level,
      bb: current.bb,
      remainingMs: Math.max(0, end - elapsedMs),
      nextBB: next?.bb !== current.bb ? next?.bb ?? null : null,
      elapsedMs
    };
  }

  start(players, seats, now) {
    this.state.phase = 'running';
    this.state.rows = [...players].filter((player) => !player.leftTable && seats[player.seatIndex]?.stack > 0)
      .sort((a, b) => a.seatIndex - b.seatIndex)
      .map(({ seatIndex, clientUid, nickname, isAI, avatar, aiDifficulty, aiPersona }) => ({
        seatIndex, clientUid, nickname, isAI, avatar, aiDifficulty, aiPersona,
        entriesUsed: 1,
        startStack: 0,
        pendingUntil: null,
        eliminatedHandId: null,
        rank: null
      }));
    this.setClock(true, now);
  }

  row(seatIndex) {
    return this.state.rows.find((row) => row.seatIndex === seatIndex);
  }

  eliminate(row, handId, startStack) {
    row.pendingUntil = null;
    row.eliminatedHandId = handId;
    row.startStack = startStack;
  }

  updateRanks(now) {
    const remaining = this.state.rows.filter((row) => row.eliminatedHandId === null);
    const eliminated = this.state.rows.filter((row) => row.eliminatedHandId !== null)
      .sort((a, b) => a.eliminatedHandId - b.eliminatedHandId || a.startStack - b.startStack);
    const rankAsOfHand = Math.min(Infinity, ...remaining.filter((row) => row.pendingUntil !== null)
      .map((row) => row.bustedHandId));
    for (let index = eliminated.length - 1; index >= 0; index -= 1) {
      const row = eliminated[index];
      const higher = eliminated[index + 1];
      row.rank = row.eliminatedHandId >= rankAsOfHand ? null
        : higher?.eliminatedHandId === row.eliminatedHandId && higher.startStack === row.startStack
          ? higher.rank : this.state.rows.length - index;
    }
    if (remaining.length <= 1 && remaining.every((row) => row.pendingUntil === null)) {
      if (remaining[0]) remaining[0].rank = 1;
      this.state.phase = 'finished';
      this.setClock(false, now);
    }
  }

  view(player, seats, players, now) {
    const { level, remainingMs, nextBB, elapsedMs } = this.blinds(now);
    const { phase } = this.state;
    const rows = phase === 'waiting'
      ? [...players].filter((entry) => !entry.leftTable).sort((a, b) => a.seatIndex - b.seatIndex).map((entry) => ({
        ...entry, entriesUsed: 1, eliminatedHandId: null, rank: null
      })) : this.state.rows;
    return {
      phase, level, remainingMs, nextBB, elapsedMs,
      awaitingReentry: rows.some(row => row.pendingUntil != null),
      rows: rows.map(({ seatIndex, clientUid, nickname, entriesUsed, eliminatedHandId, rank }) => ({
        nickname, seatIndex, entriesUsed, rank, out: eliminatedHandId !== null,
        stack: eliminatedHandId === null ? seats[seatIndex]?.stack ?? 0 : 0,
        isSelf: Boolean(player?.clientUid && clientUid === player.clientUid)
      })),
      pendingMs: player?.seatIndex == null || this.row(player.seatIndex)?.pendingUntil == null ? null
        : Math.max(0, this.row(player.seatIndex).pendingUntil - elapsedMs),
      canSit: phase === 'waiting'
    };
  }
}

module.exports = { SitAndGo, REENTRY_MS };
