'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WalkRoom } = require('../src/server/walk');
const { WALK_RULE_DEFAULTS } = require('../src/shared/protocol');

function setup(t) {
  const a = {}, b = {};
  const frames = new Map();
  const room = {
    config: { maxSeats: 9 }, players: new Map(),
    spectators: new Map([a, b].map((ws, i) => [ws, {
      walk: true, clientUid: 'guest' + i, nickname: 'player' + i, playerToken: 'secret'
    }])),
    _send(ws, frame) { frames.set(ws, frame); }
  };
  const walk = new WalkRoom(room);
  walk.sync();
  t.after(() => walk.stop());
  return { walk, room, frames, a, b, p: walk.actors.get(a), q: walk.actors.get(b) };
}

test('Walking normalizes speed, blocks chairs, checks distance and occupied seats', t => {
  const { walk, room, a, p, frames } = setup(t);
  assert.equal(walk.canSit(a, 0), false);
  walk.input(a, { dx: 0, dz: -1000, x: 8, z: 3 });
  walk.step();
  assert.ok(Math.abs(p.z - 8.18) < 0.001);
  for (let i = 0; i < 60; i++) walk.step();
  assert.ok(p.z > walk.seats[0].z + 1.5);
  assert.ok(p.z < walk.seats[0].z + 1.8);
  assert.equal(frames.get(a).nearSeat, 0);
  assert.ok(walk.canSit(a, 0));
  room.players.set(0, {});
  assert.equal(walk.canSit(a, 0), false);
  walk.input(a, { dx: 1, dz: 0 });
  p.expires = 0;
  walk.step();
  assert.ok(Math.abs(p.x) < 0.01);
  assert.ok(!JSON.stringify(frames.get(a)).includes('secret'));
});

test('Two walkers can trade hits without knockdown immunity, and seated players leave combat', t => {
  const { walk, room, a, b, p, q, frames } = setup(t);
  const punch = ws => walk.input(ws, { dx: 0, dz: 0, punch: true });
  const tick = n => { for (let i = 0; i < n; i++) walk.step(); };
  punch(a); punch(b); tick(1);
  assert.equal(p.hp, 80);
  assert.equal(q.hp, 80);
  assert.equal(frames.get(b).players[0].hit, 250);
  punch(a); tick(1);
  assert.equal(q.hp, 80);
  q.x = 8;
  tick(11); punch(a); tick(1);
  assert.equal(q.hp, 80);
  assert.equal(p.hand, 'right');
  for (let i = 0; i < 4; i++) {
    tick(11);
    Object.assign(q, { x: p.x + 1, z: p.z });
    punch(a); tick(1);
  }
  assert.equal(q.hp, 0);
  assert.equal(frames.get(a).players[1].stun, 0);
  punch(b); tick(1);
  assert.equal(p.hp, 60);
  tick(1);
  Object.assign(q, { x: p.x + 0.8, z: p.z });
  punch(a); tick(1);
  assert.equal(q.hitId, 6);
  assert.equal(q.hit, 250);
  room.spectators.delete(b);
  walk.sync();
  punch(a); tick(1);
  assert.equal(q.hitId, 6);
  assert.equal(frames.get(a).players.length, 1);
});

test('Sprint drains stamina only while moving, recovers at the wall, and requires releasing Shift after exhaustion', t => {
  const { walk, a, p, q, frames } = setup(t);
  q.x = -11;
  const step = (dx, sprint) => {
    walk.input(a, { dx, dz: 0, sprint, yaw: 0 });
    walk.step();
    return frames.get(a).players[0];
  };
  assert.equal(step(0, true).stamina, 100);
  const first = step(1, true);
  assert.equal(first.stamina, 99);
  assert.equal(first.running, true);
  assert.ok(Math.abs(first.x - 0.36) < 0.001);
  assert.equal(first.hp, 100);
  p.x = 12;
  assert.equal(step(1, true).running, false);
  for (let i = 0; i < 12; i++) assert.equal(step(1, true).stamina, 99);
  assert.equal(step(1, true).stamina, 100);

  p.stamina = 15;
  for (let i = 0; i < 15; i++) step(-1, true);
  assert.equal(p.stamina, 0);
  assert.equal(step(-1, true).sprintExhausted, true);
  for (let i = 0; i < 115; i++) assert.equal(step(-1, true).running, false);
  assert.equal(p.stamina, 100);
  assert.equal(step(0, false).sprintExhausted, false);
  const restarted = step(1, true);
  assert.equal(restarted.running, true);
  assert.equal(restarted.sprintExhausted, false);
});

test('Missed swings still cost stamina and insufficient stamina prevents a swing', t => {
  const { walk, a, p, q, frames } = setup(t);
  q.x = 10;
  const swing = () => {
    walk.input(a, { dx: 0, dz: 0, attack: true, yaw: 0 });
    walk.step();
  };
  swing();
  assert.equal(frames.get(a).players[0].stamina, 92);
  assert.equal(q.hp, 100);
  Object.assign(p, { bat: walk.bats[0], cooldown: 0 });
  swing();
  assert.equal(p.stamina, 76);
  assert.equal(p.punch, 440);
  Object.assign(p, { stamina: 15, punch: 0, cooldown: 0, recoverAfter: 100 });
  swing();
  assert.equal(p.stamina, 15);
  assert.equal(p.punch, 0);
  assert.equal(q.hp, 100);
});

test('Space jumps over the rail and supports movement and repeated jumps on the table', t => {
  const { walk, a, p, q, frames } = setup(t);
  Object.assign(p, { x: 2, z: 4.65 });
  q.x = -11;
  const step = (dx, dz, jump = false) => {
    walk.input(a, { dx, dz, jump });
    walk.step();
  };
  for (let i = 0; i < 5; i++) step(0, -1);
  assert.ok(p.z > 4.5);
  assert.equal(p.y, 0);
  step(0, -1, true);
  assert.equal(frames.get(a).players[0].airborne, true);
  for (let i = 0; i < 21; i++) step(0, -1);
  assert.equal(p.airborne, false);
  assert.equal(p.y, 1.055);
  assert.ok(Math.abs(p.z) < 0.7, 'the board does not block the center');
  assert.equal(walk.near(p), null);
  for (let jump = 0; jump < 2; jump++) {
    step(0, 0, true);
    assert.equal(p.airborne, true);
    for (let i = 0; i < 16; i++) step(0, 0);
    assert.equal(p.airborne, false);
    assert.equal(p.y, 1.055);
  }
  for (let i = 0; i < 55; i++) step(0, 1);
  assert.equal(p.airborne, false);
  assert.equal(p.y, 0);
  assert.equal(p.z, 11);
});

test('The chair beside the rail never traps a walker when stepping off the table', t => {
  const { walk, a, p } = setup(t);
  Object.assign(p, { x: 0, y: 1.055, z: 4.3 });
  for (let i = 0; i < 10; i++) {
    walk.input(a, { dx: 0, dz: 1 });
    walk.step();
  }
  assert.equal(walk.blocked(p, p.y), false);
  for (let i = 0; i < 10; i++) {
    walk.input(a, { dx: 1, dz: 0 });
    walk.step();
  }
  assert.ok(p.x > 1.5);
  assert.equal(walk.blocked(p, p.y), false);
});

test('The rack grants one bat per standing actor and launch remains inside the walls', t => {
  const { walk, room, a, p, q, frames } = setup(t);
  const input = (fields) => {
    walk.input(a, { dx: 0, dz: 0, ...fields });
    walk.step();
  };
  input({ pickup: true });
  assert.equal(p.bat, false);
  Object.assign(p, { x: -9, z: 5 });
  input({});
  input({ pickup: true });
  assert.equal(frames.get(a).players[0].bat, true);
  assert.equal(frames.get(a).players[0].hand, 'right');
  assert.equal(frames.get(a).nearBat, false);
  Object.assign(p, { x: -12, z: -9.4 });
  Object.assign(q, { x: -12, z: -10.95 });
  input({ attack: true });
  assert.equal(q.hp, 60);
  assert.equal(q.airborne, true);
  assert.equal(frames.get(a).players[0].hand, 'right');
  walk.step();
  assert.ok(q.y > 0);
  assert.equal(q.z, -11);
  for (let i = 0; i < 20; i++) walk.step();
  assert.equal(q.y, 0);
  assert.equal(q.z, -11);
  const user = room.spectators.get(a);
  room.spectators.delete(a);
  walk.sync();
  room.spectators.set(a, user);
  walk.sync();
  assert.equal(walk.actors.get(a).bat, false);
});

test('Each table size leaves a route onto the rail', () => {
  for (let maxSeats = 2; maxSeats <= 9; maxSeats++) {
    const walk = new WalkRoom({ config: { maxSeats }, players: new Map() });
    let landed = 0;
    for (let i = 0; i < 360; i += 5) {
      const angle = i * Math.PI / 180;
      const x = Math.cos(angle), z = Math.sin(angle);
      const p = { x: 6.34*x, z: 5.05*z, y: 0, vy: 0.45, airborne: true };
      if (walk.blocked(p, 0)) continue;
      for (let tick=0; tick<26; tick++) {
        walk.move(p, -0.22*x, -0.22*z);
        walk.fall(p);
      }
      if (p.y > 1) {
        assert.equal(walk.blocked(p, p.y), false);
        landed++;
      }
    }
    assert.ok(landed > 0, 'No route onto table for ' + maxSeats + ' seats');
  }
});

test('Rack blocks walking through its base, and two unarmed attacks alternate hands', t => {
  const {walk,a,p} = setup(t);
  Object.assign(p, {x:-9, z:5.2});
  for(let i=0;i<10;i++) walk.move(p, 0, -0.22);
  assert.ok(p.z >= 4.73);
  assert.equal(walk.canPickUp(p), true);
  for(const hand of ['left','right']) {
    walk.input(a, {dx:0,dz:0,attack:true});
    walk.step();
    assert.equal(p.hand,hand);
    for(let i=0;i<6;i++) walk.step();
  }
});

test('Sprint increases normalized speed and expires with the directional input', t => {
  const { walk, a, p, q } = setup(t);
  q.x = -11;
  const { x, z } = p;
  walk.input(a, { dx: 200, dz: 200, sprint: true });
  walk.step();
  assert.ok(Math.abs(Math.hypot(p.x - x, p.z - z) - 0.36) < 0.0001);
  const end = { x: p.x, z: p.z };
  p.expires = 0;
  walk.step();
  assert.deepEqual({ x: p.x, z: p.z }, end);
});

test('Directed attacks strike in front without turning and legacy attacks still turn to the target', t => {
  const { walk, a, p, q, room, frames } = setup(t);
  const attack = fields => {
    walk.input(a, { dx: 0, dz: 0, attack: true, ...fields });
    walk.step();
  };
  const wait = () => { for (let i = 0; i < 6; i++) walk.step(); };
  Object.assign(p, { x: 7, z: 8 });
  Object.assign(q, { x: 7, z: 9 });
  attack({ yaw: Math.PI });
  assert.equal(q.hp, 100);
  assert.equal(p.yaw, Math.PI);

  wait();
  Object.assign(q, { x: 8, z: 8 });
  attack({ yaw: Math.PI });
  assert.equal(q.hp, 100);
  assert.equal(p.yaw, Math.PI);

  wait();
  Object.assign(q, { x: 7.5, z: 7 });
  attack({ yaw: -Math.PI });
  assert.equal(q.hp, 80);
  assert.equal(p.yaw, Math.PI);
  assert.ok(q.knockX > 0 && q.knockZ < 0);

  wait();
  Object.assign(q, { x: 7, z: 9 });
  attack({});
  assert.equal(q.hp, 60);
  assert.equal(p.yaw, 0);

  wait();
  room.players.set(0, {});
  Object.assign(p, { x: 0, z: walk.seats[0].z + 1.7 });
  attack({ yaw: 0 });
  assert.deepEqual(frames.get(a).seatHits, []);
  wait();
  attack({ yaw: Math.PI });
  assert.deepEqual(frames.get(a).seatHits, [{ seatIndex: 0, hit: 250 }]);
  assert.equal(p.yaw, Math.PI);
});

test('Only rear punches disarm, and a bat hit launches both the opponent and their bat', t => {
  const { walk, room, a, b, p, q, frames } = setup(t);
  room.walkRules = { ...WALK_RULE_DEFAULTS, pickupDelayMs: 0 };
  const action = (ws, fields) => {
    walk.input(ws, { dx: 0, dz: 0, ...fields });
    walk.step();
  };
  const tick = n => { for (let i = 0; i < n; i++) walk.step(); };
  Object.assign(q, { x: -9, z: 5 });
  action(b, { pickup: true });
  const batId = q.bat.id;
  Object.assign(p, { x: -8, z: 8 });
  Object.assign(q, { x: -8, z: 9, yaw: Math.PI });
  action(a, { attack: true });
  assert.equal(q.bat.id, batId);
  tick(6);
  Object.assign(q, { x: -8, z: 9, yaw: 0 });
  action(a, { attack: true });
  assert.equal(q.bat, false);
  tick(1);
  assert.ok(frames.get(b).bats.find(bat => bat.id === batId).y > 0);

  tick(15);
  Object.assign(p, { x: -9, z: 5 });
  Object.assign(q, { x: 9, z: 5 });
  action(a, { pickup: true });
  action(b, { pickup: true });
  const rightBatId = q.bat.id;
  Object.assign(p, { x: 7, z: 8 });
  Object.assign(q, { x: 7, z: 10, yaw: Math.PI });
  action(a, { attack: true });
  assert.equal(q.bat, false);
  assert.equal(q.airborne, true);
  tick(1);
  const loose = frames.get(a).bats.find(bat => bat.id === rightBatId);
  assert.ok(q.y > 0 && loose.y > 0 && loose.z > 10);
  tick(20);
  assert.equal(frames.get(a).bats.find(bat => bat.id === rightBatId).y, 0);
});

test('Room action costs apply to each walker and free actions preserve stamina recovery', t => {
  const { walk, room, a, b, p, q } = setup(t);
  room.walkRules = { ...WALK_RULE_DEFAULTS, punchCost: 12, jumpCost: 30, batCost: 34 };
  Object.assign(p, { x: -7, z: 8 });
  Object.assign(q, { x: 7, z: 8 });
  const action = (ws, fields) => {
    walk.input(ws, { dx: 0, dz: 0, ...fields });
    walk.step();
  };
  action(a, { attack: true });
  assert.equal(p.stamina, 88);
  action(b, { attack: true });
  assert.equal(q.stamina, 88);

  action(a, { jump: true });
  assert.equal(p.stamina, 58);
  assert.equal(p.airborne, true);
  action(a, { jump: true });
  assert.equal(p.stamina, 58);
  Object.assign(q, { stamina: 29, recoverAfter: 200 });
  action(b, { jump: true });
  assert.equal(q.stamina, 29);
  assert.equal(q.airborne, false);

  Object.assign(q, { x: 9, z: 5, cooldown: 0, stamina: 50 });
  action(b, { pickup: true, attack: true });
  assert.ok(q.bat);
  assert.equal(q.stamina, 16);
  room.walkRules = { ...room.walkRules, batCost: 0, jumpCost: 0 };
  Object.assign(q, { cooldown: 0, recoverAfter: 50 });
  action(b, { jump: true, attack: true });
  assert.equal(q.airborne, true);
  assert.equal(q.stamina, 17);
});

test('Disarmed walkers cannot pick up any bat until their own cooldown expires', t => {
  const { walk, room, a, b, p, q, frames } = setup(t);
  room.walkRules = { ...WALK_RULE_DEFAULTS, pickupDelayMs: 2000 };
  const now = Date.now();
  const action = (ws, fields, at = now) => {
    walk.input(ws, { dx: 0, dz: 0, ...fields });
    walk.step(at);
  };
  Object.assign(q, { x: -9, z: 5 });
  action(b, { pickup: true });
  assert.ok(q.bat);
  Object.assign(p, { x: -8, z: 8 });
  Object.assign(q, { x: -8, z: 9, yaw: 0 });
  action(a, { attack: true });
  assert.equal(q.bat, false);
  assert.equal(frames.get(b).pickupRemainingMs, 2000);
  assert.equal(frames.get(a).pickupRemainingMs, 0);

  const spectators = [...room.spectators];
  room.spectators.clear();
  walk.sync();
  for (const [ws, user] of spectators) room.spectators.set(ws, user);
  walk.sync();
  const newActor = walk.actors.get(b);
  Object.assign(walk.actors.get(a), { x: -9, z: 5 });
  Object.assign(newActor, { x: 9, z: 5 });
  action(b, { pickup: true }, now + 1950);
  assert.equal(newActor.bat, false);
  assert.equal(frames.get(b).nearBat, false);
  assert.equal(frames.get(b).pickupRemainingMs, 50);

  action(a, { pickup: true }, now + 1950);
  assert.ok(walk.actors.get(a).bat);
  action(b, { pickup: true }, now + 2000);
  const bat = newActor.bat;
  assert.ok(bat);
  assert.equal(frames.get(b).pickupRemainingMs, 0);
  assert.equal(walk.pickupBlockedUntil.size, 0);
  action(b, { pickup: true }, now + 2050);
  assert.equal(newActor.bat, false);
  action(b, { pickup: true }, now + 2100);
  assert.equal(newActor.bat, bat);
});

test('AI, seated human, and dealer hits publish visual timers without affecting seats', t => {
  const { walk, room, a, b, p, q, frames } = setup(t);
  Object.assign(q, { x: -10, z: -10 });
  const seated = {};
  const human = { ws: seated, stack: 150, holeCards: 'private-card' };
  const ai = { isAI: true, stack: 250 };
  room.players.set(0, human);
  room.players.set(1, ai);
  for (const seatIndex of [0, 1, -1]) {
    const seat = seatIndex === -1 ? { x: 0, z: -5.4 } : walk.seats[seatIndex];
    const scale = 1 + 1.7 / Math.hypot(seat.x, seat.z);
    Object.assign(p, { x: seat.x * scale, z: seat.z * scale });
    walk.input(a, { dx: 0, dz: 0, attack: true });
    walk.step();
    const hit = [{ seatIndex, hit: 250 }];
    for (const ws of [a, b, seated]) {
      assert.deepEqual(frames.get(ws).seatHits, hit);
      assert.deepEqual(frames.get(ws).swings, [{ clientUid: p.clientUid, bat: false, hit: true }]);
      assert.ok(!JSON.stringify(frames.get(ws)).includes('private-card'));
    }
    for (let i = 0; i < 6; i++) walk.step();
    assert.deepEqual(frames.get(seated).seatHits, []);
  }
  assert.equal(human.stack, 150);
  assert.equal(ai.stack, 250);
});

test('Switching to walking at the chair keeps the seat reachable and wall drift costs no stamina', t => {
  const { walk, a, p } = setup(t);
  const forward = { dx: Math.sin(Math.PI), dz: -1, yaw: Math.PI };
  walk.input(a, { ...forward, sprint: true });
  walk.step();
  walk.step();
  walk.input(a, forward);
  walk.step();
  walk.step();
  assert.equal(walk.canSit(a, 0), true);
  const before = p.stamina;
  walk.input(a, { ...forward, sprint: true });
  walk.step();
  assert.equal(p.running, false);
  assert.equal(p.stamina, before);
  Object.assign(p, { x: 0, z: -11 });
  walk.step();
  assert.equal(p.running, false);
  assert.equal(p.stamina, before);
});

test('Swing sounds are emitted once per accepted action, including misses, never in snapshots', t => {
  const { walk, a, p, frames } = setup(t);
  const swing = () => {
    walk.input(a, { dx: 0, dz: 0, yaw: Math.PI, attack: true });
    walk.step();
    return frames.get(a).swings;
  };
  assert.deepEqual(swing(), [{ clientUid: p.clientUid, bat: false, hit: false }]);
  walk.send();
  assert.equal(frames.get(a).swings, undefined);
  assert.equal(swing(), undefined);
  p.cooldown = 0;
  p.stamina = 0;
  assert.equal(swing(), undefined);
  Object.assign(p, { stamina: 100, x: -9, z: 5 });
  walk.input(a, { dx: 0, dz: 0, pickup: true });
  walk.step();
  assert.deepEqual(swing(), [{ clientUid: p.clientUid, bat: true, hit: false }]);
});

test('Swing audio is local-first, attenuated by distance and schedules contact only on hits', () => {
  const { playSwings } = require('../src/games/poker/client/logic');
  const calls = [];
  const audio = Object.fromEntries(['playPunch', 'playBatSwing', 'playImpact'].map(name =>
    [name, (...args) => calls.push([name, ...args])]));
  const players = [{ clientUid: 'A', x: 0, z: 0 }, { clientUid: 'B', x: 8, z: 0 }];
  const frame = { players, swings: [
    { clientUid: 'B', bat: false, hit: false }, { clientUid: 'A', bat: true, hit: true },
  ] };
  playSwings(frame, players[0], audio);
  assert.deepEqual(calls, [['playBatSwing', 1], ['playImpact', true, 1, 0.242], ['playPunch', 0.5]]);
  calls.length = 0;
  playSwings({ players }, null, audio);
  playSwings({ players, swings: [{ clientUid: 'A', bat: false, hit: true }] }, null, audio);
  assert.deepEqual(calls, [['playPunch', 1], ['playImpact', false, 1, 0.072]]);
});

test('Knockback follows the line between players even against held sprint, without rotating the victim', t => {
  const { walk, a, b, p, q, frames } = setup(t);
  for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2, Math.PI / 4]) {
    const x = Math.sin(angle), z = Math.cos(angle);
    Object.assign(p, { x: 7, z: 8, cooldown: 0 });
    Object.assign(q, { x: 7 + x, z: 8 + z, y: 0, airborne: false, vy: 0,
      knockX: 0, knockZ: 0, dx: 0, dz: 0, yaw: 0, aimYaw: null });
    walk.input(a, { dx: 0, dz: 0, attack: true, yaw: angle + 0.2 });
    walk.step();
    const event = frames.get(b).players[1];
    assert.ok(Math.cos(event.hitYaw - angle) > 0.99999);
    assert.equal(event.hitDuration, 250);
    assert.equal(event.hitId, q.hitId);
    const start = { x: q.x, z: q.z };
    walk.input(b, { dx: -x, dz: -z, yaw: 0, sprint: true });
    walk.step();
    assert.ok(Math.abs(q.x - start.x - x * 0.17) < 1e-6);
    assert.ok(Math.abs(q.z - start.z - z * 0.17) < 1e-6);
    assert.equal(q.yaw, 0);
    assert.equal(q.running, false);
  }
});

test('An airborne hit immediately redirects flight. Chained hits respect the ceiling and stamina', t => {
  const { walk, a, p, q, frames } = setup(t);
  Object.assign(p, { x: 10, z: 8, bat: walk.bats[0] });
  Object.assign(q, { x: 11, z: 8 });
  const strike = yaw => {
    walk.input(a, { dx: 0, dz: 0, yaw, attack: true });
    walk.step();
  };
  const advance = () => {
    for (let n = 0; n < 4; n++) {
      walk.step();
      assert.ok(q.y <= 3.1);
    }
  };
  strike(Math.PI / 2);
  assert.ok(q.knockX > 0);
  advance();
  assert.ok(q.y > 0.8 && q.airborne);
  Object.assign(p, { x: q.x, z: 7 });
  strike(0);
  assert.equal(q.hitId, 2);
  assert.equal(q.knockX, 0);
  assert.ok(q.knockZ > 0);
  assert.equal(frames.get(a).players[1].hitDuration, 650);
  for (let n = 3; n <= 6; n++) {
    advance();
    p.z = q.z - 1;
    strike(0);
    assert.equal(q.hitId, n);
    assert.ok(q.y <= 3.1);
  }
  advance();
  strike(0);
  assert.equal(q.hitId, 6);
  assert.equal(p.stamina, 4);
  for (let i = 0; i < 25; i++) walk.step();
  assert.equal(q.airborne, false);
  assert.equal(q.y, 0);
});

test('A new punch cancels recovery as soon as contact has passed', t => {
  const { walk, a, p, q } = setup(t);
  Object.assign(p, { x: 10.9, z: 8 });
  Object.assign(q, { x: 12, z: 8 });
  for (let n = 1; n <= 8; n++) {
    walk.input(a, { dx: 0, dz: 0, attack: true, yaw: Math.PI / 2 });
    walk.step();
    assert.equal(q.hitId, n);
    walk.step();
  }
  assert.equal(p.stamina, 36);
});

test('Walkers cannot pass through each other by sprinting or knockback', t => {
  const { walk, p, q, a } = setup(t);
  Object.assign(p, { x: 7, z: 8 });
  Object.assign(q, { x: 8.03, z: 8 });
  walk.input(a, { dx: 1, dz: 0, sprint: true, yaw: Math.PI / 2 });
  walk.step();
  assert.equal(p.x, 7);
  assert.equal(p.running, false);
  Object.assign(p, { knockX: 0.57, airborne: true, vy: 0.42 });
  walk.step();
  assert.equal(p.x, 7);
  assert.ok(p.y > 0);
  walk.move(q, 0.22, 0);
  assert.equal(q.x, 8.25);
});

test('Peek eligibility stays private, requires two dealt cards and stops at furniture and the table', t => {
  const { walk, room, frames, a, b, p } = setup(t);
  const seat = walk.seats[0];
  const deal = { inHand: true, holeCards: ['AS', 'AD'] };
  room.players.set(0, {});
  room.engine = { seats: [deal] };
  Object.assign(p, { x: seat.x, z: seat.z + 1.75 });
  walk.send();
  assert.equal(frames.get(a).nearPeekSeat, 0);
  assert.equal(frames.get(b).nearPeekSeat, null);
  assert.equal(frames.get(a).nearSeat, null);
  assert.ok(!JSON.stringify(frames.get(a)).includes('"AS"'));
  deal.folded = true;
  assert.equal(walk.nearPeekSeat(a), 0);
  deal.holeCards = null;
  assert.equal(walk.nearPeekSeat(a), null);
  deal.holeCards = ['AS', 'AD'];
  deal.folded = false;
  p.z = seat.z - 1.8;
  assert.equal(walk.nearPeekSeat(a), null);
  p.z = seat.z + 1.75;
  p.airborne = true;
  assert.equal(walk.nearPeekSeat(a), null);
  p.airborne = false;
  deal.leftTable = true;
  assert.equal(walk.nearPeekSeat(a), null);
});

test('A punch aimed beside the target misses while a bat can sweep that lane', t => {
  const { walk, frames, a, p, q } = setup(t);
  Object.assign(p, { x: 7, z: 8 });
  Object.assign(q, { x: 7.85, z: 9.2 });
  walk.input(a, { dx: 0, dz: 0, attack: true, yaw: 0 });
  walk.step();
  assert.equal(frames.get(a).swings[0].hit, false);
  p.cooldown = 0;
  p.bat = walk.bats[0];
  walk.input(a, { dx: 0, dz: 0, attack: true, yaw: 0 });
  walk.step();
  assert.equal(frames.get(a).swings[0].hit, true);
});


test('stamina capacity and fractional sprint rates apply per simulation step, including a free sprint', t => {
  const { walk, room, a, p, q, frames } = setup(t);
  q.x=-8;
  room.walkRules={...WALK_RULE_DEFAULTS,maxStamina:50,sprintCostPerSec:33};
  walk.send();
  assert.equal(p.stamina,50);assert.equal(frames.get(a).maxStamina,50);
  walk.input(a,{dx:1,dz:0,sprint:true});
  for(let i=0;i<4;i++)walk.step();
  assert.ok(Math.abs(p.stamina-(50-4*1.65))<1e-10);
  Object.assign(p,{x:12,z:8.4});
  walk.step();assert.ok(Math.abs(p.stamina-43.4)<1e-10);assert.equal(p.running,false);
  room.walkRules={...room.walkRules,sprintCostPerSec:0};
  Object.assign(p,{x:0,stamina:0,sprintExhausted:true});
  walk.input(a,{dx:1,dz:0,sprint:true});walk.step();
  assert.equal(p.running,true);assert.equal(p.stamina,0);
  room.walkRules={...room.walkRules,maxStamina:160};
  const fresh={};room.spectators.set(fresh,{walk:true,clientUid:'fresh'});walk.sync();
  assert.equal(frames.get(fresh).maxStamina,160);assert.equal(walk.actors.get(fresh).stamina,160);
});


test('a carried cue uses the room bat cost without requiring a bat rack', t => {
  const { walk, room, frames, a, q, p }=setup(t);
  room.hasPoolCue=uid=>uid===p.clientUid;
  room.walkRules={...WALK_RULE_DEFAULTS,maxStamina:135,batCost:37,punchCost:9};
  walk.reconfigureSeats(2,false,true);
  Object.assign(p,{x:0,z:8.4,stamina:135});Object.assign(q,{x:2,z:8.4});
  walk.input(a,{dx:0,dz:0,yaw:Math.PI/2,attack:true});walk.step();
  assert.equal(p.stamina,98);assert.equal(p.bat,false);
  assert.deepEqual(frames.get(a).swings,[{clientUid:p.clientUid,bat:true,cue:true,hit:true}]);
});
