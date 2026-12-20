'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { step } = require('../src/games/pool/table');

function audioHarness() {
  const sourceNodes = [];
  const gains = [];
  const listeners = new Map();
  const prefs = new Map();
  const parameter = () => ({
    setValueAtTime(value) { this.startValue = value; },
    linearRampToValueAtTime(value) { this.peak = Math.max(this.peak ?? 0, value); },
    exponentialRampToValueAtTime(value) { this.endValue = value; },
  });
  const connectable = () => ({ connect(next) { this.output = next; } });
  const source = () => ({
    ...connectable(), frequency: parameter(),
    start(time) { this.startTime = time; sourceNodes.push(this); },
    stop(time) { this.endTime = time; },
  });
  const window = {
    AudioContext: class {
      state = 'running';
      destination = {};
      currentTime = 2;
      sampleRate = 20000;
      createGain() { const node = { ...connectable(), gain: parameter() }; gains.push(node); return node; }
      createOscillator() { return source(); }
      createBufferSource() { return source(); }
      createBiquadFilter() { return { ...connectable(), frequency: parameter(), Q: parameter() }; }
      createBuffer(channels, length, rate) {
        const samples = new Float32Array(length);
        return { duration: length / rate, getChannelData: () => samples };
      }
    },
    localStorage: { getItem: key => prefs.get(key) ?? null, setItem: (key, value) => prefs.set(key, value) },
    addEventListener: (name, handler) => listeners.set(name, handler),
  };
  runInNewContext(readFileSync(require.resolve('../src/client/audio.js'), 'utf8'), { window });
  return { audio: window.HoldLabAudio, sourceNodes, gains, listeners, prefs };
}

test('day and night chimes have distinct pitches; all-in is a short two-beat cue', () => {
  const { audio, sourceNodes, listeners } = audioHarness();
  audio.playPokerAllIn();
  assert.equal(sourceNodes.length, 0, 'does not open an audio context without user interaction');
  listeners.get('pointerdown')();
  audio.playClocktowerPhase('finished');
  assert.equal(sourceNodes.length, 0);
  audio.playClocktowerPhase('day');
  const day = sourceNodes.splice(0);
  audio.playClocktowerPhase('night');
  const night = sourceNodes.splice(0);
  assert.equal(day.length, 4);
  assert.equal(night.length, 4);
  assert.ok(day[0].frequency.startValue > night[0].frequency.startValue);
  assert.ok(day.every(node => node.endTime - node.startTime < .5));
  audio.playPokerAllIn();
  assert.equal(sourceNodes.length, 4);
  assert.equal(new Set(sourceNodes.map(node => node.startTime)).size, 2);
  assert.ok(Math.max(...sourceNodes.map(node => node.endTime)) - sourceNodes[0].startTime < .3);
});

test('all new effects respect mute and master volume without a pending replay', () => {
  const { audio, sourceNodes, gains, listeners, prefs } = audioHarness();
  const play = () => { audio.playClocktowerPhase('day'); audio.playPokerAllIn(); audio.playPool('clack', .55); };
  listeners.get('keydown')();
  audio.setMuted(true);
  audio.setVolume(.5);
  play();
  assert.equal(sourceNodes.length, 0);
  assert.equal(gains[0].gain.value, 0);
  assert.equal(prefs.get('holdlab_sound_muted'), 'true');
  audio.setMuted(false);
  assert.equal(gains[0].gain.value, .275);
  assert.equal(sourceNodes.length, 0);
  audio.setVolume(0);
  play();
  assert.equal(sourceNodes.length, 0);
  audio.setVolume(1);
  assert.equal(sourceNodes.length, 0);
  play();
  assert.equal(sourceNodes.length, 11);
  assert.equal(gains[0].gain.value, .55);
});

test('pool clack strength follows the collision impulse through synthesis', async () => {
  const { poolSoundBetween } = await import('../src/games/pool/client/index.js');
  const snapshot = speed => ({
    floorId: 2, roundId: 1, shots: 1, moving: true, config: { mode: 'solo' }, revision: 3, potted: [],
    balls: [ { id: 0, x: 0, z: 0, vx: speed, vz: 0 }, { id: 1, x: .0573, z: 0, vx: 0, vz: 0 } ],
  });
  const collide = speed => {
    const before = snapshot(speed);
    const after = structuredClone(before);
    for (let i = 0; i < 8; i++) step(after.balls, { first: null, potted: [] });
    return poolSoundBetween(before, after, 33);
  };
  const soft = collide(.33), hard = collide(2.4);
  assert.equal(soft.event, 'clack');
  assert.equal(hard.event, 'clack');
  assert.ok(soft.level > 0 && soft.level < hard.level && hard.level <= 1);
  const { audio, sourceNodes, listeners } = audioHarness();
  listeners.get('pointerdown')();
  audio.playPool(soft.event, soft.level);
  audio.playPool(hard.event, hard.level);
  assert.equal(sourceNodes.length, 6);
  assert.ok(sourceNodes[4].output.gain.peak > sourceNodes[1].output.gain.peak);
  assert.ok(sourceNodes[4].frequency.startValue > sourceNodes[1].frequency.startValue);
});

test('pool reports only fresh action: no first-snapshot, stale, pause or drag thumps', async () => {
  const { poolSoundBetween } = await import('../src/games/pool/client/index.js');
  const previous = {
    moving: true, floorId: 2, roundId: 1, shots: 1, config: { mode: 'duel' }, revision: 4,
    balls: [{ id: 0, vx: .9, vz: 0 }], potted: [],
  };
  const change = { ...previous, balls: [{ id: 0, vx: -.7, vz: 0 }] };
  assert.equal(poolSoundBetween(null, change, 33), null);
  assert.equal(poolSoundBetween(previous, { ...change, revision: 3 }, 33), null);
  assert.equal(poolSoundBetween(previous, { ...change, roundId: 2 }, 33), null);
  assert.equal(poolSoundBetween(previous, { ...change, floorId: 3 }, 33), null);
  assert.equal(poolSoundBetween(previous, { ...change, shots: 2 }, 33), null);
  assert.equal(poolSoundBetween(previous, { ...change, paused: true }, 33), null);
  assert.equal(poolSoundBetween({ ...previous, paused: true }, change, 33), null);
  assert.equal(poolSoundBetween(previous, change, 200), null);
  assert.equal(poolSoundBetween(previous, { ...change, balls: [{ id: 0, vx: .884, vz: 0 }] }, 33), null);
  const breakSpeed = { ...previous, balls: [{ id: 0, vx: 4.9, vz: 0 }] };
  assert.equal(poolSoundBetween(breakSpeed, { ...breakSpeed, balls: [{ id: 0, vx: 4.755, vz: 0 }] }, 180), null);
  const parked = { ...previous, moving: false, balls: [{ id: 0, vx: 0, vz: 0 }], revision: 5 };
  assert.equal(poolSoundBetween(previous, parked, 33), null);
  assert.deepEqual(poolSoundBetween({ ...parked, moving: true }, { ...change, revision: 5, shot: { power: 1 } }, 33), { event: 'cue', level: 1 });
  const scratch = { ...parked, potted: [0] };
  assert.deepEqual(poolSoundBetween(previous, scratch, 33), { event: 'pocket', level: 1 });
  assert.equal(poolSoundBetween(scratch, scratch, 33), null);
});
