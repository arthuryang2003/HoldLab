'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { accumulateWalkTurn, accumulateLiftLook, stepLiftLook } = require('../src/games/poker/client/logic');

test('lift look keeps small input and sensitivity while rejecting warps and the first locked move', () => {
  const pending = accumulateLiftLook(0, -2, .45);
  assert.equal(accumulateLiftLook(pending, -2, .45), 2 * pending);
  assert.equal(accumulateLiftLook(pending, 2, .45), 0);
  assert.equal(accumulateLiftLook(0, -2, .225), pending / 2);
  for (const move of [160, -449, NaN, Infinity, 1920]) assert.equal(accumulateLiftLook(pending, move, 1), pending);
  assert.equal(accumulateLiftLook(pending, 8, 1, true), pending);
});

test('lift look caps bursts, reverses immediately, and stops at a stable bounded position', () => {
  for (const sign of [1, -1]) {
    let pending = 0;
    for (let i = 0; i < 100; i++) pending = accumulateLiftLook(pending, -sign * 20, 2);
    assert.equal(pending, sign * .18);
    let state = stepLiftLook(0, 0, pending, 2000);
    assert.ok(Math.abs(state.pitch) <= .10);
    assert.ok(Math.abs(state.target - state.pitch) <= .18);
    const reverse = stepLiftLook(state.pitch, state.target, -pending, 16);
    assert.ok((reverse.pitch - state.pitch) * sign < 0);
    for (let i = 0; i < 100; i++) state = stepLiftLook(state.pitch, state.target, pending, 16);
    assert.deepEqual(state, { pitch: sign * 2.1, target: sign * 2.1 });
    state = stepLiftLook(state.pitch, state.target, -pending, 16);
    for (let i = 0; i < 100; i++) state = stepLiftLook(state.pitch, state.target, 0, 8);
    assert.equal(state.pitch, state.target);
    assert.deepEqual(stepLiftLook(state.pitch, state.target, 0, 16), state);
  }
});

test('default look is one quarter of the previous speed and supports 0.1x', () => {
  assert.equal(accumulateWalkTurn(0, 40, 1), -40 * 0.007 * 0.25);
  assert.ok(Math.abs(accumulateWalkTurn(0, -40, 0.1) - 0.007) < 1e-10);
  assert.equal(accumulateWalkTurn(-0.07, -40, 1), 0);
});

test('pointer warps and bursts cannot flip the camera', () => {
  for (const movement of [449, -449, NaN, Infinity, 1920]) {
    assert.equal(accumulateWalkTurn(0.01, movement, 1), 0.01);
  }
  assert.equal(accumulateWalkTurn(0, 220, 1, true), 0);
  for (const direction of [-1, 1]) {
    let turn = 0;
    for (let i = 0; i < 20; i++) turn = accumulateWalkTurn(turn, direction * 60, 2.5);
    assert.equal(turn, -direction * Math.PI / 8);
  }
});
