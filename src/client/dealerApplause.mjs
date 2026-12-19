import { MathUtils, Quaternion, Vector3 } from './vendor/three.module.js';

// Seconds from payout. A short contact plateau is longer than the scene's maximum
// 50 ms time step, so even a slow frame cannot skip a clap.
const beats = [0.58, 1.02, 1.43, 1.9, 2.39];
const smooth = MathUtils.smoothstep;
const spread = Math.PI / 6; // A's sleeve is modelled 30 degrees out from vertical.
const contactYaw = 0.4312; // Measured at the inner glove surface, not the wrist pivot.

function palmRotation(side) {
  // Curl the mitt up and roll the thumb away from the contact patch.
  const forearm = new Vector3(side * Math.sin(spread), -Math.cos(spread), 0);
  const hinge = new Vector3(Math.cos(spread), side * Math.sin(spread), 0);
  return new Quaternion().setFromAxisAngle(hinge, -0.47)
    .multiply(new Quaternion().setFromAxisAngle(forearm, -side * 0.9));
}
const palms = [palmRotation(-1), palmRotation(1)];

export function applausePose(elapsed) {
  const lift = smooth(elapsed, 0, 0.37) * (1 - smooth(elapsed, 2.68, 3.29));
  let close = 0;
  for (const beat of beats) {
    const age = elapsed - beat;
    // Accelerate in, touch, then open a little more slowly.
    close = Math.max(close, smooth(age, -0.17, 0) * (1 - smooth(age, 0.065, 0.27)));
  }
  return { lift, close };
}

// Apply after the normal idle pose. During contact use absolute mirrored rotations,
// independent of frame rate, so interpolation lag and breathing cannot separate the palms.
export function applyApplause(rig, { lift, close }) {
  if (!lift) return;
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const arm = i ? rig.rightArm : rig.leftArm;
    const wrist = i ? rig.rightWrist : rig.leftWrist;
    const r = arm.rotation;
    r.set(MathUtils.lerp(r.x, -1.19 - 0.13 * close, lift),
      MathUtils.lerp(r.y, -side * (0.045 + (contactYaw - 0.045) * close), lift),
      MathUtils.lerp(r.z, -side * spread, lift), 'YXZ');
    arm.scale.z = MathUtils.lerp(arm.scale.z, 1, lift);
    wrist.quaternion.slerp(palms[i], lift);
  }
}
