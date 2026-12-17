'use strict';

const { SEAT_ANGLE_TEMPLATES, SERVER_MSG, AVATARS, WALK_RULE_DEFAULTS, CLUB_LAYOUT } = require('../shared/protocol');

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
const POOL_TABLE = CLUB_LAYOUT.poolTable ?? { halfWidth: 3.75, halfDepth: 2.01, railHeight: 1.14 };
const POOL_CUE_RACK = CLUB_LAYOUT.poolCueRack;
const POOL_CUE_SLOTS = [0, 1].map(slot => ({ x: POOL_CUE_RACK.x + (slot * 2 - 1) * POOL_CUE_RACK.spacing, z: POOL_CUE_RACK.z }));
const CHAIR_CLEARANCE = 1.24;
const SPEED = 0.22;
const SPRINT_SPEED = 0.36;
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
  constructor(room, { square = false, floor = 1 } = {}) {
    this.room = room;
    this.floor = floor; this.square = square;
    this.actors = new Map();
    this.pickupBlockedUntil = new Map();
    this.reconfigureSeats(room.config.maxSeats,square);
    this.bats = BAT_RACKS.flatMap(({ x, z }) => [-0.25, 0.25].map(offset => ({ x: x + offset, z })))
      .map((home, id) => ({ id: (floor - 1) * 4 + id, home, homeWorld: this, world: this,
        ...home, y: 0, rack: true, owner: null, flight: null }));
    this.homeBats = [...this.bats];
    this.seatHits = new Map();
  }

  reconfigureSeats(maxSeats,square=false,pool=false) {
    const installPool = pool && !this.pool;
    this.pool=pool;
    if (installPool) for (const bat of this.homeBats ?? []) this.returnBat(bat);
    this.square=square;this.empty=maxSeats===0;
    const angles = SEAT_ANGLE_TEMPLATES[maxSeats] ?? [];
    this.seats = angles.map(a => ({
      x: (TABLE_RX + CHAIR_CLEARANCE) * Math.cos(a),
      z: (TABLE_RZ + CHAIR_CLEARANCE) * Math.sin(a)
    }));
    if (pool) this.seats = [];
    else if (square) this.seats = [[0,1],[1,0],[0,-1],[-1,0]].map(([x,z]) => ({x:x * CLUB_LAYOUT.chair,z:z * CLUB_LAYOUT.chair}));
    this.furniture = this.seats.map(({ x, z }) => {
      const shift = 1 + 0.30 / Math.hypot(x, z);
      return { x: x * shift, z: z * shift, radius: 0.88 };
    });
    this.dealerFurniture = square || pool || !maxSeats ? null : { ...DEALER, radius: 1.12 };
    if (this.dealerFurniture) this.furniture.push(this.dealerFurniture);
    this.furniture.push({ ...(square||pool ? CLUB_LAYOUT.terminalMahjong : CLUB_LAYOUT.terminalPoker), radius: .42 });
  }

  tableDistance(point, padding = 0) {
    if(this.empty)return Infinity;
    if (this.pool) return Math.max(Math.abs(point.x) / (POOL_TABLE.halfWidth + padding), Math.abs(point.z) / (POOL_TABLE.halfDepth + padding));
    return this.square ? Math.max(Math.abs(point.x), Math.abs(point.z)) / (2.55 + padding) : tableDistance(point, padding);
  }
  tableHeight() { return this.pool ? POOL_TABLE.railHeight : TABLE_Y; }
  surfaceHeight(point) { return this.tableDistance(point, this.pool ? 0 : .09) <= 1 ? this.tableHeight() : 0; }

  blocked(point, y, targetFurniture) {
    if (this.room.social?.blocks?.(this.floor, point, RADIUS)) return true;
    if (!this.pool && BAT_RACKS.some(rack => Math.abs(point.x - rack.x) < 0.625 + RADIUS &&
        Math.abs(point.z - rack.z) < 0.28 + RADIUS)) return true;
    if (this.pool && targetFurniture !== POOL_CUE_RACK &&
        Math.abs(point.x - POOL_CUE_RACK.x) < POOL_CUE_RACK.halfWidth + RADIUS &&
        Math.abs(point.z - POOL_CUE_RACK.z) < POOL_CUE_RACK.halfDepth + RADIUS) return true;
    const edge = this.tableDistance(point, RADIUS);
    if (y < this.tableHeight() && edge < 1) return true;
    // When stepping off the rail, leave enough floor space for the landing.
    const landing = edge < 1 && !this.surfaceHeight(point) ? { x: point.x / edge, z: point.z / edge } : point;
    return this.furniture.some(obstacle => obstacle !== targetFurniture && (
      distance(point, obstacle) < obstacle.radius + RADIUS ||
      distance(landing, obstacle) < obstacle.radius + RADIUS
    ));
  }

  get maxStamina() { return this.room.walkRules?.maxStamina ?? WALK_RULE_DEFAULTS.maxStamina; }

  seatTargets() {
    return this.room.occupiedWalkSeats?.() ?? [...this.room.players].flatMap(([index, p]) => p?.leftTable ? [] : [index]);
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
    const x = clamp(p.x + dx, 13 - WALL_INSET);
    const back = this.room.social?.blocks ? CLUB_LAYOUT.cabinBack - RADIUS : 12 - WALL_INSET;
    const z = Math.min(back, Math.max(-12 + WALL_INSET, p.z + dz));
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
      if (this.room.spectators.get(ws)?.walk && !this.room.social?.isUpstairs?.(ws)) continue;
      if (actor.bat) this.returnBat(actor.bat);
      this.actors.delete(ws);
    }
    for (const [ws, user] of this.room.spectators) {
      if (!user.walk || this.room.social?.isUpstairs?.(ws)) continue;
      const actor = this.actors.get(ws);
      if (actor) {
        actor.nickname = user.nickname;
        actor.avatar = AVATARS.find(a => a.id === user.avatar)?.id || AVATARS[0].id;
        continue;
      }
      const last = this.seats[user.lastSeatIndex];
      const seat = last || this.seats[0] || { x: 0, z: 8.4 };
      const p = {
        clientUid: user.clientUid, nickname: user.nickname,
        avatar: AVATARS.find(a => a.id === user.avatar)?.id || AVATARS[0].id,
        x: seat.x, y: 0, z: seat.z, yaw: Math.PI, aimYaw: null,
        hp: 100, punch: 0, hit: 0, hitDuration: 0, hitYaw: 0, hitId: 0, cooldown: 0,
        stamina: this.maxStamina, recoverAfter: 0, sprintExhausted: false, running: false,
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
    for (const bat of [...this.bats]) this.returnBat(bat);
    this.seatHits.clear();
    this.actors.clear();
    if (!keepPickupCooldowns) this.pickupBlockedUntil.clear();
  }

  poolCueSlots() {
    return this.pool ? (this.room.poolCueSlots?.() ?? [0, 1]).filter(slot => POOL_CUE_SLOTS[slot]) : [];
  }

  nearCueSlot(p) {
    if (!this.pool || !p || p.bat || this.room.hasPoolCue?.(p.clientUid)) return null;
    let nearest = null, range = POOL_CUE_RACK.reach;
    for (const i of this.poolCueSlots()) {
      if (this.room.canJoinSngSeat?.(p.clientUid, i) === false) continue;
      const d = this.cueReach(p, i);
      if (d > range || (d === range && nearest !== null)) continue;
      nearest = i;
      range = d;
    }
    return nearest;
  }

  cueReach(p, slot) {
    const cue = POOL_CUE_SLOTS[slot];
    if (!p || !cue || p.airborne || p.y > 0) return Infinity;
    const d = distance(cue, p);
    return d <= POOL_CUE_RACK.reach && this.canReach(p, { ...cue, y: 0 }, d, POOL_CUE_RACK) ? d : Infinity;
  }

  nearPoolCue(ws) { return this.nearCueSlot(this.actors.get(ws)); }

  nearPoolReturn(ws) {
    // Returns are checked against the player's actual occupied slot, not the
    // display stock of available cues (which is empty during a two-person game).
    return this.pool && Number.isFinite(this.cueReach(this.actors.get(ws), this.room.poolCueSlot?.(ws)));
  }

  near(p) {
    if (this.pool) return this.nearCueSlot(p);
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
    if (this.pool || !viewer || viewer.airborne || viewer.y > 0) return null;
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
    if (p.bat || p.airborne || this.room.hasPoolCue?.(p.clientUid) || this.pickupRemainingMs(p, now)) return null;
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

  moveProp(prop, destination) {
    const at = this.bats.indexOf(prop);
    if (at < 0 || this === destination) return;
    this.bats.splice(at, 1); destination.bats.push(prop); prop.world = destination;
  }

  transferWalker(ws, destination) {
    const actor = this.actors.get(ws);
    if (!actor) return null;
    this.actors.delete(ws);
    const cooldown = this.pickupBlockedUntil.get(actor.clientUid);
    this.pickupBlockedUntil.delete(actor.clientUid);
    if (cooldown) destination.pickupBlockedUntil.set(actor.clientUid, cooldown);
    if (actor.bat) this.moveProp(actor.bat, destination);
    Object.assign(actor, { y: 0, airborne: false, vy: 0, knockX: 0, knockZ: 0, dx: 0, dz: 0,
      expires: 0, sprint: false, running: false, attack: false, jump: false, pickup: false });
    destination.actors.set(ws, actor);
    return actor;
  }

  returnBat(bat) {
    if (bat.owner) bat.owner.bat = false;
    if (bat.homeWorld.pool) {
      const i = bat.world.bats.indexOf(bat);
      if (i >= 0) bat.world.bats.splice(i,1);
      bat.owner = bat.flight = null;
      return;
    }
    if (bat.world !== bat.homeWorld) bat.world.moveProp(bat, bat.homeWorld);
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
    const nextZ = Math.min(CLUB_LAYOUT.cabinBack - .12, Math.max(-12 + WALL_INSET, bat.z + flight.z));
    if (!this.room.social?.blocks?.(this.floor, { x: bat.x, z: nextZ }, .12)) bat.z = nextZ;
    bat.y += flight.y;
    flight.y -= GRAVITY;
    const surface = this.surfaceHeight(bat);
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
    const poolCue = this.room.hasPoolCue?.(p.clientUid);
    p.sprint = sprint === true;
    p.aimYaw = Number.isFinite(yaw) ? (yaw % FULL_TURN + FULL_TURN) % FULL_TURN : null;
    p.expires = Date.now() + 350;
    if ((attack === true || punch === true) && p.cooldown <= STEP) p.attack = true;
    if (jump === true && !p.airborne) p.jump = true;
    if (!poolCue && pickup === true) p.pickup = true;
  }

  strike(p, now) {
    const { batCost, punchCost, pickupDelayMs } = this.room.walkRules ?? WALK_RULE_DEFAULTS;
    const cue = this.room.hasPoolCue?.(p.clientUid) === true, prop = Boolean(p.bat) || cue;
    const cost = prop ? batCost : punchCost;
    if (p.stamina < cost) return;
    this.spendStamina(p, cost);
    p.punch = prop ? 440 : 200;
    // Only protect the swing through contact. A new click may cancel the recovery.
    p.cooldown = prop ? 250 : 100;
    if (!prop) p.hand = p.hand === 'left' ? 'right' : 'left';
    let target, range = prop ? BAT_RANGE : PUNCH_RANGE;
    for (const q of this.actors.values()) {
      const inFlight = q.airborne && (q.knockX !== 0 || q.knockZ !== 0);
      if (p === q || (!inFlight && Math.abs(p.y - q.y) > 0.8)) continue;
      const d = distance(p, q);
      if (d < range && this.canStrike(p, q, d)) { target = q; range = d; }
    }
    let seatIndex = null;
    if (p.y <= 1.8) {
      for (const i of [-1, ...this.seatTargets()]) {
        const seat = i === -1 ? this.dealerFurniture : this.seats[i];
        if (!seat) continue;
        const d = distance(p, seat);
        const furniture = i === -1 ? this.dealerFurniture : this.furniture[i];
        if (d < range && this.canStrike(p, { ...seat, y: p.y }, d, furniture)) {
          target = seat;
          seatIndex = i;
          range = d;
        }
      }
    }
    // Capture the equipment now. A second hit can disarm this actor during the same tick.
    const swing = { clientUid: p.clientUid, bat: prop, hit: Boolean(target), ...(cue ? {cue:true} : {}) };
    if (!target) return swing;
    const hitYaw = range > 1e-6 ? Math.atan2(target.x - p.x, target.z - p.z) : (p.aimYaw ?? p.yaw);
    if (p.aimYaw === null) p.yaw = hitYaw;
    const hit = prop ? 650 : 250;
    if (seatIndex !== null) {
      this.seatHits.set(seatIndex, hit);
      return swing;
    }
    target.hit = target.hitDuration = hit;
    target.hitYaw = hitYaw;
    target.hitId++;
    // Retain the legacy health field for old viewers, without disabling further hits.
    target.hp = Math.max(0, target.hp - (prop ? 40 : 20));
    target.airborne = true;
    target.vy = Math.max(target.vy, prop ? 0.42 : 0.13);
    const x = Math.sin(hitYaw), z = Math.cos(hitYaw);
    const impulse = prop ? 0.57 : 0.17;
    target.knockX = x * impulse;
    target.knockZ = z * impulse;
    const behind = range > 0 && Math.cos(hitYaw - target.yaw) > ATTACK_FACING_DOT;
    if (target.bat && (prop || behind)) {
      this.dropBat(target, { x: x * (prop ? 0.32 : 0.16), y: prop ? 0.4 : 0.24, z: z * (prop ? 0.32 : 0.16) });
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
      const sweepWidth = start.bat || this.room.hasPoolCue?.(start.clientUid) ? BAT_SWEEP_WIDTH : PUNCH_SWEEP_WIDTH;
      if (forward < d * ATTACK_FACING_DOT || lateral > sweepWidth) return false;
    }
    return this.canReach(start, end, d, targetFurniture);
  }

  spendStamina(p, amount) {
    if (!amount) return;
    p.stamina = Math.max(0, p.stamina - amount);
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
    const surface = this.surfaceHeight(p);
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
    if (!surface && p.y < this.tableHeight()) {
      const edge = this.tableDistance(p, RADIUS);
      if (edge < 1) {
        p.x /= edge;
        p.z /= edge;
      }
    }
    return true;
  }

  step(now = Date.now()) {
    const { jumpCost, sprintCostPerSec = WALK_RULE_DEFAULTS.sprintCostPerSec } = this.room.walkRules ?? WALK_RULE_DEFAULTS;
    const maxStamina = this.maxStamina, sprintCost = sprintCostPerSec * STEP / 1000;
    let dirty = this.pickupBlockedUntil.size > 0;
    for (const [uid, until] of this.pickupBlockedUntil) {
      if (until <= now) this.pickupBlockedUntil.delete(uid);
    }
    const occupiedSeats = this.seatHits.size ? new Set(this.seatTargets()) : null;
    for (const [seatIndex, hit] of this.seatHits) {
      if (hit <= STEP || (seatIndex !== -1 && !occupiedSeats.has(seatIndex))) this.seatHits.delete(seatIndex);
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
      if (p.stamina > maxStamina) { p.stamina = maxStamina; dirty = true; }
      p.running = false;
      p.recoverAfter = Math.max(0, p.recoverAfter - STEP);
      if ((!p.sprint || sprintCost === 0) && p.sprintExhausted) {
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
          const canSprint = p.sprint && (sprintCost === 0 || !p.sprintExhausted &&
            (wasRunning ? p.stamina > 0 : p.stamina >= SPRINT_RESTART_STAMINA));
          const speed = canSprint ? SPRINT_SPEED : SPEED;
          const { x, z } = p;
          this.move(p, p.dx * speed, p.dz * speed);
          p.running = canSprint && Math.hypot(p.x - x, p.z - z) > 1e-6;
          if (p.running) this.spendStamina(p, sprintCost);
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
      if (!p.recoverAfter && p.stamina < maxStamina) {
        p.stamina = Math.min(maxStamina, p.stamina + STAMINA_RECOVERY_PER_STEP);
        dirty = true;
      }
    }
    if (dirty) this.send(swings, now);
  }

  send(swings, now = Date.now()) {
    const maxStamina = this.maxStamina;
    for (const p of this.actors.values()) p.stamina = Math.min(maxStamina, p.stamina);
    const players = Array.from(this.actors.values(), p => ({
      clientUid: p.clientUid, nickname: p.nickname, avatar: p.avatar,
      x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, punch: p.punch, hit: p.hit, stun: 0,
      hitYaw: p.hitYaw, hitDuration: p.hitDuration, hitId: p.hitId,
      stamina: p.stamina, running: p.running, sprintExhausted: p.sprintExhausted,
      hand: p.bat || this.room.hasPoolCue?.(p.clientUid) ? 'right' : p.hand, bat: Boolean(p.bat), airborne: p.airborne,
      poolCue: Boolean(this.room.hasPoolCue?.(p.clientUid))
    }));
    const poolCues = this.pool ? this.poolCueSlots() : undefined;
    const bats = this.bats.filter(bat => !bat.owner).map(({ id, x, y, z, rack }) => ({ id, x, y, z, rack }));
    const seatHits = Array.from(this.seatHits, ([seatIndex, hit]) => ({ seatIndex, hit }));
    const sockets = new Set(this.room.spectators.keys());
    for (const { ws } of this.room.players.values()) if (ws) sockets.add(ws);
    // A seated scene can observe this floor without acquiring a walker or its
    // private per-connection proximity hints. Do not include seat/game state.
    for (const ws of this.room.walkObservers?.() ?? []) {
      if (ws.bufferedAmount > 65536 || this.room.social?.isUpstairs?.(ws) || this.actors.has(ws)) continue;
      sockets.delete(ws);
      const { lifts } = this.room.social?.projection?.(this.floor, ws, null) ?? {};
      this.room._send(ws, { type: SERVER_MSG.WALK_STATE, floor: this.floor, players, lifts, seatHits, maxStamina });
    }
    for (const ws of sockets) {
      if (ws.bufferedAmount > 65536 || this.room.social?.isUpstairs?.(ws)) continue;
      const p = this.actors.get(ws);
      let nearSeat = this.pool ? null : this.near(p);
      let nearPeekSeat = this.nearPeekSeat(ws);
      // E should follow the nearest chair when the two interaction ranges overlap.
      if (this.room.sng && nearSeat !== null && nearPeekSeat !== null) {
        if (distance(p, this.seats[nearSeat]) <= distance(p, this.seats[nearPeekSeat])) nearPeekSeat = null;
        else nearSeat = null;
      }
      this.room._send(ws, {
        type: SERVER_MSG.WALK_STATE, floor: this.floor, players, bats, seatHits, maxStamina,
        swings: swings?.length ? swings : undefined,
        ...this.room.social?.projection?.(this.floor, ws, p),
        nearSeat, nearPeekSeat, nearBat: Boolean(p && this.canPickUp(p, now)),
        poolCues, nearPoolCue: this.pool ? this.nearCueSlot(p) !== null : undefined,
        nearPoolReturn: this.pool ? this.nearPoolReturn(ws) : undefined,
        pickupRemainingMs: p ? this.pickupRemainingMs(p, now) : 0
      });
    }
  }
}

module.exports = { WalkRoom };
