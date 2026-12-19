const timingByActor = new WeakMap();
const restYByEye = new WeakMap();
let actorSequence = 0;

const CLOSED_SCALE = 0.08;
const CLOSE_SECONDS = 0.060;
const HOLD_SECONDS = 0.024;
const OPEN_SECONDS = 0.112;

function smoothstep(x) {
  return x * x * (3 - 2 * x);
}

function idleOpenness(t, timing) {
  const elapsed = t - timing.firstBlink;
  if (elapsed < 0) return 1;
  const phase = elapsed % timing.cycleSeconds;
  const age = phase < timing.secondBlink ? phase : phase - timing.secondBlink;
  if (age < CLOSE_SECONDS) {
    return 1 - (1 - CLOSED_SCALE) * smoothstep(age / CLOSE_SECONDS);
  }
  const opening = age - CLOSE_SECONDS - HOLD_SECONDS;
  if (opening <= 0) return CLOSED_SCALE;
  if (opening >= OPEN_SECONDS) return 1;
  return CLOSED_SCALE + (1 - CLOSED_SCALE) * smoothstep(opening / OPEN_SECONDS);
}

// t is the render clock in seconds. Only public reactions should set forced.
export function updateAvatarBlink(actor, t, forced = false) {
  if (!actor || !Number.isFinite(t)) return;
  let timing = timingByActor.get(actor);
  if (!timing) {
    // Spread first blinks even when actors are created together. Alternating
    // two interval lengths avoids a fixed metronome without per-frame RNG.
    const slot = actorSequence++ * 0.618033988749895 % 1;
    const period = 3.5 + 1.2 * slot;
    timing = {
      firstBlink: 0.7 + 2.6 * slot,
      cycleSeconds: 2 * period,
      secondBlink: period + (0.5 - slot) * 0.76,
      forced: false,
      releasedAt: -Infinity,
    };
    timingByActor.set(actor, timing);
  }

  let openness;
  if (forced) {
    openness = CLOSED_SCALE;
  } else {
    if (timing.forced) timing.releasedAt = t;
    openness = idleOpenness(t, timing);
    const recovery = (t - timing.releasedAt) / OPEN_SECONDS;
    if (recovery >= 0 && recovery < 1) {
      openness = Math.min(openness, CLOSED_SCALE + (1 - CLOSED_SCALE) * smoothstep(recovery));
    }
  }
  timing.forced = forced;

  const eyes = actor.eyes;
  if (eyes?.length) {
    for (let i = 0; i < eyes.length; i++) {
      const eye = eyes[i];
      const scale = eye?.scale;
      if (!scale) continue;
      let restY = restYByEye.get(eye);
      if (restY === undefined) {
        restY = scale.y;
        restYByEye.set(eye, restY);
      }
      const y = restY * openness;
      if (scale.y !== y) scale.y = y;
    }
  } else if (actor.face && actor.faces?.length >= 2) {
    const material = actor.faces[openness < 0.58 ? 1 : 0];
    if (actor.face.material !== material) actor.face.material = material;
  }
}
