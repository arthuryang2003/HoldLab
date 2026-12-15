'use strict';

const { SEAT_ANGLE_TEMPLATES, SERVER_MSG, AVATARS, WALK_RULE_DEFAULTS } = require('../shared/protocol');

const STEP = 50;
const RADIUS = 0.45;
const WALKER_DIAMETER = 0.96;
const WALKER_HEIGHT = 1.8;
const PEEK_RANGE = 2.2;
const PUNCH_RANGE = 1.85;
const BAT_RANGE = 2.5;
const PUNCH_SWEEP_WIDTH = 0.58;
const BAT_SWEEP_WIDTH = 1.25;
// Wall panels project into the room. Keep the body inside.
const WALL_INSET = 1;
const TABLE_RX = 5.68;
const TABLE_RZ = 4.38;
const TABLE_Y = 1.055;
const CHAIR_CLEARANCE = 1.24;
const SPEED = 0.22;
const SPRINT_SPEED = 0.36;
const MAX_STAMINA = 100;
const SPRINT_COST = 1;
const SPRINT_RESTART_STAMINA = 15;
const STAMINA_RECOVERY_DELAY = 700;
const STAMINA_RECOVERY_PER_STEP = 1;
const GRAVITY = 0.06;
const JUMP_SPEED = 0.45;
// Leave headroom under the ceiling when multiple hits redirect a walker in flight.
const MAX_FLIGHT_Y = 3.1;
const FULL_TURN = 2 * Math.PI;
const ATTACK_FACING_DOT = 0.5;
const BAT_RACKS = [{ x: -9, z: 4 }, { x: 9, z: 4 }];
const DEALER = { x: 0, z: -5.4 };
const clamp = (n, max) => Math.max(-max, Math.min(max, n));
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function tableDistance({ x, z }, padding = 0) {
  return Math.hypot(x / (TABLE_RX + padding), z / (TABLE_RZ + padding));
}

function surfaceHeight(point) {
  return tableDistance(point, 0.09) <= 1 ? TABLE_Y : 0;
}

class WalkRoom {
  constructor(room) {
    this.room = room;
    this.actors = new Map();
    this.pickupBlockedUntil = new Map();
    const angles = SEAT_ANGLE_TEMPLATES[room.config.maxSeats];
    this.seats = angles.map(a => ({
      x: (TABLE_RX + CHAIR_CLEARANCE) * Math.cos(a),
      z: (TABLE_RZ + CHAIR_CLEARANCE) * Math.sin(a)
    }));
    this.furniture = this.seats.map(({ x, z }) => {
      const shift = 1 + 0.30 / Math.hypot(x, z);
      return { x: x * shift, z: z * shift, radius: 0.88 };
    });
    this.furniture.push({ ...DEALER, radius: 1.12 });
    this.bats = BAT_RACKS.flatMap(({ x, z }) => [-0.25, 0.25].map(offset => ({ x: x + offset, z })))
      .map((home, id) => ({ id, home, ...home, y: 0, rack: true, owner: null, flight: null }));
    this.seatHits = new Map();
  }

  blocked(point, y, targetFurniture) {
    if (BAT_RACKS.some(rack => Math.abs(point.x - rack.x) < 0.625 + RADIUS &&
        Math.abs(point.z - rack.z) < 0.28 + RADIUS)) return true;
    const edge = tableDistance(point, RADIUS);
    if (y < TABLE_Y && edge < 1) return true;
    // When stepping off the rail, leave enough floor space for the landing.
    const landing = edge < 1 && !surfaceHeight(point) ? { x: point.x / edge, z: point.z / edge } : point;
    return this.furniture.some(obstacle => obstacle !== targetFurniture && (
      distance(point, obstacle) < obstacle.radius + RADIUS ||
      distance(landing, obstacle) < obstacle.radius + RADIUS
    ));
  }

  movementBlocked(p, point) {
    if (this.blocked(point, p.y)) return true;
    for (const other of this.actors.values()) {
      if (p === other || Math.abs(p.y - other.y) >= WALKER_HEIGHT) continue;
      const end = distance(point, other);
      if (end >= WALKER_DIAMETER) continue;
      // Permit movement out of an overlap, such as when landing on a walker.
      if (end <= distance(p, other) + 1e-6) return true;
    }
    return false;
  }

  move(p, dx, dz) {
    const x = clamp(p.x + dx, 13 - WALL_INSET), z = clamp(p.z + dz, 12 - WALL_INSET);
    if (!this.movementBlocked(p, { x, z })) {
      p.x = x;
      p.z = z;
      return;
    }
    // Resolve each axis when the diagonal is blocked so players slide along obstacles.
    if (!this.movementBlocked(p, { x, z: p.z })) p.x = x;
    if (!this.movementBlocked(p, { x: p.x, z })) p.z = z;
  }

  sync() {
    for (const [ws, actor] of this.actors) {
      if (this.room.spectators.get(ws)?.walk) continue;
      if (actor.bat) this.returnBat(actor.bat);
      this.actors.delete(ws);
    }
    for (const [ws, user] of this.room.spectators) {
      if (!user.walk) continue;
      const actor = this.actors.get(ws);
      if (actor) {
        actor.nickname = user.nickname;
        actor.avatar = AVATARS.find(a => a.id === user.avatar)?.id || AVATARS[0].id;
        continue;
      }
      const last = this.seats[user.lastSeatIndex];
      const seat = last || this.seats[0];
      const p = {
        clientUid: user.clientUid, nickname: user.nickname,
        avatar: AVATARS.find(a => a.id === user.avatar)?.id || AVATARS[0].id,
        x: seat.x, y: 0, z: seat.z, yaw: Math.PI, aimYaw: null,
        hp: 100, punch: 0, hit: 0, hitDuration: 0, hitYaw: 0, hitId: 0, cooldown: 0,
        stamina: MAX_STAMINA, recoverAfter: 0, sprintExhausted: false, running: false,
        dx: 0, dz: 0, expires: 0, sprint: false, attack: false, jump: false, pickup: false,
        bat: false, hand: 'right', airborne: false, vy: 0, knockX: 0, knockZ: 0
      };
      const n = this.actors.size;
      const offset = n ? Math.ceil(n / 2) * (n % 2 ? 1 : -1) : 0;
      if (!last) {
        p.x = clamp(offset * 1.15, 13 - WALL_INSET);
        p.z = 8.4;
      } else {
        const spawnScale = 1 + 1.67 / Math.hypot(seat.x, seat.z);
        p.x *= spawnScale;
        p.z *= spawnScale;
        p.yaw = Math.atan2(-p.x, -p.z);
      }
      if (this.movementBlocked(p, p)) {
        // A seat exit can coincide with a player standing behind that chair.
        const fallback = [offset, 0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8, -8]
          .map(index => ({ x: index * 1.15, z: 8.4 }))
          .find(point => !this.movementBlocked(p, point));
        if (fallback) {
          Object.assign(p, fallback);
          p.yaw = Math.PI;
        }
      }
      this.actors.set(ws, p);
    }
    if (!this.actors.size) {
      if (this.timer) {
        this.stop({ keepPickupCooldowns: true });
        this.send();
      }
      return;
    }
    if (!this.timer) this.timer = setInterval(() => this.step(), STEP).unref();
    this.send();
  }

  stop({ keepPickupCooldowns = false } = {}) {
    clearInterval(this.timer);
    this.timer = null;
    for (const bat of this.bats) this.returnBat(bat);
    this.seatHits.clear();
    this.actors.clear();
    if (!keepPickupCooldowns) this.pickupBlockedUntil.clear();
  }

  near(p) {
    if (!p || p.airborne || p.y > 0) return null;
    // Allow for the chair offset, both collision radii and one blocked sprint step.
    let seat = null, range = 2;
    this.seats.forEach((s, i) => {
      const player = this.room.players.get(i);
      const returning = this.room.canReturnToSeat?.(p.clientUid, i) ??
        (player?.leftTable && player.clientUid === p.clientUid && this.room.engine?.seats[i]?.leftTable);
      if (i === 0 && this.room.hostSeatReserved) return;
      const available = this.room.canJoinSngSeat?.(p.clientUid, i) ?? !player;
      if (!returning && !available && !this.room.canMoveSeat?.(p.clientUid, i)) return;
      const d = distance(s, p);
      if (d <= range) {
        seat = i;
        range = d;
      }
    });
    return seat;
  }

  canSit(ws, i) {
    return Number.isInteger(i) && this.near(this.actors.get(ws)) === i;
  }

  nearPeekSeat(ws) {
    const viewer = this.actors.get(ws);
    if (!viewer || viewer.airborne || viewer.y > 0) return null;
    const spectator = this.room.spectators.get(ws);
    if (spectator?.peekBlockedHandId != null && spectator.peekBlockedHandId === this.room.engine?.handId) return null;
    // An older room snapshot may only have the original seat and current hand.
    if (spectator?.peekBlockedHandId === undefined && this.room.sng?.state.phase === 'running' &&
        this.room.engine?.seats[spectator?.lastSeatIndex]?.sittingOut &&
        this.room.engine.seats[spectator.lastSeatIndex].inHand) return null;
    let result = null;
    let closest = PEEK_RANGE;
    for (const [seatIndex, player] of this.room.players) {
      const seat = this.seats[seatIndex];
      const hand = this.room.engine?.seats[seatIndex];
      if (!seat || player.leftTable || hand?.leftTable || !hand?.inHand ||
          hand.holeCards?.length !== 2) continue;
      const range = distance(viewer, seat);
      if (range > closest || !this.canReach(viewer, { ...seat, y: 0 }, range, this.furniture[seatIndex])) continue;
      result = seatIndex;
      closest = range;
    }
    return result;
  }

  pickupRemainingMs(p, now) {
    return Math.max(0, (this.pickupBlockedUntil.get(p.clientUid) ?? now) - now);
  }

  availableBat(p, now) {
    if (p.bat || p.airborne || this.pickupRemainingMs(p, now)) return null;
    let nearest = null;
    let range = 1.8;
    for (const bat of this.bats) {
      if (bat.owner || bat.flight || Math.abs(p.y - bat.y) > 0.1) continue;
      const d = distance(p, bat);
      if (d <= range && (!nearest || d < range)) {
        nearest = bat;
        range = d;
      }
    }
    return nearest;
  }

  canPickUp(p, now = Date.now()) {
    return Boolean(this.availableBat(p, now));
  }

  returnBat(bat) {
    if (bat.owner) bat.owner.bat = false;
    Object.assign(bat, bat.home, { owner: null, y: 0, rack: true, flight: null });
  }

  dropBat(p, flight = null) {
    const bat = p.bat;
    Object.assign(bat, { owner: null, rack: false, x: p.x, y: p.y, z: p.z, flight });
    p.bat = false;
  }

  advanceBat(bat) {
    const { flight } = bat;
    bat.x = clamp(bat.x + flight.x, 13 - WALL_INSET);
    bat.z = clamp(bat.z + flight.z, 12 - WALL_INSET);
    bat.y += flight.y;
    flight.y -= GRAVITY;
    const surface = surfaceHeight(bat);
    if (flight.y <= 0 && bat.y <= surface) {
      bat.y = surface;
      bat.flight = null;
    }
  }

  input(ws, { dx, dz, punch, attack, jump, pickup, sprint, yaw }) {
    const p = this.actors.get(ws);
    if (!p || !Number.isFinite(dx) || !Number.isFinite(dz)) return;
    const scale = Math.max(1, Math.abs(dx), Math.abs(dz));
    dx /= scale;
    dz /= scale;
    const len = Math.max(1, Math.hypot(dx, dz));
    p.dx = dx / len;
    p.dz = dz / len;
    p.sprint = sprint === true;
    p.aimYaw = Number.isFinite(yaw) ? (yaw % FULL_TURN + FULL_TURN) % FULL_TURN : null;
    p.expires = Date.now() + 350;
    if ((attack === true || punch === true) && p.cooldown <= STEP) p.attack = true;
    if (jump === true && !p.airborne) p.jump = true;
    if (pickup === true) p.pickup = true;
  }

  strike(p, now) {
    const { batCost, punchCost, pickupDelayMs } = this.room.walkRules ?? WALK_RULE_DEFAULTS;
    const cost = p.bat ? batCost : punchCost;
    if (p.stamina < cost) return;
    this.spendStamina(p, cost);
    p.punch = p.bat ? 440 : 200;
    // Only protect the swing through contact. A new click may cancel the recovery.
    p.cooldown = p.bat ? 250 : 100;
    if (!p.bat) p.hand = p.hand === 'left' ? 'right' : 'left';
    let target, range = p.bat ? BAT_RANGE : PUNCH_RANGE;
    for (const q of this.actors.values()) {
      const inFlight = q.airborne && (q.knockX !== 0 || q.knockZ !== 0);
      if (p === q || (!inFlight && Math.abs(p.y - q.y) > 0.8)) continue;
      const d = distance(p, q);
      if (d < range && this.canStrike(p, q, d)) { target = q; range = d; }
    }
    let seatIndex = null;
    if (p.y <= 1.8) {
      for (const i of [-1, ...this.room.players.keys()]) {
        const seat = i === -1 ? DEALER : this.seats[i];
        if (!seat) continue;
        const d = distance(p, seat);
        const furniture = i === -1 ? this.furniture.at(-1) : this.furniture[i];
        if (d < range && this.canStrike(p, { ...seat, y: p.y }, d, furniture)) {
          target = seat;
          seatIndex = i;
          range = d;
        }
      }
    }
    // Capture the equipment now. A second hit can disarm this actor during the same tick.
    const swing = { clientUid: p.clientUid, bat: Boolean(p.bat), hit: Boolean(target) };
    if (!target) return swing;
    const hitYaw = range > 1e-6 ? Math.atan2(target.x - p.x, target.z - p.z) : (p.aimYaw ?? p.yaw);
    if (p.aimYaw === null) p.yaw = hitYaw;
    const hit = p.bat ? 650 : 250;
    if (seatIndex !== null) {
      this.seatHits.set(seatIndex, hit);
      return swing;
    }
    target.hit = target.hitDuration = hit;
    target.hitYaw = hitYaw;
    target.hitId++;
    // Retain the legacy health field for old viewers, without disabling further hits.
    target.hp = Math.max(0, target.hp - (p.bat ? 40 : 20));
    target.airborne = true;
    target.vy = Math.max(target.vy, p.bat ? 0.42 : 0.13);
    const x = Math.sin(hitYaw), z = Math.cos(hitYaw);
    const impulse = p.bat ? 0.57 : 0.17;
    target.knockX = x * impulse;
    target.knockZ = z * impulse;
    const behind = range > 0 && Math.cos(hitYaw - target.yaw) > ATTACK_FACING_DOT;
    if (target.bat && (p.bat || behind)) {
      this.dropBat(target, { x: x * (p.bat ? 0.32 : 0.16), y: p.bat ? 0.4 : 0.24, z: z * (p.bat ? 0.32 : 0.16) });
      if (pickupDelayMs) this.pickupBlockedUntil.set(target.clientUid, now + pickupDelayMs);
    }
    return swing;
  }

  canStrike(start, end, d, targetFurniture) {
    if (start.aimYaw !== null) {
      const dx = end.x - start.x;
      const dz = end.z - start.z;
      const sin = Math.sin(start.aimYaw);
      const cos = Math.cos(start.aimYaw);
      const forward = dx * sin + dz * cos;
      const lateral = Math.abs(dx * cos - dz * sin);
      const sweepWidth = start.bat ? BAT_SWEEP_WIDTH : PUNCH_SWEEP_WIDTH;
      if (forward < d * ATTACK_FACING_DOT || lateral > sweepWidth) return false;
    }
    return this.canReach(start, end, d, targetFurniture);
  }

  spendStamina(p, amount) {
    if (!amount) return;
    p.stamina -= amount;
    p.recoverAfter = STAMINA_RECOVERY_DELAY;
    if (!p.stamina && p.sprint) p.sprintExhausted = true;
  }

  canReach(start, end, distance, targetFurniture) {
    const steps = Math.ceil(distance / SPEED);
    for (let step = 1; step < steps; step++) {
      const progress = step / steps;
      const x = start.x + (end.x - start.x) * progress;
      const z = start.z + (end.z - start.z) * progress;
      const y = start.y + (end.y - start.y) * progress;
      if (this.blocked({ x, z }, y, targetFurniture)) return false;
    }
    return true;
  }

  fall(p) {
    const surface = surfaceHeight(p);
    if (!p.airborne && p.y === surface) return false;
    p.airborne = true;
    let y = Math.min(p.y + p.vy, MAX_FLIGHT_Y);
    if (p.vy < 0) {
      for (const other of this.actors.values()) {
        if (p === other || distance(p, other) >= WALKER_DIAMETER) continue;
        const top = other.y + WALKER_HEIGHT;
        if (p.y >= top && y < top) y = top;
      }
    }
    if (y === MAX_FLIGHT_Y) p.vy = 0;
    p.vy -= GRAVITY;
    if (p.vy <= 0 && y <= surface) {
      p.y = surface;
      p.vy = 0;
      p.airborne = false;
      p.knockX = 0;
      p.knockZ = 0;
    } else {
      p.y = y;
    }
    // Step off the bolster outside the floor-level table collision boundary.
    if (!surface && p.y < TABLE_Y) {
      const edge = tableDistance(p, RADIUS);
      if (edge < 1) {
        p.x /= edge;
        p.z /= edge;
      }
    }
    return true;
  }

  step(now = Date.now()) {
    const { jumpCost } = this.room.walkRules ?? WALK_RULE_DEFAULTS;
    let dirty = this.pickupBlockedUntil.size > 0;
    for (const [uid, until] of this.pickupBlockedUntil) {
      if (until <= now) this.pickupBlockedUntil.delete(uid);
    }
    for (const [seatIndex, hit] of this.seatHits) {
      if (hit <= STEP || (seatIndex !== -1 && !this.room.players.has(seatIndex))) this.seatHits.delete(seatIndex);
      else this.seatHits.set(seatIndex, hit - STEP);
      dirty = true;
    }
    for (const bat of this.bats) {
      if (!bat.flight) continue;
      this.advanceBat(bat);
      dirty = true;
    }
    for (const p of this.actors.values()) {
      const wasRunning = p.running;
      p.running = false;
      p.recoverAfter = Math.max(0, p.recoverAfter - STEP);
      if (!p.sprint && p.sprintExhausted) {
        p.sprintExhausted = false;
        dirty = true;
      }
      for (const field of ['punch', 'hit', 'cooldown']) {
        if (p[field]) {
          p[field] = Math.max(0, p[field] - STEP);
          dirty = true;
        }
      }
      if (p.pickup) {
        if (p.bat) {
          this.dropBat(p, p.airborne ? { x: 0, y: p.vy, z: 0 } : null);
          dirty = true;
        } else {
          const bat = this.availableBat(p, now);
          if (bat) {
            bat.owner = p;
            p.bat = bat;
            dirty = true;
          }
        }
      }
      p.pickup = false;
      if (p.jump && !p.airborne && p.stamina >= jumpCost) {
        this.spendStamina(p, jumpCost);
        p.airborne = true;
        p.vy = JUMP_SPEED;
      }
      p.jump = false;
      if (now < p.expires) {
        if (p.aimYaw !== null && p.yaw !== p.aimYaw) {
          p.yaw = p.aimYaw;
          dirty = true;
        }
        // Movement held before the hit must not reverse the launch. Looking and
        // attacking stay live, and movement resumes on the first grounded step.
        if ((p.dx || p.dz) && !p.knockX && !p.knockZ) {
          const canSprint = p.sprint && !p.sprintExhausted &&
            p.stamina >= (wasRunning ? SPRINT_COST : SPRINT_RESTART_STAMINA);
          const speed = canSprint ? SPRINT_SPEED : SPEED;
          const { x, z } = p;
          this.move(p, p.dx * speed, p.dz * speed);
          p.running = canSprint && Math.hypot(p.x - x, p.z - z) > 1e-6;
          if (p.running) this.spendStamina(p, SPRINT_COST);
          if (p.aimYaw === null) p.yaw = Math.atan2(p.dx, p.dz);
          dirty = true;
        }
      }
      if (p.knockX || p.knockZ) {
        this.move(p, p.knockX, p.knockZ);
        p.knockX *= 0.84;
        p.knockZ *= 0.84;
      }
      if (this.fall(p)) dirty = true;
      if (p.running !== wasRunning) dirty = true;
    }
    const swings = [];
    for (const p of this.actors.values()) {
      if (p.attack) {
        const swing = this.strike(p, now);
        if (swing) {
          swings.push(swing);
          dirty = true;
        }
      }
      p.attack = false;
      if (!p.recoverAfter && p.stamina < MAX_STAMINA) {
        p.stamina = Math.min(MAX_STAMINA, p.stamina + STAMINA_RECOVERY_PER_STEP);
        dirty = true;
      }
    }
    if (dirty) this.send(swings, now);
  }

  send(swings, now = Date.now()) {
    const players = Array.from(this.actors.values(), p => ({
      clientUid: p.clientUid, nickname: p.nickname, avatar: p.avatar,
      x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, punch: p.punch, hit: p.hit, stun: 0,
      hitYaw: p.hitYaw, hitDuration: p.hitDuration, hitId: p.hitId,
      stamina: p.stamina, running: p.running, sprintExhausted: p.sprintExhausted,
      hand: p.bat ? 'right' : p.hand, bat: Boolean(p.bat), airborne: p.airborne
    }));
    const bats = this.bats.filter(bat => !bat.owner).map(({ id, x, y, z, rack }) => ({ id, x, y, z, rack }));
    const seatHits = Array.from(this.seatHits, ([seatIndex, hit]) => ({ seatIndex, hit }));
    const sockets = new Set(this.room.spectators.keys());
    for (const { ws } of this.room.players.values()) if (ws) sockets.add(ws);
    for (const ws of sockets) {
      if (ws.bufferedAmount > 65536) continue;
      const p = this.actors.get(ws);
      let nearSeat = this.near(p);
      let nearPeekSeat = this.nearPeekSeat(ws);
      // E should follow the nearest chair when the two interaction ranges overlap.
      if (this.room.sng && nearSeat !== null && nearPeekSeat !== null) {
        if (distance(p, this.seats[nearSeat]) <= distance(p, this.seats[nearPeekSeat])) nearPeekSeat = null;
        else nearSeat = null;
      }
      this.room._send(ws, {
        type: SERVER_MSG.WALK_STATE, players, bats, seatHits,
        swings: swings?.length ? swings : undefined,
        nearSeat, nearPeekSeat, nearBat: Boolean(p && this.canPickUp(p, now)),
        pickupRemainingMs: p ? this.pickupRemainingMs(p, now) : 0
      });
    }
  }
}

module.exports = { WalkRoom };
