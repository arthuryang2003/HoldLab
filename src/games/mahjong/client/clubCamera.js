// Seat 0 sits on +Z; the other chairs are at +X, -Z, -X. The camera
// stays on that radial axis so neither the table nor names are mirrored.
const railHalf = 3.07;
const railHeight = 1.035;


export function fitClubMahjongCamera(camera, width, height, selfSeat = 0) {
  const aspect = Math.max(1, width) / Math.max(1, height);
  const yaw = (Number.isInteger(selfSeat) && selfSeat >= 0 && selfSeat < 4 ? selfSeat : 0) * Math.PI / 2;
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  // Frame the full .90-scale avatars without letting the near ears reach
  // the wall tiles or pushing the opposite nickname into the toolbar.
  const eyeY = 5.44, eyeZ = 6.15, targetY = 1.10;
  const wide = Math.max(0, Math.min(2.2, aspect) - 1.46);
  // Short ultrawide windows need a small extra margin for the room toolbar.
  const shortWide=Math.min(1,Math.max(0,(680-height)/80))*Math.min(1,Math.max(0,(aspect-1.55)/.25));
  const tableWidthShare = Math.max(.755, .835 - .255 * wide)-.030*shortWide;
  const pitchTangent = .713 - .086 * wide-.005*shortWide;
  const targetZ = eyeZ - (eyeY - targetY) / pitchTangent;
  camera.up.set(0,1,0);
  camera.position.set(eyeZ*sin,eyeY,eyeZ*cos);
  camera.lookAt(targetZ*sin,targetY,targetZ*cos);
  camera.aspect = aspect;
  const depthAtNearRail = ((eyeY - railHeight) * pitchTangent + eyeZ - railHalf) / Math.hypot(1, pitchTangent);
  const halfVertical = railHalf / (depthAtNearRail * aspect * tableWidthShare);
  camera.fov = 2 * Math.atan(halfVertical) * 180 / Math.PI;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
