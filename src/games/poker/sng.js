'use strict';

const { blindLevel } = require('../../shared/protocol');

class SitAndGo {
  constructor(config, snapshot) {
    this.config = config;
    this.state = snapshot ? structuredClone(snapshot) : {
      phase: 'waiting',
      elapsedMs: 0,
      dealtHands: 0,
      settledHandId: null,
      rows: []
    };
    for (const row of this.state.rows) {
      row.reentryPending ??= row.pendingUntil != null;
      delete row.pendingUntil;
    }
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

  blinds(now, nextHand = false) {
    const elapsedMs = this.elapsed(now);
    const { perHand, maxLevel } = this.config.sng;
    const plannedLevel = perHand
      ? Math.max(1, (this.state.dealtHands ?? 0) + Number(nextHand))
      : Infinity;
    let level = 1;
    let current = this.levelBlinds(level);
    let end = current.minutes * 60_000;
    let next = blindLevel(this.config, level + 1);
    while ((perHand ? level < plannedLevel : elapsedMs >= end) && next.bb !== current.bb) {
      level += 1;
      current = next;
      end += current.minutes * 60_000;
      next = blindLevel(this.config, level + 1);
    }
    return {
      level,
      bb: current.bb,
      remainingMs: perHand ? 0 : Math.max(0, end - elapsedMs),
      nextBB: next.bb !== current.bb ? next.bb : null,
      perHand,
      maxLevel,
      elapsedMs
    };
  }

  levelBlinds(level) {
    const blinds = blindLevel(this.config, level);
    const override = this.state.minuteChanges?.findLast(change => change.level <= level);
    return override ? { ...blinds, minutes: override.minutes } : blinds;
  }

  setBlindMinutes(minutes, now) {
    const { level } = this.blinds(now);
    this.state.minuteChanges = (this.state.minuteChanges ?? []).filter(change => change.level < level);
    this.state.minuteChanges.push({ level, minutes });
  }

  handDealt() {
    this.state.dealtHands = (this.state.dealtHands ?? 0) + 1;
  }

  start(players, seats, now) {
    this.state.phase = 'running';
    this.state.rows = [];
    const entrants = [...players].filter(player => !player.leftTable && seats[player.seatIndex]?.stack > 0)
      .sort((a, b) => a.seatIndex - b.seatIndex);
    for (const player of entrants) this.addEntrant(player);
    this.setClock(true, now);
  }

  addEntrant({ seatIndex, clientUid, nickname, isAI, avatar, aiDifficulty, aiPersona }) {
    this.state.rows.push({
      seatIndex, clientUid, nickname, isAI, avatar, aiDifficulty, aiPersona,
      entriesUsed: 1, startStack: 0, reentryPending: false, reentryQueued: false,
      eliminatedHandId: null, rank: null
    });
  }

  row(seatIndex) {
    return this.state.rows.find(row => row.seatIndex === seatIndex && row.eliminatedHandId === null);
  }

  eliminate(row, handId, startStack) {
    row.moveSeat = null;
    row.reentryPending = false;
    row.reentryQueued = false;
    row.eliminatedHandId = handId;
    row.startStack = startStack;
  }

  removeAI(row, handId, startStack, stack) {
    if (!row?.isAI) return;
    const wasBusted = row.pendingRemoval && stack === 0;
    delete row.pendingRemoval;
    row.removedByHost = true;
    if (this.state.phase === 'finished') {
      // The chair can be cleared without rewriting the completed results.
      row.finalStack = stack;
      return;
    }
    this.eliminate(row, handId, startStack);
    if (!wasBusted) {
      // Regular busts happen first. Administrative forfeits between the
      // same two hands are ranked in the order in which they took effect.
      row.removalOrder = 1 + this.state.rows.filter(other =>
        other.eliminatedHandId === handId && other.removalOrder > 0).length;
    }
  }

  updateRanks(now) {
    const remaining = this.state.rows.filter((row) => row.eliminatedHandId === null);
    const eliminated = this.state.rows.filter((row) => row.eliminatedHandId !== null)
      .sort((a, b) => a.eliminatedHandId - b.eliminatedHandId ||
        (a.removalOrder ?? 0) - (b.removalOrder ?? 0) || a.startStack - b.startStack);
    const rankAsOfHand = Math.min(Infinity, ...remaining.filter((row) => row.reentryPending)
      .map((row) => row.bustedHandId));
    for (let index = eliminated.length - 1; index >= 0; index -= 1) {
      const row = eliminated[index];
      const higher = eliminated[index + 1];
      row.rank = row.eliminatedHandId >= rankAsOfHand ? null
        : higher?.eliminatedHandId === row.eliminatedHandId && !higher.removalOrder && !row.removalOrder &&
          higher.startStack === row.startStack
          ? higher.rank : this.state.rows.length - index;
    }
    if (remaining.length <= 1 && remaining.every((row) => !row.reentryPending)) {
      if (remaining[0]) remaining[0].rank = 1;
      this.state.phase = 'finished';
      this.setClock(false, now);
    }
  }

  view(player, seats, players, now, moveSeats, waitingForSeats, joinSeats, returnSeat) {
    const { level, remainingMs, nextBB, perHand, maxLevel, elapsedMs } = this.blinds(now);
    const { phase } = this.state;
    const rows = phase === 'waiting'
      ? [...players].filter((entry) => !entry.leftTable).sort((a, b) => a.seatIndex - b.seatIndex).map((entry) => ({
        ...entry, entriesUsed: 1, eliminatedHandId: null, rank: null
      })) : this.state.rows;
    const ownRow = player && rows.find(row => row.clientUid === player.clientUid);
    const funded = rows.filter(row => row.eliminatedHandId === null && !row.removedByHost && seats[row.seatIndex]?.stack > 0);
    return {
      phase, level, remainingMs, nextBB, perHand, maxLevel, elapsedMs, waitingForSeats,
      allowLateJoin: this.config.sng.allowLateJoin,
      awaitingReentry: funded.length < 2 && rows.some(row => row.reentryPending),
      rows: rows.map(({ seatIndex, clientUid, nickname, entriesUsed, eliminatedHandId, rank, finalStack }) => ({
        nickname, seatIndex, entriesUsed, rank, out: eliminatedHandId !== null,
        stack: eliminatedHandId === null ? (finalStack ?? seats[seatIndex]?.stack ?? 0) : 0,
        isSelf: Boolean(player?.clientUid && clientUid === player.clientUid)
      })),
      pendingMs: null,
      minutes: this.levelBlinds(level).minutes,
      minuteChanges: this.state.minuteChanges ?? [],
      canWithdraw: phase === 'running' && ownRow?.eliminatedHandId === null,
      returnSeat,
      moveSeat: ownRow?.moveSeat ?? null,
      moveSeats,
      joinSeats,
      canReenter: Boolean(ownRow?.reentryPending && !ownRow.reentryQueued),
      reentryQueued: Boolean(ownRow?.reentryQueued),
      canSit: joinSeats.length > 0 || returnSeat !== null
    };
  }
}

module.exports = { SitAndGo };
