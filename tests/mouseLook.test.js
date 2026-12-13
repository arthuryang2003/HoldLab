'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { accumulateWalkTurn } = require('../src/client/clientLogic');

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
