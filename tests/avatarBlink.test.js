'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../src/client/avatarBlink.mjs');

function eye(y) {
  return { scale: { x: 0.83, y, z: 1.24 } };
}

function approximately(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≈ ${expected}`);
}

test('idle blinks close and reopen smoothly without changing rest proportions', async () => {
  const { updateAvatarBlink } = await moduleReady;
  const left = eye(0.37);
  const right = eye(1.45);
  const actor = { eyes: [left, right] };
  let min = 1;
  let partiallyClosed = 0;
  let partiallyOpening = 0;
  let previous = 1;
  for (let frame = 0; frame <= 1500; frame++) {
    updateAvatarBlink(actor, frame / 100);
    const ratio = left.scale.y / 0.37;
    assert.ok(ratio >= 0.08 - 1e-10 && ratio <= 1);
    approximately(right.scale.y / 1.45, ratio);
    assert.deepEqual([left.scale.x, right.scale.z], [0.83, 1.24]);
    min = Math.min(min, ratio);
    if (ratio > 0.08 && ratio < 1 && ratio < previous) partiallyClosed++;
    if (ratio > 0.08 && ratio < 1 && ratio > previous) partiallyOpening++;
    previous = ratio;
  }
  approximately(min, 0.08);
  assert.ok(partiallyClosed > 4 && partiallyOpening > partiallyClosed);
});

test('six simultaneously rendered avatars have distinct first blink times', async () => {
  const { updateAvatarBlink } = await moduleReady;
  const animals = Array.from({ length: 6 }, () => ({ eyes: [eye(1), eye(1)] }));
  const firstClosedFrame = animals.map(() => -1);
  for (let frame = 0; frame <= 350; frame++) {
    animals.forEach((actor, i) => {
      updateAvatarBlink(actor, frame / 100);
      if (actor.eyes[0].scale.y < 0.35 && firstClosedFrame[i] < 0) firstClosedFrame[i] = frame;
    });
  }
  assert.ok(firstClosedFrame.every(frame => frame >= 0));
  firstClosedFrame.sort((a, b) => a - b);
  for (let i = 1; i < firstClosedFrame.length; i++) {
    assert.ok(firstClosedFrame[i] - firstClosedFrame[i - 1] > 10);
  }
});

test('forced blink instantly closes, stays closed, and reopens from the original scale', async () => {
  const { updateAvatarBlink } = await moduleReady;
  const left = eye(0.53);
  const right = eye(-1.28);
  const actor = { eyes: [left, right] };
  updateAvatarBlink(actor, 0);
  updateAvatarBlink(actor, 0.1, true);
  approximately(left.scale.y, 0.53 * 0.08);
  approximately(right.scale.y, -1.28 * 0.08);
  updateAvatarBlink(actor, 0.2, true);
  approximately(left.scale.y, 0.53 * 0.08);
  updateAvatarBlink(actor, 0.21);
  updateAvatarBlink(actor, 0.27);
  assert.ok(left.scale.y > 0.53 * 0.08 && left.scale.y < 0.53);
  updateAvatarBlink(actor, 0.35);
  assert.equal(left.scale.y, 0.53);
  assert.equal(right.scale.y, -1.28);
});

test('legacy faces work before GLB arrival and replacement eyes retain their own rest scale', async () => {
  const { updateAvatarBlink } = await moduleReady;
  const [open, shut, originalGlbMaterial] = [{}, {}, {}];
  const actor = { eyes: [], face: { material: open }, faces: [open, shut] };
  updateAvatarBlink(actor, 0.1, true);
  assert.equal(actor.face.material, shut);
  updateAvatarBlink(actor, 0.2);
  updateAvatarBlink(actor, 0.33);
  assert.equal(actor.face.material, open);

  actor.face = { material: originalGlbMaterial };
  actor.eyes = [eye(0.46), eye(1.31)];
  updateAvatarBlink(actor, 0.34, true);
  approximately(actor.eyes[0].scale.y, 0.46 * 0.08);
  assert.equal(actor.face.material, originalGlbMaterial);
  actor.eyes = [eye(0.71), eye(1.57)];
  updateAvatarBlink(actor, 0.38, true);
  approximately(actor.eyes[0].scale.y, 0.71 * 0.08);
  updateAvatarBlink(actor, 0.4);
  updateAvatarBlink(actor, 0.53);
  assert.deepEqual(actor.eyes.map(node => node.scale.y), [0.71, 1.57]);
});
