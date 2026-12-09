import * as THREE from './vendor/three.module.js';

/**
 * HoldLab v0.2 — Mahjong-Soul Kawaii 3D Table, Animal Avatars, Anime Dealers & Animation Engine
 * Exposes window.HoldLab3D = { init, syncView, setDealer, resize, dispose }
 * Strictly CSP-compliant: zero external URLs, all textures generated procedurally via offscreen Canvas.
 */

const AVATAR_TYPES = ['bear', 'shark', 'lion', 'shiba', 'fox', 'rabbit'];
const DEALER_TYPES = ['miku', 'sakura', 'yuki'];

const SUIT_META = {
  s: { symbol: '♠', color: '#1e2433' },
  h: { symbol: '♥', color: '#d9384a' },
  d: { symbol: '♦', color: '#d9384a' },
  c: { symbol: '♣', color: '#1e2433' }
};

// Balanced clockwise seat angles (in radians on XZ plane, +Z = bottom/camera, -Z = top/dealer).
// Seat 0 in this layout is always the local viewer at bottom (+PI/2).
// Opponents fill sides and upper-sides while leaving a clean gap around -PI/2 for the anime dealer.
const SEAT_ANGLE_TEMPLATES = {
  2: [Math.PI * 0.5, -Math.PI * 0.24],
  3: [Math.PI * 0.5, Math.PI * 0.96, Math.PI * 0.04],
  4: [Math.PI * 0.5, Math.PI * 0.92, -Math.PI * 0.72, -Math.PI * 0.28],
  5: [Math.PI * 0.5, Math.PI * 0.88, -Math.PI * 0.78, -Math.PI * 0.22, Math.PI * 0.12],
  6: [Math.PI * 0.5, Math.PI * 0.82, Math.PI * 1.08, -Math.PI * 0.72, -Math.PI * 0.28, Math.PI * 0.18],
  7: [Math.PI * 0.5, Math.PI * 0.78, Math.PI * 1.0, -Math.PI * 0.76, -Math.PI * 0.24, 0.0, Math.PI * 0.22],
  8: [Math.PI * 0.5, Math.PI * 0.74, Math.PI * 0.94, -Math.PI * 0.82, -Math.PI * 0.66, -Math.PI * 0.34, -Math.PI * 0.18, Math.PI * 0.26]
};

// Table dimensions (oval radii)
const TABLE_RX = 5.45;
const TABLE_RZ = 3.45;
const TABLE_TOP_Y = 0.78;
const DEALER_POS = new THREE.Vector3(0, 0.02, -4.45);

// ------------------------------------------------------------------ easing helpers
function clamp01(t) {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function easeOutCubic(t) {
  const k = 1 - clamp01(t);
  return 1 - k * k * k;
}

function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = clamp01(t) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

function easeInOutQuad(t) {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

// ------------------------------------------------------------------ procedural textures
function createFeltTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 640;
  const ctx = canvas.getContext('2d');

  // Rich emerald-jade Mahjong-Soul gradient
  const grad = ctx.createRadialGradient(512, 320, 60, 512, 320, 520);
  grad.addColorStop(0, '#238264');
  grad.addColorStop(0.62, '#18664e');
  grad.addColorStop(1, '#104938');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 640);

  // Fine woven felt grain
  ctx.fillStyle = 'rgba(255, 245, 225, 0.025)';
  for (let i = 0; i < 3200; i++) {
    const x = (i * 197) % 1024;
    const y = (i * 353) % 640;
    ctx.fillRect(x, y, 2, 2);
  }

  // Ornamental gold inner oval border
  ctx.save();
  ctx.strokeStyle = 'rgba(242, 206, 128, 0.52)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(512, 320, 428, 246, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(242, 206, 128, 0.24)';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 10]);
  ctx.beginPath();
  ctx.ellipse(512, 320, 412, 232, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Center pot filigree medallion
  ctx.strokeStyle = 'rgba(248, 217, 148, 0.36)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(512, 320, 142, 86, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle sakura-petal motif around center circle
  ctx.fillStyle = 'rgba(248, 217, 148, 0.12)';
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const px = 512 + Math.cos(a) * 142;
    const py = 320 + Math.sin(a) * 86;
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createCardBackTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');

  // Cream border
  ctx.fillStyle = '#fdf7ec';
  ctx.fillRect(0, 0, 256, 360);

  // Deep sakura-plum card back
  const grad = ctx.createLinearGradient(0, 0, 256, 360);
  grad.addColorStop(0, '#5a2346');
  grad.addColorStop(0.5, '#3b1938');
  grad.addColorStop(1, '#26122c');
  ctx.fillStyle = grad;
  ctx.fillRect(14, 14, 228, 332);

  // Gold ornamental frame
  ctx.strokeStyle = '#ebc46e';
  ctx.lineWidth = 4;
  ctx.strokeRect(22, 22, 212, 316);
  ctx.strokeStyle = 'rgba(235, 196, 110, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(30, 30, 196, 300);

  // Diagonal lattice
  ctx.strokeStyle = 'rgba(255, 198, 224, 0.14)';
  ctx.lineWidth = 1.5;
  for (let i = -300; i < 600; i += 28) {
    ctx.beginPath();
    ctx.moveTo(i, 30);
    ctx.lineTo(i + 260, 330);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + 260, 30);
    ctx.lineTo(i, 330);
    ctx.stroke();
  }

  // Center sakura blossom emblem
  ctx.save();
  ctx.translate(128, 180);
  ctx.fillStyle = '#f6c973';
  for (let i = 0; i < 5; i++) {
    ctx.rotate((Math.PI * 2) / 5);
    ctx.beginPath();
    ctx.ellipse(0, -24, 12, 22, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#ff9bb8';
  ctx.beginPath();
  ctx.arc(0, 0, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createCardFaceTexture(cardCode) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');

  // Warm ivory card paper
  const grad = ctx.createLinearGradient(0, 0, 256, 360);
  grad.addColorStop(0, '#fffdf9');
  grad.addColorStop(1, '#f7efe2');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 360);

  // Subtle gold inner hairline
  ctx.strokeStyle = '#e5d4b7';
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, 240, 344);

  const rawRank = typeof cardCode === 'string' && cardCode.length >= 2 ? cardCode[0].toUpperCase() : '?';
  const suitKey = typeof cardCode === 'string' && cardCode.length >= 2 ? cardCode[1].toLowerCase() : 's';
  const rank = rawRank === 'T' ? '10' : rawRank;
  const meta = SUIT_META[suitKey] || SUIT_META.s;

  ctx.fillStyle = meta.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 58px "Segoe UI", Arial, sans-serif';
  ctx.fillText(rank, 20, 18);

  ctx.font = '46px "Segoe UI Symbol", Arial, sans-serif';
  ctx.fillText(meta.symbol, 22, 76);

  // Center large suit emblem
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '144px "Segoe UI Symbol", Arial, sans-serif';
  ctx.fillText(meta.symbol, 128, 196);

  // Bottom-right inverted corner
  ctx.save();
  ctx.translate(256, 360);
  ctx.rotate(Math.PI);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 48px "Segoe UI", Arial, sans-serif';
  ctx.fillText(rank, 20, 18);
  ctx.font = '38px "Segoe UI Symbol", Arial, sans-serif';
  ctx.fillText(meta.symbol, 22, 68);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createDealerFaceTexture(irisColor, cheekColor) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Porcelain anime skin base
  ctx.fillStyle = '#ffe9dc';
  ctx.fillRect(0, 0, 512, 512);

  // Soft anime eyes (centered on UV front meridian u=0.5 -> x=256, v=0.52 -> y=250)
  const drawEye = (cx, cy, flip) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(flip, 1);

    // Sclera
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(0, 0, 26, 30, 0, 0, Math.PI * 2);
    ctx.fill();

    // Iris gradient
    const ig = ctx.createLinearGradient(0, -24, 0, 26);
    ig.addColorStop(0, '#1e2235');
    ig.addColorStop(0.45, irisColor);
    ig.addColorStop(1, '#ffffff');
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.ellipse(2, 2, 18, 22, 0, 0, Math.PI * 2);
    ctx.fill();

    // Pupil
    ctx.fillStyle = '#1b1d2e';
    ctx.beginPath();
    ctx.ellipse(2, 1, 8, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sparkle catchlights
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-6, -10, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(9, 8, 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Upper eyelash arc
    ctx.strokeStyle = '#2a1f2d';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 4, 27, Math.PI * 1.12, Math.PI * 1.9);
    ctx.stroke();

    // Eyebrow
    ctx.strokeStyle = '#4a3644';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(-18, -36);
    ctx.quadraticCurveTo(0, -42, 18, -34);
    ctx.stroke();

    ctx.restore();
  };

  drawEye(206, 258, 1);
  drawEye(306, 258, -1);

  // Soft kawaii blush cheeks
  const drawBlush = (cx, cy) => {
    const bg = ctx.createRadialGradient(cx, cy, 2, cx, cy, 26);
    bg.addColorStop(0, cheekColor);
    bg.addColorStop(1, 'rgba(255, 160, 185, 0)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 26, 14, 0, 0, Math.PI * 2);
    ctx.fill();
  };
  drawBlush(182, 294);
  drawBlush(330, 294);

  // Cute tiny nose dot & happy anime smile
  ctx.fillStyle = '#d99e8a';
  ctx.beginPath();
  ctx.arc(256, 286, 2.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#c45b6f';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(256, 304, 15, Math.PI * 0.15, Math.PI * 0.85);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createChipTopTexture(mainHex, accentHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = mainHex;
  ctx.fillRect(0, 0, 128, 128);

  // Dashed outer edge inlays
  ctx.save();
  ctx.translate(64, 64);
  ctx.fillStyle = accentHex;
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.fillRect(-7, -64, 14, 18);
  }
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 38, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath();
  ctx.arc(0, 0, 28, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDealerButtonTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#fff9ea';
  ctx.fillRect(0, 0, 128, 128);

  ctx.strokeStyle = '#e0ad42';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(64, 64, 54, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#7a3e1d';
  ctx.font = 'bold 64px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('D', 64, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createStarParticleTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');

  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255, 255, 240, 1)');
  g.addColorStop(0.35, 'rgba(255, 224, 125, 0.85)');
  g.addColorStop(1, 'rgba(255, 190, 90, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);

  // 4-point sparkle cross
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(32, 6);
  ctx.lineTo(36, 28);
  ctx.lineTo(58, 32);
  ctx.lineTo(36, 36);
  ctx.lineTo(32, 58);
  ctx.lineTo(28, 36);
  ctx.lineTo(6, 32);
  ctx.lineTo(28, 28);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ------------------------------------------------------------------ 3D builders
function makeMat(color, roughness = 0.55, metalness = 0.05, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
}

function createOvalTable(feltTex) {
  const group = new THREE.Group();

  // Warm wood floor plane catching soft shadows
  const floorGeo = new THREE.CircleGeometry(22, 64);
  const floorMat = makeMat(0x24192b, 0.88, 0.04);
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0;
  floor.receiveShadow = true;
  group.add(floor);

  // Pedestal base
  const pedGeo = new THREE.CylinderGeometry(2.2, 2.75, 0.68, 32);
  const woodDarkMat = makeMat(0x3a1c1a, 0.52, 0.1);
  const ped = new THREE.Mesh(pedGeo, woodDarkMat);
  ped.scale.set(1.4, 1, 0.9);
  ped.position.y = 0.34;
  ped.castShadow = true;
  ped.receiveShadow = true;
  group.add(ped);

  // Outer sakura-mahogany oval body
  const outerGeo = new THREE.CylinderGeometry(1, 1.02, 0.42, 64);
  const woodRailMat = makeMat(0x632d25, 0.38, 0.14);
  const outerBody = new THREE.Mesh(outerGeo, woodRailMat);
  outerBody.scale.set(TABLE_RX + 0.46, 1, TABLE_RZ + 0.46);
  outerBody.position.y = TABLE_TOP_Y - 0.18;
  outerBody.castShadow = true;
  outerBody.receiveShadow = true;
  group.add(outerBody);

  // Plush rounded mahogany rim (torus stretched to oval)
  const railGeo = new THREE.TorusGeometry(1, 0.088, 20, 72);
  const railMesh = new THREE.Mesh(railGeo, makeMat(0x74352c, 0.32, 0.12));
  railMesh.rotation.x = Math.PI / 2;
  railMesh.scale.set(TABLE_RX + 0.16, TABLE_RZ + 0.16, 1.45);
  railMesh.position.y = TABLE_TOP_Y + 0.06;
  railMesh.castShadow = true;
  railMesh.receiveShadow = true;
  group.add(railMesh);

  // Brushed-gold inner trim ring
  const goldGeo = new THREE.TorusGeometry(1, 0.028, 14, 72);
  const goldMat = makeMat(0xebc168, 0.24, 0.82);
  const goldRing = new THREE.Mesh(goldGeo, goldMat);
  goldRing.rotation.x = Math.PI / 2;
  goldRing.scale.set(TABLE_RX - 0.24, TABLE_RZ - 0.24, 1.1);
  goldRing.position.y = TABLE_TOP_Y + 0.04;
  group.add(goldRing);

  // Emerald-jade velvet felt surface
  const feltGeo = new THREE.CylinderGeometry(1, 1, 0.08, 64);
  const feltMat = new THREE.MeshStandardMaterial({
    map: feltTex,
    roughness: 0.82,
    metalness: 0.02
  });
  const felt = new THREE.Mesh(feltGeo, feltMat);
  felt.scale.set(TABLE_RX - 0.22, 1, TABLE_RZ - 0.22);
  felt.position.y = TABLE_TOP_Y - 0.02;
  felt.receiveShadow = true;
  group.add(felt);

  // Center pot glowing golden ring accent
  const centerRingGeo = new THREE.RingGeometry(0.95, 1.01, 48);
  const centerRingMat = new THREE.MeshBasicMaterial({
    color: 0xf6d586,
    transparent: true,
    opacity: 0.35,
    side: THREE.DoubleSide
  });
  const centerRing = new THREE.Mesh(centerRingGeo, centerRingMat);
  centerRing.rotation.x = -Math.PI / 2;
  centerRing.scale.set(1.55, 0.96, 1);
  centerRing.position.y = TABLE_TOP_Y + 0.025;
  group.add(centerRing);

  return group;
}

// Helper to add kawaii eyes + rosy blush cheeks onto any animal head
function addKawaiiEyesAndBlush(headGroup, opts = {}) {
  const z = opts.z ?? 0.38;
  const eyeX = opts.eyeX ?? 0.16;
  const eyeY = opts.eyeY ?? 0.05;
  const eyeScale = opts.eyeScale ?? 1.0;

  const eyeMat = makeMat(0x1c1824, 0.12, 0.1);
  const shineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const blushMat = new THREE.MeshBasicMaterial({
    color: 0xff8da8,
    transparent: true,
    opacity: 0.58
  });

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.058 * eyeScale, 14, 14), eyeMat);
    eye.position.set(side * eyeX, eyeY, z);
    headGroup.add(eye);

    const shine = new THREE.Mesh(new THREE.SphereGeometry(0.021 * eyeScale, 10, 10), shineMat);
    shine.position.set(side * eyeX - 0.016, eyeY + 0.02, z + 0.044 * eyeScale);
    headGroup.add(shine);

    const blush = new THREE.Mesh(new THREE.SphereGeometry(0.058, 12, 10), blushMat);
    blush.scale.set(1.25, 0.65, 0.35);
    blush.position.set(side * (eyeX + 0.09), eyeY - 0.09, z - 0.02);
    headGroup.add(blush);
  }
}

function createAnimalAvatar(avatarId) {
  const type = AVATAR_TYPES.includes(avatarId) ? avatarId : 'bear';
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  // Cozy cushioned stool base
  const cushion = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5, 0.54, 0.18, 24),
    makeMat(0x4a2a3e, 0.7, 0.05)
  );
  cushion.position.y = 0.09;
  cushion.receiveShadow = true;
  root.add(cushion);

  // Acting turn golden halo ring (hidden unless active)
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xffd86b,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide
  });
  const halo = new THREE.Mesh(new THREE.RingGeometry(0.58, 0.78, 36), haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.03;
  root.add(halo);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.08, 0);
  bodyPivot.add(headGroup);

  const armL = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.2, 8, 12), makeMat(0xffffff));
  const armR = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.2, 8, 12), makeMat(0xffffff));

  if (type === 'bear') {
    const fur = makeMat(0xa86b42, 0.72);
    const cream = makeMat(0xf7e5c8, 0.75);
    const noseMat = makeMat(0x3a2218, 0.3);
    const bowMat = makeMat(0xe8485f, 0.42);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.42, 22, 18), fur);
    torso.scale.set(1, 1.08, 0.92);
    torso.position.y = 0.54;
    torso.castShadow = true;
    bodyPivot.add(torso);

    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.28, 18, 14), cream);
    belly.position.set(0, 0.52, 0.2);
    bodyPivot.add(belly);

    armL.material = fur;
    armR.material = fur;
    armL.position.set(-0.42, 0.56, 0.1);
    armL.rotation.z = 0.4;
    armR.position.set(0.42, 0.56, 0.1);
    armR.rotation.z = -0.4;
    bodyPivot.add(armL, armR);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.44, 24, 20), fur);
    head.castShadow = true;
    headGroup.add(head);

    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 14), fur);
      ear.position.set(s * 0.34, 0.33, -0.02);
      headGroup.add(ear);
      const inner = new THREE.Mesh(new THREE.SphereGeometry(0.085, 12, 12), cream);
      inner.position.set(s * 0.34, 0.33, 0.06);
      headGroup.add(inner);
    }

    const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 14), cream);
    muzzle.scale.set(1.15, 0.85, 0.85);
    muzzle.position.set(0, -0.06, 0.36);
    headGroup.add(muzzle);

    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 12), noseMat);
    nose.scale.set(1.25, 0.85, 0.8);
    nose.position.set(0, -0.02, 0.49);
    headGroup.add(nose);

    // Cute bow tie
    const bowL = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.16, 12), bowMat);
    bowL.rotation.z = -Math.PI / 2;
    bowL.position.set(-0.1, 0.74, 0.34);
    const bowR = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.16, 12), bowMat);
    bowR.rotation.z = Math.PI / 2;
    bowR.position.set(0.1, 0.74, 0.34);
    const bowC = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 12), bowMat);
    bowC.position.set(0, 0.74, 0.36);
    bodyPivot.add(bowL, bowR, bowC);

    addKawaiiEyesAndBlush(headGroup, { z: 0.37, eyeX: 0.16, eyeY: 0.07 });
  } else if (type === 'shark') {
    const blue = makeMat(0x5bb6e8, 0.45, 0.08);
    const white = makeMat(0xf5fbff, 0.6);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.43, 22, 18), blue);
    torso.scale.set(1.02, 1.12, 0.96);
    torso.position.y = 0.56;
    torso.castShadow = true;
    bodyPivot.add(torso);

    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.32, 18, 14), white);
    belly.scale.set(0.95, 1.05, 0.75);
    belly.position.set(0, 0.52, 0.2);
    bodyPivot.add(belly);

    // Side flippers
    for (const s of [-1, 1]) {
      const fin = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.34, 12), blue);
      fin.position.set(s * 0.45, 0.54, 0.04);
      fin.rotation.z = s * 1.15;
      fin.rotation.x = 0.25;
      bodyPivot.add(fin);
    }

    // Tail fin at back
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.38, 10), blue);
    tail.position.set(0, 0.38, -0.46);
    tail.rotation.x = -0.9;
    bodyPivot.add(tail);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.45, 24, 20), blue);
    head.scale.set(1.06, 0.95, 1.04);
    head.castShadow = true;
    headGroup.add(head);

    // Iconic dorsal fin on top of head
    const dorsal = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.36, 12), blue);
    dorsal.position.set(0, 0.46, -0.05);
    dorsal.rotation.x = -0.35;
    headGroup.add(dorsal);

    // Cute white lower jaw + tiny zigzag teeth smile
    const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.34, 18, 14), white);
    jaw.scale.set(1.05, 0.52, 0.78);
    jaw.position.set(0, -0.14, 0.22);
    headGroup.add(jaw);

    for (let i = -2; i <= 2; i++) {
      const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.065, 6), white);
      tooth.rotation.x = Math.PI;
      tooth.position.set(i * 0.065, -0.06, 0.44 - Math.abs(i) * 0.02);
      headGroup.add(tooth);
    }

    addKawaiiEyesAndBlush(headGroup, { z: 0.39, eyeX: 0.19, eyeY: 0.08 });
  } else if (type === 'lion') {
    const amber = makeMat(0xeca13e, 0.68);
    const maneMat = makeMat(0xd46724, 0.76);
    const cream = makeMat(0xfbe8c8, 0.74);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.41, 22, 18), amber);
    torso.scale.set(1, 1.08, 0.92);
    torso.position.y = 0.54;
    torso.castShadow = true;
    bodyPivot.add(torso);

    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), cream);
    belly.position.set(0, 0.52, 0.2);
    bodyPivot.add(belly);

    armL.material = amber;
    armR.material = amber;
    armL.position.set(-0.42, 0.56, 0.08);
    armL.rotation.z = 0.42;
    armR.position.set(0.42, 0.56, 0.08);
    armR.rotation.z = -0.42;
    bodyPivot.add(armL, armR);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.41, 24, 20), amber);
    head.castShadow = true;
    headGroup.add(head);

    // Puffy sphere mane ring (12 fluffy puffs)
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const puff = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 12), maneMat);
      puff.position.set(Math.cos(a) * 0.4, Math.sin(a) * 0.4, -0.03);
      puff.castShadow = true;
      headGroup.add(puff);
    }

    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 12), amber);
      ear.position.set(s * 0.28, 0.36, 0.05);
      headGroup.add(ear);
    }

    const snout = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 12), cream);
    snout.scale.set(1.2, 0.8, 0.8);
    snout.position.set(0, -0.06, 0.34);
    headGroup.add(snout);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.06, 3), makeMat(0x522a16, 0.3));
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, -0.02, 0.45);
    headGroup.add(nose);

    addKawaiiEyesAndBlush(headGroup, { z: 0.35, eyeX: 0.15, eyeY: 0.06 });
  } else if (type === 'shiba') {
    const tan = makeMat(0xe2974b, 0.68);
    const cream = makeMat(0xfdf2de, 0.72);
    const scarfMat = makeMat(0xd9353c, 0.5);
    const bellMat = makeMat(0xf7c948, 0.22, 0.85);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.41, 22, 18), tan);
    torso.scale.set(1, 1.08, 0.92);
    torso.position.y = 0.54;
    torso.castShadow = true;
    bodyPivot.add(torso);

    const chest = new THREE.Mesh(new THREE.SphereGeometry(0.29, 16, 14), cream);
    chest.position.set(0, 0.54, 0.19);
    bodyPivot.add(chest);

    // Red lucky scarf + gold bell
    const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.072, 12, 24), scarfMat);
    scarf.rotation.x = Math.PI / 2;
    scarf.position.y = 0.77;
    bodyPivot.add(scarf);

    const bell = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 14), bellMat);
    bell.position.set(0, 0.73, 0.35);
    bodyPivot.add(bell);

    armL.material = tan;
    armR.material = tan;
    armL.position.set(-0.4, 0.54, 0.08);
    armL.rotation.z = 0.38;
    armR.position.set(0.4, 0.54, 0.08);
    armR.rotation.z = -0.38;
    bodyPivot.add(armL, armR);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.43, 24, 20), tan);
    head.scale.set(1.06, 0.96, 0.98);
    head.castShadow = true;
    headGroup.add(head);

    // Cream cheeks + muzzle
    const faceLower = new THREE.Mesh(new THREE.SphereGeometry(0.35, 18, 14), cream);
    faceLower.scale.set(1.12, 0.65, 0.75);
    faceLower.position.set(0, -0.12, 0.19);
    headGroup.add(faceLower);

    // Pointed shiba ears
    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.3, 12), tan);
      ear.position.set(s * 0.28, 0.39, 0.0);
      ear.rotation.z = -s * 0.28;
      headGroup.add(ear);

      // Iconic tiny cream eyebrow dots (maro-mayu)
      const brow = new THREE.Mesh(new THREE.SphereGeometry(0.042, 10, 10), cream);
      brow.position.set(s * 0.13, 0.17, 0.37);
      headGroup.add(brow);
    }

    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 12), makeMat(0x281e1c, 0.25));
    nose.position.set(0, -0.02, 0.45);
    headGroup.add(nose);

    addKawaiiEyesAndBlush(headGroup, { z: 0.37, eyeX: 0.17, eyeY: 0.06 });
  } else if (type === 'fox') {
    const orange = makeMat(0xe86b2c, 0.65);
    const cream = makeMat(0xfff5e8, 0.74);
    const darkEar = makeMat(0x3a2024, 0.5);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.39, 22, 18), orange);
    torso.scale.set(0.98, 1.08, 0.9);
    torso.position.y = 0.54;
    torso.castShadow = true;
    bodyPivot.add(torso);

    const chest = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), cream);
    chest.position.set(0, 0.54, 0.18);
    bodyPivot.add(chest);

    // Fluffy kitsune tail with white tip
    const tail = new THREE.Mesh(new THREE.SphereGeometry(0.24, 16, 14), orange);
    tail.scale.set(0.85, 1.35, 0.95);
    tail.position.set(0.22, 0.52, -0.44);
    tail.rotation.x = -0.35;
    tail.rotation.z = -0.25;
    bodyPivot.add(tail);

    const tailTip = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 12), cream);
    tailTip.position.set(0.28, 0.76, -0.52);
    bodyPivot.add(tailTip);

    armL.material = orange;
    armR.material = orange;
    armL.position.set(-0.38, 0.54, 0.08);
    armL.rotation.z = 0.36;
    armR.position.set(0.38, 0.54, 0.08);
    armR.rotation.z = -0.36;
    bodyPivot.add(armL, armR);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.42, 24, 20), orange);
    head.scale.set(1.08, 0.94, 0.96);
    head.castShadow = true;
    headGroup.add(head);

    const cheekFluff = new THREE.Mesh(new THREE.SphereGeometry(0.34, 18, 14), cream);
    cheekFluff.scale.set(1.16, 0.6, 0.72);
    cheekFluff.position.set(0, -0.12, 0.19);
    headGroup.add(cheekFluff);

    // Tall pointed fox ears with white tips
    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.42, 12), orange);
      ear.position.set(s * 0.27, 0.44, -0.02);
      ear.rotation.z = -s * 0.24;
      headGroup.add(ear);

      const earTip = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.16, 10), cream);
      earTip.position.set(s * 0.32, 0.59, -0.02);
      earTip.rotation.z = -s * 0.24;
      headGroup.add(earTip);

      const earIn = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.22, 10), darkEar);
      earIn.position.set(s * 0.26, 0.41, 0.04);
      earIn.rotation.z = -s * 0.24;
      headGroup.add(earIn);
    }

    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 12), darkEar);
    nose.position.set(0, -0.04, 0.44);
    headGroup.add(nose);

    addKawaiiEyesAndBlush(headGroup, { z: 0.36, eyeX: 0.17, eyeY: 0.06 });
  } else {
    // rabbit (团子兔)
    const white = makeMat(0xfdf9f6, 0.68);
    const pink = makeMat(0xf7a2b8, 0.62);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.42, 22, 18), white);
    torso.scale.set(1.04, 1.06, 0.96);
    torso.position.y = 0.54;
    torso.castShadow = true;
    bodyPivot.add(torso);

    // Cotton-ball tail
    const tail = new THREE.Mesh(new THREE.SphereGeometry(0.14, 14, 12), white);
    tail.position.set(0, 0.36, -0.42);
    bodyPivot.add(tail);

    armL.material = white;
    armR.material = white;
    armL.position.set(-0.4, 0.54, 0.08);
    armL.rotation.z = 0.4;
    armR.position.set(0.4, 0.54, 0.08);
    armR.rotation.z = -0.4;
    bodyPivot.add(armL, armR);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.43, 24, 20), white);
    head.scale.set(1.06, 0.96, 0.98);
    head.castShadow = true;
    headGroup.add(head);

    // Tall cute rabbit ears (one slightly tilted)
    for (const s of [-1, 1]) {
      const earPivot = new THREE.Group();
      earPivot.position.set(s * 0.18, 0.36, -0.02);
      earPivot.rotation.z = s === 1 ? -0.26 : 0.14;
      earPivot.rotation.x = s === 1 ? 0.12 : 0;

      const ear = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.42, 10, 14), white);
      ear.position.y = 0.24;
      ear.castShadow = true;
      earPivot.add(ear);

      const inner = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.3, 8, 12), pink);
      inner.position.set(0, 0.23, 0.055);
      earPivot.add(inner);

      headGroup.add(earPivot);
    }

    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 12), pink);
    nose.position.set(0, -0.03, 0.43);
    headGroup.add(nose);

    addKawaiiEyesAndBlush(headGroup, { z: 0.37, eyeX: 0.16, eyeY: 0.05 });
  }

  return {
    type,
    root,
    bodyPivot,
    headGroup,
    halo,
    haloMat
  };
}

function createAnimeDealer(dealerId, faceTextures) {
  const type = DEALER_TYPES.includes(dealerId) ? dealerId : 'miku';
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const skinMat = makeMat(0xffe7d9, 0.62, 0.02);

  // Palette per dealer
  let hairHex = 0x39c5bb;
  let outfitMainHex = 0xffffff;
  let outfitSubHex = 0x262c3d;
  let accentHex = 0x39c5bb;
  if (type === 'sakura') {
    hairHex = 0xf7a1bf;
    outfitMainHex = 0xd93855;
    outfitSubHex = 0xffc6d9;
    accentHex = 0xeec15c;
  } else if (type === 'yuki') {
    hairHex = 0xe6ecf5;
    outfitMainHex = 0x253252;
    outfitSubHex = 0xffffff;
    accentHex = 0xd94356;
  }

  const hairMat = makeMat(hairHex, 0.46, 0.08);
  const outfitMainMat = makeMat(outfitMainHex, 0.56, 0.04);
  const outfitSubMat = makeMat(outfitSubHex, 0.52, 0.06);
  const accentMat = makeMat(accentHex, 0.35, 0.25);

  // Lower dress / skirt
  const skirtGeo = new THREE.CylinderGeometry(0.32, 0.72, 1.05, 28);
  const skirt = new THREE.Mesh(skirtGeo, type === 'miku' ? outfitSubMat : outfitMainMat);
  skirt.position.y = 0.54;
  skirt.castShadow = true;
  bodyGroup.add(skirt);

  // Upper torso
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.62, 22), outfitMainMat);
  torso.position.y = 1.24;
  torso.castShadow = true;
  bodyGroup.add(torso);

  // Outfit-specific details
  if (type === 'miku') {
    // Cyan tie + skirt hem trim
    const tie = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.34, 6), accentMat);
    tie.rotation.x = Math.PI;
    tie.position.set(0, 1.28, 0.32);
    bodyGroup.add(tie);

    const trim = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.032, 10, 32), accentMat);
    trim.rotation.x = Math.PI / 2;
    trim.position.y = 0.08;
    bodyGroup.add(trim);
  } else if (type === 'sakura') {
    // Gold obi sash + kimono pink collar
    const obi = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.38, 0.24, 24), accentMat);
    obi.position.y = 1.02;
    bodyGroup.add(obi);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.05, 10, 20), outfitSubMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 1.52;
    bodyGroup.add(collar);
  } else {
    // Yuki white maid apron + collar ribbon
    const apron = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.62, 0.88, 20, 1, false, -0.9, 1.8), outfitSubMat);
    apron.position.set(0, 0.58, 0.04);
    bodyGroup.add(apron);

    const bib = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.42, 0.08), outfitSubMat);
    bib.position.set(0, 1.28, 0.3);
    bodyGroup.add(bib);

    const bow = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 12), accentMat);
    bow.scale.set(1.5, 0.8, 0.7);
    bow.position.set(0, 1.48, 0.34);
    bodyGroup.add(bow);
  }

  // Articulated arms (pivoted at shoulders)
  const makeArm = (side) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.36, 1.44, 0.04);

    const sleeveGeo = type === 'sakura'
      ? new THREE.ConeGeometry(0.2, 0.48, 14)
      : new THREE.CapsuleGeometry(0.095, 0.32, 8, 12);
    const sleeve = new THREE.Mesh(sleeveGeo, type === 'sakura' ? outfitSubMat : outfitMainMat);
    sleeve.position.set(side * 0.08, -0.2, 0.06);
    sleeve.rotation.z = side * 0.28;
    pivot.add(sleeve);

    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 12), skinMat);
    hand.position.set(side * 0.16, -0.44, 0.14);
    pivot.add(hand);

    bodyGroup.add(pivot);
    return pivot;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);

  // Neck
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.16, 14), skinMat);
  neck.position.y = 1.6;
  bodyGroup.add(neck);

  // Head group with anime CanvasTexture face
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 2.02, 0);
  bodyGroup.add(headGroup);

  const faceTex = faceTextures[type] || faceTextures.miku;
  const headMat = new THREE.MeshStandardMaterial({
    map: faceTex,
    roughness: 0.58,
    metalness: 0.02
  });
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.45, 28, 24), headMat);
  // Rotate sphere so UV u=0.5 faces +Z (front towards table)
  head.rotation.y = -Math.PI / 2;
  head.castShadow = true;
  headGroup.add(head);

  // Hair cap (back & crown)
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.485, 26, 22, 0, Math.PI * 2, 0, Math.PI * 0.62),
    hairMat
  );
  hairCap.position.set(0, 0.04, -0.04);
  hairCap.rotation.x = -0.26;
  hairCap.castShadow = true;
  headGroup.add(hairCap);

  // Cute anime front bangs (5 sculpted strands)
  for (let i = -2; i <= 2; i++) {
    const bang = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.28, 10), hairMat);
    bang.rotation.x = Math.PI + 0.18;
    bang.rotation.z = i * 0.08;
    bang.position.set(i * 0.13, 0.25 - Math.abs(i) * 0.02, 0.42 - Math.abs(i) * 0.04);
    headGroup.add(bang);
  }

  // Side face-framing hair locks
  for (const s of [-1, 1]) {
    const lock = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.36, 8, 12), hairMat);
    lock.position.set(s * 0.41, -0.06, 0.16);
    lock.rotation.z = -s * 0.1;
    headGroup.add(lock);
  }

  // Secondary hair accessories & swaying hair parts
  const swayParts = [];

  if (type === 'miku') {
    const tieMat = makeMat(0x1f222e, 0.35, 0.2);
    const magentaMat = makeMat(0xf24b88, 0.4);
    for (const s of [-1, 1]) {
      const twinPivot = new THREE.Group();
      twinPivot.position.set(s * 0.48, 0.22, -0.06);

      // Hair tie cube
      const hairTie = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.14), tieMat);
      twinPivot.add(hairTie);
      const tieStripe = new THREE.Mesh(new THREE.BoxGeometry(0.155, 0.04, 0.155), magentaMat);
      twinPivot.add(tieStripe);

      // Long iconic twin-tail
      const upperTail = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.56, 10, 14), hairMat);
      upperTail.position.set(s * 0.22, -0.34, -0.08);
      upperTail.rotation.z = s * 0.34;
      upperTail.castShadow = true;
      twinPivot.add(upperTail);

      const lowerTail = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.68, 12), hairMat);
      lowerTail.rotation.x = Math.PI;
      lowerTail.position.set(s * 0.36, -0.88, -0.14);
      lowerTail.rotation.z = s * 0.18;
      twinPivot.add(lowerTail);

      headGroup.add(twinPivot);
      swayParts.push({ node: twinPivot, side: s, baseZ: 0 });
    }
  } else if (type === 'sakura') {
    // Long back flowing hair
    const backHair = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 0.72, 12, 18), hairMat);
    backHair.position.set(0, -0.38, -0.26);
    backHair.scale.set(1.15, 1, 0.55);
    headGroup.add(backHair);
    swayParts.push({ node: backHair, side: 1, baseZ: 0 });

    // Crimson & gold sakura hairpin
    const pinGroup = new THREE.Group();
    pinGroup.position.set(-0.38, 0.28, 0.18);
    const petalMat = makeMat(0xff4d79, 0.4);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 10), petalMat);
      p.position.set(Math.cos(a) * 0.08, Math.sin(a) * 0.08, 0);
      pinGroup.add(p);
    }
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 10), accentMat);
    center.position.z = 0.03;
    pinGroup.add(center);
    headGroup.add(pinGroup);
  } else {
    // Yuki: long silver back hair + adorable cat ears + lace maid headband
    const backHair = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.68, 12, 18), hairMat);
    backHair.position.set(0, -0.36, -0.25);
    backHair.scale.set(1.12, 1, 0.55);
    headGroup.add(backHair);
    swayParts.push({ node: backHair, side: 1, baseZ: 0 });

    const earInnerMat = makeMat(0xf7a4b8, 0.55);
    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.3, 10), hairMat);
      ear.position.set(s * 0.28, 0.48, 0.02);
      ear.rotation.z = -s * 0.26;
      headGroup.add(ear);

      const earIn = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.18, 8), earInnerMat);
      earIn.position.set(s * 0.28, 0.46, 0.08);
      earIn.rotation.z = -s * 0.26;
      headGroup.add(earIn);
    }

    // White lace headband
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.045, 10, 28, Math.PI), outfitSubMat);
    band.position.set(0, 0.1, 0.08);
    band.rotation.z = 0;
    headGroup.add(band);
  }

  return {
    type,
    root,
    bodyGroup,
    headGroup,
    leftArm,
    rightArm,
    swayParts
  };
}

// ------------------------------------------------------------------ main controller
function createSceneController() {
  let initialized = false;
  let container = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let rafId = null;
  let resizeObserver = null;
  let onWindowResize = null;
  let clock = null;

  // Shared resources & caches
  let feltTex = null;
  let cardBackTex = null;
  let starTex = null;
  let dealerBtnTex = null;
  const cardFaceCache = new Map();
  let dealerFaceTextures = null;
  let chipMatBank = null;
  let cardGeo = null;
  let cardEdgeMat = null;
  let cardBackMat = null;
  let chipGeo = null;

  // Scene groups
  let tableGroup = null;
  let dealerObj = null;
  let currentDealerId = 'miku';
  let dealerPopTimer = 0;
  let dealerWaveTimer = 0;
  let dealerCheerTimer = 0;

  let seatsGroup = null;
  let cardsGroup = null;
  let boardGroup = null;
  let potGroup = null;
  let fxGroup = null;
  let dealerButtonMesh = null;
  let ambientMotes = null;

  // Dynamic entities
  const seatRecords = new Map(); // seatIndex -> { avatarObj, avatarType, pos, lookAngle, holeCardsGroup, leanTimer, celebrateTimer, folded, isActing }
  const boardCardMeshes = []; // up to 5 { mesh, code, flipProgress, flipActive, ringMesh }
  const flyingCards = []; // { mesh, p0, p1, p2, elapsed, delay, duration, onComplete }
  const flyingChips = []; // { mesh, p0, p1, p2, elapsed, delay, duration }
  const particles = []; // { sprite, vel, life, maxLife, baseScale }

  // Previous state for diffing animations
  let prevSnapshot = null;

  // ---------------------------------------------------------------- helpers
  function getCardFaceMat(code) {
    let tex = cardFaceCache.get(code);
    if (!tex) {
      tex = createCardFaceTexture(code);
      cardFaceCache.set(code, tex);
    }
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.36,
      metalness: 0.04
    });
  }

  function createCardMesh(code, faceUp) {
    const faceMat = code ? getCardFaceMat(code) : cardBackMat;
    // BoxGeometry material order: +x, -x, +y (top), -y (bottom), +z, -z
    const mats = [cardEdgeMat, cardEdgeMat, faceMat, cardBackMat, cardEdgeMat, cardEdgeMat];
    const mesh = new THREE.Mesh(cardGeo, mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.rotation.z = faceUp ? 0 : Math.PI;
    return mesh;
  }

  function initChipMaterials() {
    const defs = [
      { value: 1000, main: '#e8b943', accent: '#fff4cf', side: 0xc99824 },
      { value: 500, main: '#2ea87e', accent: '#e8fff6', side: 0x1e805e },
      { value: 100, main: '#4697e8', accent: '#eaf6ff', side: 0x2c74bf },
      { value: 25, main: '#e85b7c', accent: '#ffeaf0', side: 0xc23c5b },
      { value: 10, main: '#f2ece4', accent: '#d9485b', side: 0xd6cec3 }
    ];
    chipMatBank = defs.map((d) => {
      const topTex = createChipTopTexture(d.main, d.accent);
      return {
        value: d.value,
        mats: [
          makeMat(d.side, 0.38, 0.18),
          new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.35, metalness: 0.15 }),
          new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.35, metalness: 0.15 })
        ]
      };
    });
  }

  function createChipMesh(denomIndex = 1) {
    const entry = chipMatBank[denomIndex % chipMatBank.length];
    const mesh = new THREE.Mesh(chipGeo, entry.mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  function spawnSparkles(origin, count = 18, colorHex = 0xffe28a, speed = 2.6) {
    if (!fxGroup || !starTex) return;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: starTex,
        color: colorHex,
        transparent: true,
        opacity: 1,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(origin);
      const a = Math.random() * Math.PI * 2;
      const r = 0.35 + Math.random() * 0.85;
      const vel = new THREE.Vector3(
        Math.cos(a) * r * speed,
        1.4 + Math.random() * 2.2,
        Math.sin(a) * r * speed
      );
      const baseScale = 0.22 + Math.random() * 0.24;
      sprite.scale.setScalar(baseScale);
      fxGroup.add(sprite);
      particles.push({
        sprite,
        vel,
        life: 0,
        maxLife: 0.9 + Math.random() * 0.7,
        baseScale
      });
    }
  }

  function launchFlyingCard(startPos, endPos, delay, onComplete) {
    const mesh = createCardMesh(null, false);
    mesh.position.copy(startPos);
    mesh.scale.setScalar(0.75);
    fxGroup.add(mesh);

    const mid = startPos.clone().lerp(endPos, 0.5);
    mid.y += 1.45;
    flyingCards.push({
      mesh,
      p0: startPos.clone(),
      p1: mid,
      p2: endPos.clone(),
      elapsed: 0,
      delay,
      duration: 0.46,
      onComplete
    });
  }

  function launchChipArc(startPos, endPos, count = 4, baseDelay = 0) {
    for (let i = 0; i < count; i++) {
      const mesh = createChipMesh(i % chipMatBank.length);
      mesh.position.copy(startPos);
      mesh.visible = false;
      fxGroup.add(mesh);

      const jitterX = (Math.random() - 0.5) * 0.45;
      const jitterZ = (Math.random() - 0.5) * 0.32;
      const target = endPos.clone().add(new THREE.Vector3(jitterX, 0, jitterZ));
      const mid = startPos.clone().lerp(target, 0.5);
      mid.y += 1.15 + Math.random() * 0.55;

      flyingChips.push({
        mesh,
        p0: startPos.clone(),
        p1: mid,
        p2: target,
        elapsed: 0,
        delay: baseDelay + i * 0.055,
        duration: 0.48
      });
    }
  }

  function rebuildPotChips(potAmount) {
    while (potGroup.children.length > 0) {
      potGroup.remove(potGroup.children[0]);
    }
    const pot = Math.max(0, Math.floor(Number(potAmount) || 0));
    if (pot <= 0) return;

    let remaining = pot;
    const stacks = [];
    for (let i = 0; i < chipMatBank.length; i++) {
      const val = chipMatBank[i].value;
      const cnt = Math.min(12, Math.floor(remaining / val));
      if (cnt > 0) {
        stacks.push({ denomIdx: i, count: cnt });
        remaining -= cnt * val;
      }
    }
    if (stacks.length === 0) {
      stacks.push({ denomIdx: chipMatBank.length - 1, count: 1 });
    }

    const spacing = 0.42;
    const totalW = (stacks.length - 1) * spacing;
    stacks.forEach((st, idx) => {
      const x = -totalW / 2 + idx * spacing;
      const z = 0.85 + (idx % 2 === 0 ? -0.06 : 0.08);
      for (let c = 0; c < st.count; c++) {
        const chip = createChipMesh(st.denomIdx);
        chip.position.set(x, TABLE_TOP_Y + 0.045 + c * 0.052, z);
        potGroup.add(chip);
      }
    });
  }

  function seatAngleToPos(angle, radiusScale = 1.14) {
    return new THREE.Vector3(
      Math.cos(angle) * (TABLE_RX * radiusScale),
      0.02,
      Math.sin(angle) * (TABLE_RZ * radiusScale)
    );
  }

  function seatAngleToCardPos(angle) {
    return new THREE.Vector3(
      Math.cos(angle) * (TABLE_RX * 0.72),
      TABLE_TOP_Y + 0.035,
      Math.sin(angle) * (TABLE_RZ * 0.72)
    );
  }

  function seatAngleToButtonPos(angle) {
    return new THREE.Vector3(
      Math.cos(angle + 0.2) * (TABLE_RX * 0.62),
      TABLE_TOP_Y + 0.04,
      Math.sin(angle + 0.2) * (TABLE_RZ * 0.62)
    );
  }

  function extractWinnerSeats(settlement) {
    if (!settlement || typeof settlement !== 'object') return [];
    const set = new Set();
    if (settlement.payouts && typeof settlement.payouts === 'object') {
      for (const [k, v] of Object.entries(settlement.payouts)) {
        if (Number(v) > 0) set.add(Number(k));
      }
    }
    if (set.size === 0 && Array.isArray(settlement.pots)) {
      for (const pot of settlement.pots) {
        if (pot && Array.isArray(pot.winners)) {
          for (const w of pot.winners) set.add(Number(w));
        }
      }
    }
    if (set.size === 0 && Array.isArray(settlement.winners)) {
      for (const w of settlement.winners) set.add(Number(w));
    }
    return [...set].filter((n) => Number.isFinite(n));
  }

  function setAvatarOpacity(avatarObj, folded) {
    avatarObj.bodyPivot.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m.userData._origColor) {
            m.userData._origColor = m.color.clone();
          }
          if (folded) {
            m.transparent = true;
            m.opacity = 0.52;
            m.color.copy(m.userData._origColor).lerp(new THREE.Color(0x6d6a78), 0.55);
          } else {
            m.opacity = 1;
            m.transparent = false;
            m.color.copy(m.userData._origColor);
          }
        }
      }
    });
  }

  function updateSeatHoleCards(rec, seat, angle) {
    while (rec.holeCardsGroup.children.length > 0) {
      rec.holeCardsGroup.remove(rec.holeCardsGroup.children[0]);
    }
    if (!seat || seat.folded || !seat.hasCards) return;

    const cardPos = seatAngleToCardPos(angle);
    rec.holeCardsGroup.position.copy(cardPos);
    rec.holeCardsGroup.rotation.y = Math.atan2(-cardPos.x, -cardPos.z);

    const revealed = Array.isArray(seat.holeCards) && seat.holeCards.length > 0;
    const count = revealed ? seat.holeCards.length : 2;
    for (let i = 0; i < count; i++) {
      const code = revealed ? seat.holeCards[i] : null;
      const mesh = createCardMesh(code, revealed);
      mesh.scale.setScalar(0.76);
      mesh.position.set((i - (count - 1) / 2) * 0.42, i * 0.008, 0);
      mesh.rotation.y = (i - (count - 1) / 2) * -0.14;
      rec.holeCardsGroup.add(mesh);
    }
  }

  function syncBoardCards(board, isNewHand) {
    const cards = Array.isArray(board) ? board.slice(0, 5) : [];
    if (isNewHand || cards.length < boardCardMeshes.length) {
      while (boardGroup.children.length > 0) {
        boardGroup.remove(boardGroup.children[0]);
      }
      boardCardMeshes.length = 0;
    }

    const spacing = 0.86;
    const startX = -((5 - 1) * spacing) / 2;

    for (let i = 0; i < cards.length; i++) {
      const code = cards[i];
      if (boardCardMeshes[i] && boardCardMeshes[i].code === code) {
        continue;
      }
      if (boardCardMeshes[i]) {
        boardGroup.remove(boardCardMeshes[i].group);
      }

      const cardHolder = new THREE.Group();
      const targetX = startX + i * spacing;
      cardHolder.position.set(targetX, TABLE_TOP_Y + 0.04, -0.34);

      const mesh = createCardMesh(code, false);
      cardHolder.add(mesh);

      // Soft golden landing shimmer ring
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffe494,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.46, 24), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = -0.015;
      cardHolder.add(ring);

      boardGroup.add(cardHolder);
      boardCardMeshes[i] = {
        group: cardHolder,
        mesh,
        ring,
        ringMat,
        code,
        flipProgress: 0,
        flipDelay: (i - (prevSnapshot && prevSnapshot.board ? prevSnapshot.board.length : 0)) * 0.14
      };
      if (boardCardMeshes[i].flipDelay < 0) boardCardMeshes[i].flipDelay = 0;
    }
  }

  function createAmbientMotes() {
    const count = 42;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 18;
      positions[i * 3 + 1] = 0.6 + Math.random() * 6.5;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 14 - 1.5;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      map: starTex,
      color: 0xffd2e6,
      size: 0.24,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const pts = new THREE.Points(geo, mat);
    return pts;
  }

  // ---------------------------------------------------------------- animation loop
  function animate() {
    if (!initialized) return;
    rafId = window.requestAnimationFrame(animate);

    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    // 1. Anime Dealer animations (idle sway + deal wave + cheer clap + pop-in)
    if (dealerObj) {
      if (dealerPopTimer > 0) {
        dealerPopTimer = Math.max(0, dealerPopTimer - dt);
        const s = easeOutBack(1 - dealerPopTimer / 0.45);
        dealerObj.root.scale.setScalar(Math.max(0.01, s));
      } else {
        dealerObj.root.scale.setScalar(1);
      }

      dealerObj.bodyGroup.position.y = Math.sin(t * 2.2) * 0.035;
      dealerObj.headGroup.rotation.z = Math.sin(t * 1.4) * 0.045;
      dealerObj.headGroup.rotation.y = Math.sin(t * 0.9) * 0.08;

      for (const sp of dealerObj.swayParts) {
        sp.node.rotation.z = sp.baseZ + Math.sin(t * 2.1 + sp.side) * 0.07;
      }

      if (dealerCheerTimer > 0) {
        dealerCheerTimer = Math.max(0, dealerCheerTimer - dt);
        const clap = Math.sin(t * 14);
        dealerObj.leftArm.rotation.x = -0.95 + clap * 0.28;
        dealerObj.rightArm.rotation.x = -0.95 - clap * 0.28;
        dealerObj.leftArm.rotation.z = -0.25;
        dealerObj.rightArm.rotation.z = 0.25;
        dealerObj.bodyGroup.position.y = Math.abs(Math.sin(t * 7)) * 0.12;
      } else if (dealerWaveTimer > 0) {
        dealerWaveTimer = Math.max(0, dealerWaveTimer - dt);
        const p = 1 - dealerWaveTimer / 0.85;
        const swing = Math.sin(p * Math.PI * 2);
        dealerObj.rightArm.rotation.x = -0.75 - Math.abs(swing) * 0.35;
        dealerObj.rightArm.rotation.z = 0.2 + swing * 0.45;
        dealerObj.leftArm.rotation.x = -0.25;
        dealerObj.leftArm.rotation.z = 0;
      } else {
        dealerObj.leftArm.rotation.x = -0.18 + Math.sin(t * 1.8) * 0.06;
        dealerObj.rightArm.rotation.x = -0.18 + Math.cos(t * 1.8) * 0.06;
        dealerObj.leftArm.rotation.z = 0.06;
        dealerObj.rightArm.rotation.z = -0.06;
      }
    }

    // 2. Animal Avatars (breathing, acting bounce + golden halo, bet lean, fold bow, winner jump)
    for (const [seatIdx, rec] of seatRecords.entries()) {
      const phase = seatIdx * 1.15;
      const bp = rec.avatarObj.bodyPivot;
      const hg = rec.avatarObj.headGroup;

      // Base gentle breathing
      let yOffset = Math.sin(t * 2.6 + phase) * 0.032;
      let leanX = 0;
      let headPitch = 0;

      if (rec.folded) {
        headPitch = 0.36;
        yOffset = -0.06;
      } else if (rec.celebrateTimer > 0) {
        rec.celebrateTimer = Math.max(0, rec.celebrateTimer - dt);
        yOffset = Math.abs(Math.sin(t * 9.5 + phase)) * 0.38;
        hg.rotation.z = Math.sin(t * 11) * 0.14;
      } else {
        hg.rotation.z = Math.sin(t * 1.6 + phase) * 0.04;
        if (rec.isActing) {
          yOffset = Math.abs(Math.sin(t * 5.2)) * 0.16;
        }
      }

      if (rec.leanTimer > 0) {
        rec.leanTimer = Math.max(0, rec.leanTimer - dt);
        leanX = Math.sin((rec.leanTimer / 0.65) * Math.PI) * 0.32;
      }

      bp.position.y = yOffset;
      bp.rotation.x = leanX;
      hg.rotation.x = THREE.MathUtils.lerp(hg.rotation.x, headPitch, dt * 8);

      // Golden halo under acting seat
      const targetHaloOpacity = rec.isActing && !rec.folded ? 0.65 + Math.sin(t * 5.5) * 0.22 : 0;
      rec.avatarObj.haloMat.opacity = THREE.MathUtils.lerp(rec.avatarObj.haloMat.opacity, targetHaloOpacity, dt * 8);
      if (rec.isActing) {
        const s = 1.0 + Math.sin(t * 4.5) * 0.08;
        rec.avatarObj.halo.scale.setScalar(s);
      }
    }

    // 3. Board cards flip & shimmer landing
    for (const item of boardCardMeshes) {
      if (!item || item.flipProgress >= 1) continue;
      if (item.flipDelay > 0) {
        item.flipDelay -= dt;
        continue;
      }
      item.flipProgress = Math.min(1, item.flipProgress + dt * 2.15);
      const p = easeOutCubic(item.flipProgress);
      item.mesh.rotation.z = Math.PI * (1 - p);
      item.mesh.position.y = Math.sin(p * Math.PI) * 0.42;

      if (item.flipProgress > 0.65) {
        const rp = (item.flipProgress - 0.65) / 0.35;
        item.ringMat.opacity = Math.sin(rp * Math.PI) * 0.72;
        item.ring.scale.setScalar(1 + rp * 0.75);
      }
      if (item.flipProgress >= 1) {
        item.mesh.rotation.z = 0;
        item.mesh.position.y = 0;
        item.ringMat.opacity = 0;
      }
    }

    // 4. Flying dealt cards along parabolic Bezier curves
    for (let i = flyingCards.length - 1; i >= 0; i--) {
      const fc = flyingCards[i];
      if (fc.delay > 0) {
        fc.delay -= dt;
        fc.mesh.visible = false;
        continue;
      }
      fc.mesh.visible = true;
      fc.elapsed += dt;
      const u = easeInOutQuad(fc.elapsed / fc.duration);
      const inv = 1 - u;
      fc.mesh.position.set(
        inv * inv * fc.p0.x + 2 * inv * u * fc.p1.x + u * u * fc.p2.x,
        inv * inv * fc.p0.y + 2 * inv * u * fc.p1.y + u * u * fc.p2.y,
        inv * inv * fc.p0.z + 2 * inv * u * fc.p1.z + u * u * fc.p2.z
      );
      fc.mesh.rotation.y = u * Math.PI * 2;
      if (fc.elapsed >= fc.duration) {
        fxGroup.remove(fc.mesh);
        if (typeof fc.onComplete === 'function') fc.onComplete();
        flyingCards.splice(i, 1);
      }
    }

    // 5. Flying betting & payout chips
    for (let i = flyingChips.length - 1; i >= 0; i--) {
      const ch = flyingChips[i];
      if (ch.delay > 0) {
        ch.delay -= dt;
        continue;
      }
      ch.mesh.visible = true;
      ch.elapsed += dt;
      const u = easeOutCubic(ch.elapsed / ch.duration);
      const inv = 1 - u;
      ch.mesh.position.set(
        inv * inv * ch.p0.x + 2 * inv * u * ch.p1.x + u * u * ch.p2.x,
        inv * inv * ch.p0.y + 2 * inv * u * ch.p1.y + u * u * ch.p2.y,
        inv * inv * ch.p0.z + 2 * inv * u * ch.p1.z + u * u * ch.p2.z
      );
      ch.mesh.rotation.x = u * Math.PI * 3;
      if (ch.elapsed >= ch.duration) {
        fxGroup.remove(ch.mesh);
        flyingChips.splice(i, 1);
      }
    }

    // 6. Starburst particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const pt = particles[i];
      pt.life += dt;
      const u = pt.life / pt.maxLife;
      if (u >= 1) {
        fxGroup.remove(pt.sprite);
        pt.sprite.material.dispose();
        particles.splice(i, 1);
        continue;
      }
      pt.vel.y -= 3.8 * dt;
      pt.sprite.position.addScaledVector(pt.vel, dt);
      pt.sprite.material.opacity = 1 - u;
      pt.sprite.scale.setScalar(pt.baseScale * (1 - u * 0.45));
    }

    // 7. Gentle drifting ambient motes
    if (ambientMotes) {
      ambientMotes.rotation.y = t * 0.035;
      ambientMotes.position.y = Math.sin(t * 0.45) * 0.18;
    }

    renderer.render(scene, camera);
  }

  // ---------------------------------------------------------------- public API
  function init(containerEl) {
    if (!containerEl || typeof containerEl.appendChild !== 'function') {
      return { ok: false, webgl: false };
    }
    if (initialized && container === containerEl) {
      resize();
      return { ok: true, webgl: true };
    }
    if (initialized) {
      dispose();
    }

    // Graceful WebGL capability check
    let testRenderer = null;
    try {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
      if (!gl) {
        return { ok: false, webgl: false };
      }
      testRenderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance'
      });
    } catch (_err) {
      return { ok: false, webgl: false };
    }

    container = containerEl;
    renderer = testRenderer;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1f1726);
    scene.fog = new THREE.FogExp2(0x1f1726, 0.022);

    const w = Math.max(container.clientWidth || 960, 1);
    const h = Math.max(container.clientHeight || 540, 1);
    camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 80);
    // ~42° golden tabletop俯视视角
    camera.position.set(0, 9.7, 10.7);
    camera.lookAt(0, 0.38, -0.35);
    renderer.setSize(w, h, false);

    // Warm Mahjong-Soul kawaii lighting rig
    const hemi = new THREE.HemisphereLight(0xfff4e6, 0x3b2640, 0.96);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff0d6, 1.38);
    keyLight.position.set(4.5, 13.5, 7.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 30;
    keyLight.shadow.camera.left = -9;
    keyLight.shadow.camera.right = 9;
    keyLight.shadow.camera.top = 9;
    keyLight.shadow.camera.bottom = -9;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const sakuraRim = new THREE.PointLight(0xffb5d8, 0.85, 22);
    sakuraRim.position.set(-4.5, 5.2, -6.5);
    scene.add(sakuraRim);

    const goldOverhead = new THREE.PointLight(0xffe09c, 0.65, 18);
    goldOverhead.position.set(0, 5.8, 0.6);
    scene.add(goldOverhead);

    // Procedural shared textures & geometries
    feltTex = createFeltTexture();
    cardBackTex = createCardBackTexture();
    starTex = createStarParticleTexture();
    dealerBtnTex = createDealerButtonTexture();
    dealerFaceTextures = {
      miku: createDealerFaceTexture('#39c5bb', 'rgba(255, 148, 178, 0.55)'),
      sakura: createDealerFaceTexture('#f26b98', 'rgba(255, 132, 168, 0.62)'),
      yuki: createDealerFaceTexture('#5588e8', 'rgba(255, 155, 182, 0.52)')
    };

    cardGeo = new THREE.BoxGeometry(0.68, 0.018, 0.96);
    cardEdgeMat = makeMat(0xf7efe2, 0.6);
    cardBackMat = new THREE.MeshStandardMaterial({
      map: cardBackTex,
      roughness: 0.42,
      metalness: 0.08
    });
    chipGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.048, 20);
    initChipMaterials();

    // Build table & scene layers
    tableGroup = createOvalTable(feltTex);
    scene.add(tableGroup);

    seatsGroup = new THREE.Group();
    cardsGroup = new THREE.Group();
    boardGroup = new THREE.Group();
    potGroup = new THREE.Group();
    fxGroup = new THREE.Group();
    scene.add(seatsGroup, cardsGroup, boardGroup, potGroup, fxGroup);

    // Dealer button puck
    dealerButtonMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.06, 24),
      [
        makeMat(0xe5b74d, 0.28, 0.72),
        new THREE.MeshStandardMaterial({ map: dealerBtnTex, roughness: 0.35 }),
        makeMat(0xfff9ea, 0.4)
      ]
    );
    dealerButtonMesh.visible = false;
    dealerButtonMesh.castShadow = true;
    scene.add(dealerButtonMesh);

    ambientMotes = createAmbientMotes();
    scene.add(ambientMotes);

    // Default anime dealer
    setDealer(currentDealerId);

    // Responsive resize handling
    onWindowResize = () => resize();
    window.addEventListener('resize', onWindowResize);
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(container);
    }

    clock = new THREE.Clock();
    initialized = true;
    animate();

    return { ok: true, webgl: true };
  }

  function setDealer(dealerId) {
    const nextId = DEALER_TYPES.includes(dealerId) ? dealerId : 'miku';
    currentDealerId = nextId;
    if (!scene || !dealerFaceTextures) return;

    if (dealerObj && dealerObj.root) {
      scene.remove(dealerObj.root);
      dealerObj.root.traverse((obj) => {
        if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (typeof m.dispose === 'function') m.dispose();
          }
        }
      });
    }
    dealerObj = createAnimeDealer(nextId, dealerFaceTextures);
    dealerObj.root.position.copy(DEALER_POS);
    scene.add(dealerObj.root);
    dealerPopTimer = 0.45;
    spawnSparkles(DEALER_POS.clone().add(new THREE.Vector3(0, 1.8, 0.3)), 14, 0xffcbe2, 2.0);
  }

  function syncView(view) {
    if (!initialized || !view || typeof view !== 'object') return;

    if (view.dealerAvatar && view.dealerAvatar !== currentDealerId) {
      setDealer(view.dealerAvatar);
    }

    const rawSeats = Array.isArray(view.seats) ? view.seats.filter(Boolean) : [];
    const viewerSeat = Number.isFinite(view.viewerSeat) ? view.viewerSeat : (rawSeats[0] ? rawSeats[0].seatIndex : 0);

    // Order occupied seats starting from viewerSeat clockwise so viewer is always at bottom center
    const sorted = [...rawSeats].sort((a, b) => a.seatIndex - b.seatIndex);
    const viewerPos = sorted.findIndex((s) => s.seatIndex === viewerSeat);
    const ordered = viewerPos >= 0
      ? [...sorted.slice(viewerPos), ...sorted.slice(0, viewerPos)]
      : sorted;

    const count = Math.max(2, Math.min(8, ordered.length || 2));
    const angles = SEAT_ANGLE_TEMPLATES[count] || SEAT_ANGLE_TEMPLATES[8];

    const isNewHand = !!(
      view.handId &&
      view.phase !== 'waiting' &&
      (!prevSnapshot || prevSnapshot.handId !== view.handId)
    );
    const prevBoardLen = prevSnapshot && Array.isArray(prevSnapshot.board) ? prevSnapshot.board.length : 0;
    const curBoardLen = Array.isArray(view.board) ? view.board.length : 0;
    const boardAdvanced = !isNewHand && curBoardLen > prevBoardLen;

    const activeSeatIds = new Set(ordered.map((s) => s.seatIndex));

    // Remove vacated seats
    for (const [seatIdx, rec] of seatRecords.entries()) {
      if (!activeSeatIds.has(seatIdx)) {
        seatsGroup.remove(rec.avatarObj.root);
        cardsGroup.remove(rec.holeCardsGroup);
        seatRecords.delete(seatIdx);
      }
    }

    const potCenter = new THREE.Vector3(0, TABLE_TOP_Y + 0.12, 0.85);
    const dealerHandOrigin = DEALER_POS.clone().add(new THREE.Vector3(0, 1.35, 0.45));

    // Sync each occupied seat
    ordered.forEach((seat, idx) => {
      const angle = angles[idx] !== undefined ? angles[idx] : (Math.PI * 0.5 + (idx / count) * Math.PI * 2);
      const avatarType = AVATAR_TYPES.includes(seat.avatar)
        ? seat.avatar
        : AVATAR_TYPES[seat.seatIndex % AVATAR_TYPES.length];

      let rec = seatRecords.get(seat.seatIndex);
      if (!rec || rec.avatarType !== avatarType) {
        if (rec) {
          seatsGroup.remove(rec.avatarObj.root);
          cardsGroup.remove(rec.holeCardsGroup);
        }
        const avatarObj = createAnimalAvatar(avatarType);
        const holeCardsGroup = new THREE.Group();
        seatsGroup.add(avatarObj.root);
        cardsGroup.add(holeCardsGroup);
        rec = {
          avatarObj,
          avatarType,
          holeCardsGroup,
          leanTimer: 0,
          celebrateTimer: 0,
          folded: false,
          isActing: false,
          angle
        };
        seatRecords.set(seat.seatIndex, rec);
      }

      rec.angle = angle;
      rec.latestSeat = seat;
      const pos = seatAngleToPos(angle, idx === 0 ? 1.16 : 1.13);
      rec.avatarObj.root.position.copy(pos);
      rec.avatarObj.root.rotation.y = Math.atan2(-pos.x, -pos.z);

      const isActing = view.actingSeat === seat.seatIndex && view.phase !== 'waiting' && view.phase !== 'hand_over';
      rec.isActing = isActing;

      const wasFolded = rec.folded;
      rec.folded = !!seat.folded;
      if (rec.folded !== wasFolded) {
        setAvatarOpacity(rec.avatarObj, rec.folded);
      }

      // Detect betting / raising action -> lean forward + fly chips to pot
      const prevSeat = prevSnapshot && prevSnapshot.seatsByIdx ? prevSnapshot.seatsByIdx.get(seat.seatIndex) : null;
      if (!isNewHand && prevSeat) {
        const prevCommit = Number(prevSeat.totalCommitted ?? prevSeat.streetBet ?? 0);
        const curCommit = Number(seat.totalCommitted ?? seat.streetBet ?? 0);
        const diff = curCommit - prevCommit;
        if (diff > 0) {
          rec.leanTimer = 0.65;
          const chipCount = Math.max(2, Math.min(6, Math.ceil(diff / 40)));
          const chipOrigin = seatAngleToCardPos(angle).add(new THREE.Vector3(0, 0.08, 0));
          launchChipArc(chipOrigin, potCenter, chipCount, 0);
        }
      }

      // Update hole cards (on new hand, fly cards from dealer first!)
      if (isNewHand && seat.hasCards && !seat.folded) {
        while (rec.holeCardsGroup.children.length > 0) {
          rec.holeCardsGroup.remove(rec.holeCardsGroup.children[0]);
        }
        const target = seatAngleToCardPos(angle);
        launchFlyingCard(dealerHandOrigin, target, idx * 0.09, null);
        launchFlyingCard(dealerHandOrigin, target, idx * 0.09 + 0.14, () => {
          if (initialized && seatRecords.get(seat.seatIndex) === rec) {
            updateSeatHoleCards(rec, rec.latestSeat || seat, rec.angle);
          }
        });
      } else {
        updateSeatHoleCards(rec, seat, angle);
      }

      // Position dealer button puck
      if (seat.isButton || view.buttonSeat === seat.seatIndex) {
        dealerButtonMesh.visible = true;
        dealerButtonMesh.position.copy(seatAngleToButtonPos(angle));
      }
    });

    if (isNewHand || boardAdvanced) {
      dealerWaveTimer = 0.85;
    }

    // Sync community cards & pot stacks
    syncBoardCards(view.board, isNewHand);
    rebuildPotChips(view.pot);

    // Settlement celebration: winner jumps + golden starburst + pot chips stream to winners
    const curSettlementKey = view.settlement ? `${view.handId}:${view.settlement.reason || 'end'}` : null;
    const prevSettlementKey = prevSnapshot ? prevSnapshot.settlementKey : null;
    if (curSettlementKey && curSettlementKey !== prevSettlementKey) {
      const winners = extractWinnerSeats(view.settlement);
      if (winners.length > 0) {
        dealerCheerTimer = 2.5;
        winners.forEach((wSeat, wIdx) => {
          const rec = seatRecords.get(wSeat);
          if (!rec) return;
          rec.celebrateTimer = 3.0;
          const seatWorld = rec.avatarObj.root.position.clone().add(new THREE.Vector3(0, 1.35, 0));
          spawnSparkles(seatWorld, 26, 0xffe07a, 3.0);
          const chipTarget = seatAngleToCardPos(rec.angle);
          launchChipArc(potCenter, chipTarget, 6, wIdx * 0.14);
        });
      }
    }

    // Save snapshot for next diff
    const seatsByIdx = new Map();
    for (const s of ordered) {
      seatsByIdx.set(s.seatIndex, {
        streetBet: s.streetBet,
        totalCommitted: s.totalCommitted,
        folded: !!s.folded
      });
    }
    prevSnapshot = {
      handId: view.handId,
      phase: view.phase,
      board: Array.isArray(view.board) ? [...view.board] : [],
      pot: view.pot,
      settlementKey: curSettlementKey,
      seatsByIdx
    };
  }

  function resize() {
    if (!initialized || !container || !renderer || !camera) return;
    const w = Math.max(container.clientWidth || 1, 1);
    const h = Math.max(container.clientHeight || 1, 1);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function dispose() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (onWindowResize) {
      window.removeEventListener('resize', onWindowResize);
      onWindowResize = null;
    }

    if (scene) {
      scene.traverse((obj) => {
        if (obj.geometry && typeof obj.geometry.dispose === 'function') {
          obj.geometry.dispose();
        }
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m.map && typeof m.map.dispose === 'function') m.map.dispose();
            if (typeof m.dispose === 'function') m.dispose();
          }
        }
      });
    }

    for (const tex of cardFaceCache.values()) {
      tex.dispose();
    }
    cardFaceCache.clear();

    if (feltTex) { feltTex.dispose(); feltTex = null; }
    if (cardBackTex) { cardBackTex.dispose(); cardBackTex = null; }
    if (starTex) { starTex.dispose(); starTex = null; }
    if (dealerBtnTex) { dealerBtnTex.dispose(); dealerBtnTex = null; }
    if (dealerFaceTextures) {
      Object.values(dealerFaceTextures).forEach((t) => t.dispose());
      dealerFaceTextures = null;
    }

    if (renderer) {
      renderer.dispose();
      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      renderer = null;
    }

    seatRecords.clear();
    boardCardMeshes.length = 0;
    flyingCards.length = 0;
    flyingChips.length = 0;
    particles.length = 0;
    prevSnapshot = null;
    dealerObj = null;
    scene = null;
    camera = null;
    container = null;
    initialized = false;
  }

  return {
    init,
    syncView,
    setDealer,
    resize,
    dispose
  };
}

if (typeof window !== 'undefined') {
  window.HoldLab3D = createSceneController();
}

export default createSceneController;
