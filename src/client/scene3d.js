import * as THREE from './vendor/three.module.js';

/**
 * HoldLab v0.6 — 3D Table, Animal Avatars, Anime Dealers & Animation Engine
 * Exposes window.HoldLab3D = { init, syncView, setDealer, resize, dispose, getAnchors }
 * Strictly CSP-compliant: zero external URLs, all textures generated procedurally via offscreen Canvas.
 */

const AVATAR_TYPES = ['bear', 'shark', 'lion', 'shiba', 'fox', 'rabbit'];
const DEALER_TYPES = ['miku', 'sakura', 'yuki'];

const SUIT_META = {
  s: { symbol: '♠', color: '#111827' },
  h: { symbol: '♥', color: '#d62828' },
  d: { symbol: '♦', color: '#d62828' },
  c: { symbol: '♣', color: '#111827' }
};

// Balanced clockwise seat angles (in radians on XZ plane, +Z = bottom/camera, -Z = top/dealer).
// Seat 0 in this layout is always the local viewer at bottom (+PI/2).
// Opponents fill sides and upper-sides while leaving a clean gap around -PI/2 for the anime dealer.
const SEAT_ANGLE_TEMPLATES = {
  2: [Math.PI * 0.5, -Math.PI * 0.72],
  3: [Math.PI * 0.5, Math.PI * 0.96, Math.PI * 0.04],
  4: [Math.PI * 0.5, Math.PI * 0.92, -Math.PI * 0.72, -Math.PI * 0.28],
  5: [Math.PI * 0.5, Math.PI * 0.88, -Math.PI * 0.78, -Math.PI * 0.22, Math.PI * 0.12],
  6: [Math.PI * 0.5, Math.PI * 0.82, Math.PI * 1.08, -Math.PI * 0.72, -Math.PI * 0.28, Math.PI * 0.18],
  7: [Math.PI * 0.5, Math.PI * 0.78, Math.PI * 1.0, -Math.PI * 0.76, -Math.PI * 0.24, 0.0, Math.PI * 0.22],
  8: [Math.PI * 0.5, Math.PI * 0.74, Math.PI * 0.94, -Math.PI * 0.83, -Math.PI * 0.66, -Math.PI * 0.34, -Math.PI * 0.17, Math.PI * 0.26]
};

const TABLE_RX = 5.2;
const TABLE_RZ = 3.9;
const TABLE_OUTER_RX = TABLE_RX + 0.48;
const TABLE_OUTER_RZ = TABLE_RZ + 0.48;
const CHAIR_CLEARANCE = 1.24;
const SEAT_CUSHION_TOP_Y = 0.62;
const AVATAR_SCALE = 0.9;
const TABLE_TOP_Y = 0.88;
const BOARD_TILT_RAD = THREE.MathUtils.degToRad(13.5);
const BOARD_Z = TABLE_RZ * 0.08;
const BOARD_SPACING = 0.98;
const BOARD_CARD_WIDTH = 0.86;
const BOARD_CARD_DEPTH = 1.22;
const BOARD_Y = TABLE_TOP_Y + 0.022 + Math.sin(BOARD_TILT_RAD) * (BOARD_CARD_DEPTH * 0.5);
const DEALER_POT_POS = new THREE.Vector3(0, TABLE_TOP_Y, -TABLE_RZ * 0.59);
const DEALER_POS = new THREE.Vector3(0, 0, -(TABLE_OUTER_RZ + 1.02));
const DEALER_SPEECH_POS = new THREE.Vector3(0, 3.65, DEALER_POS.z);
const DEAL_ORIGIN = new THREE.Vector3(0, 1.48, DEALER_POS.z + 1.22);
const DEAL_DURATION = 0.24;
const DEAL_STAGGER = 0.14;
const TAU = Math.PI * 2;
const BET_CHIP_SCALE = 0.69;
const STACK_CHIP_SCALE = 0.68;
const DEALER_CHEER_DURATION = 3.4;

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

// ------------------------------------------------------------------ procedural textures
function createFeltTexture() {
  return paintedTexture(1024, Math.round(1024 * TABLE_RZ / TABLE_RX), (ctx, width, height) => {
    const cx = width / 2;
    const cy = height / 2;
    const grad = ctx.createRadialGradient(cx, cy, 60, cx, cy, width * 0.55);
    grad.addColorStop(0, '#15765b');
    grad.addColorStop(0.65, '#0e5741');
    grad.addColorStop(1, '#073227');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    for (let x = 0; x < width; x += 3) {
      ctx.fillStyle = x % 2 ? '#dbc99b0d' : '#02181422';
      ctx.fillRect(x, 0, 1, height);
    }
    for (let y = 0; y < height; y += 3) {
      ctx.fillStyle = y % 2 ? '#f8dfb019' : '#02181428';
      ctx.fillRect(0, y, width, 1);
    }

    for (const [inset, color, lineWidth] of [[0, '#e6c58f9e', 2], [9, '#e6c58f52', 1]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.ellipse(cx, cy, cx * 0.79 - inset, cy * 0.79 - inset, 0, 0, TAU);
      ctx.stroke();
    }

    const potY = cy * (1 + DEALER_POT_POS.z / TABLE_RZ);
    ctx.strokeStyle = '#e6c58f86';
    ctx.strokeRect(cx - 114, potY - 39, 228, 78);
    ctx.beginPath();
    ctx.moveTo(cx - 70, potY + 22);
    ctx.lineTo(cx + 70, potY + 22);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 240, 200, 0.11)';
    ctx.font = '600 26px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText("NO LIMIT HOLD'EM", cx, cy - height * 0.02);

    const crestY = cy + height * 0.195;
    for (const radius of [72, 83]) {
      ctx.beginPath();
      ctx.ellipse(cx, crestY, radius * 1.65, radius * 0.6, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.fillStyle = '#e6c58fa0';
    ctx.font = 'small-caps 22px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('HoldLab', cx, crestY);
    for (let i = 0; i < 12; i++) {
      const a = TAU * i / 12;
      ctx.fillRect(cx + 128 * Math.cos(a) - 1.5, crestY + 46 * Math.sin(a) - 1.5, 3, 3);
    }
  });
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
  const code = typeof cardCode === 'string' ? cardCode : '?s';
  const rawRank = code.slice(0, -1).toUpperCase() || '?';
  const suitKey = code.slice(-1).toLowerCase();
  const rank = rawRank === 'T' ? '10' : rawRank;
  const meta = SUIT_META[suitKey] || SUIT_META.s;

  const tex = paintedTexture(512, 720, (ctx, width, height) => {
    const paper = ctx.createLinearGradient(0, 0, width, height);
    paper.addColorStop(0, '#ffffff');
    paper.addColorStop(1, '#f8fafc');
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = '#c8ac76';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(9, 9, width - 18, height - 18, 27);
    ctx.stroke();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(19, 19, width - 38, height - 38, 20);
    ctx.stroke();

    ctx.fillStyle = meta.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '250px "Segoe UI Symbol", Arial, sans-serif';
    ctx.fillText(meta.symbol, width / 2, height / 2);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (let corner = 0; corner < 2; corner++) {
      ctx.font = 'bold 116px "Segoe UI", Arial, sans-serif';
      ctx.fillText(rank, 39, 131);
      ctx.font = '86px "Segoe UI Symbol", Arial, sans-serif';
      ctx.fillText(meta.symbol, 42, 218);
      ctx.translate(width, height);
      ctx.rotate(Math.PI);
    }
  });
  tex.anisotropy = 8;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function createBoardShadowTexture() {
  return paintedTexture(128, 176, (ctx, width, height) => {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
    ctx.shadowBlur = 12;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.beginPath();
    ctx.roundRect(14, 15, width - 28, height - 30, 16);
    ctx.fill();
  });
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

function paintedTexture(width, height, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function randomSequence(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function placeMesh(parent, geometry, material, x, y, z) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function box(parent, material, x, y, z, w, h, d) {
  return placeMesh(parent, new THREE.BoxGeometry(w, h, d), material, x, y, z);
}

function beam(parent, material, from, to, radius, sides = 8) {
  const direction = new THREE.Vector3().subVectors(to, from);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, direction.length(), sides), material);
  mesh.position.copy(from).lerp(to, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  parent.add(mesh);
  return mesh;
}

function unlit(color, extra = {}) {
  return new THREE.MeshBasicMaterial({ color, ...extra });
}

function createStoneTexture() {
  return paintedTexture(1024, 1024, (ctx, w, h) => {
    const rng = randomSequence(27);
    ctx.fillStyle = '#211719';
    ctx.fillRect(0, 0, w, h);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const x = col * 256;
        const y = row * 256;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 1, y + 1, 254, 254);
        ctx.clip();
        const grad = ctx.createLinearGradient(x, y, x + 256, y + 256);
        grad.addColorStop(0, '#392827');
        grad.addColorStop(0.45 + rng() * 0.35, '#1c161a');
        grad.addColorStop(1, '#46302b');
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, 256, 256);
        for (let j = 0; j < 21; j++) {
          const offset = rng() * 460 - 230;
          const phase = rng() * TAU;
          ctx.strokeStyle = j % 3 ? '#d0a48324' : '#d8b18b55';
          ctx.lineWidth = 0.35 + rng() * 1.65;
          ctx.beginPath();
          for (let u = 0; u <= 256; u += 4) {
            const v = offset + u * 0.86 + Math.sin(u * 0.027 + phase) * 21 + Math.sin(u * 0.113 + phase) * 4;
            if (u) ctx.lineTo(x + u, y + v);
            else ctx.moveTo(x, y + v);
          }
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  });
}

function createWalnutTexture() {
  return paintedTexture(1024, 256, (ctx, w, h) => {
    const rng = randomSequence(226);
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#27110d');
    grad.addColorStop(0.45, '#6b3324');
    grad.addColorStop(1, '#31150f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 320; i++) {
      const y = rng() * h;
      const phase = rng() * TAU;
      ctx.strokeStyle = i % 4 ? '#15080624' : '#d7916035';
      ctx.lineWidth = rng() * 1.7 + 0.2;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const v = y + Math.sin(x / w * TAU + phase) * 8 + Math.sin(x / w * TAU * 5 + phase) * 2.2;
        if (x) ctx.lineTo(x, v);
        else ctx.moveTo(x, v);
      }
      ctx.stroke();
    }
  });
}

function createRoomReflections() {
  const texture = paintedTexture(512, 256, (ctx, w, h) => {
    const base = ctx.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#3d3434');
    base.addColorStop(0.48, '#171b27');
    base.addColorStop(1, '#251a21');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    for (const [x, y, radius, color] of [[125, 53, 83, '#ffdab1'], [330, 83, 44, '#ffd5a1'],
      [402, 119, 60, '#7191b9'], [512, 115, 54, '#879cba'], [0, 115, 54, '#879cba']]) {
      const softbox = ctx.createRadialGradient(x, y, radius * 0.12, x, y, radius);
      softbox.addColorStop(0, color);
      softbox.addColorStop(0.45, color + '80');
      softbox.addColorStop(1, color + '00');
      ctx.fillStyle = softbox;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
  });
  texture.mapping = THREE.EquirectangularReflectionMapping;
  return texture;
}

function createNightSky() {
  return paintedTexture(2048, 1024, (ctx, w, h) => {
    const rng = randomSequence(512);
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#04060f');
    grad.addColorStop(0.38, '#0b1022');
    grad.addColorStop(0.68, '#1b1d33');
    grad.addColorStop(0.88, '#2b2538');
    grad.addColorStop(1, '#141928');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 320; i++) {
      ctx.fillStyle = 'rgba(220,232,255,' + (0.08 + rng() * 0.34) + ')';
      ctx.fillRect(rng() * w, rng() * h * 0.62, 0.7 + rng() * 1.6, 0.7 + rng() * 1.4);
    }
    ctx.save();
    ctx.scale(1, 0.18);
    for (let i = 0; i < 20; i++) {
      const x = rng() * w;
      const y = (0.58 + rng() * 0.36) * h / 0.18;
      const mist = ctx.createRadialGradient(x, y, 4, x, y, 140 + rng() * 280);
      mist.addColorStop(0, '#8d7a9e24');
      mist.addColorStop(1, '#8d7a9e00');
      ctx.fillStyle = mist;
      ctx.fillRect(x - 420, y - 420, 840, 840);
    }
    ctx.restore();
  });
}

const RIVER_WIDTH = 68;
const RIVER_NEAR_Z = -5.2;
const RIVER_FAR_Z = -22;
const WATER_Y = -4.15;

function createRiver(parent) {
  const rng = randomSequence(716);
  const lamps = [
    [-17.2, 215, 1.55], [-14.2, 38, 1.2], [-7.8, 32, 1.75], [-4.0, 152, 1.15],
    [2.6, 38, 1.25], [4.2, 204, 1.2], [6.9, 250, 1.45], [10.2, 38, 1.1],
    [12.6, 332, 1.85], [15.6, 36, 1.15]
  ];
  const ripples = Array.from({ length: 1250 }, () => {
    const lamp = lamps[Math.floor(rng() * lamps.length)];
    return { lamp, d: rng() ** 1.28, spread: rng() * 2 - 1, phase: rng() * TAU, strength: rng() };
  });
  const waterTexture = paintedTexture(1536, 768, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#282c48');
    grad.addColorStop(0.24, '#141e37');
    grad.addColorStop(1, '#060d19');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 2700; i++) {
      const y = rng() * h;
      ctx.fillStyle = i % 4 ? '#57729629' : '#92aec935';
      ctx.fillRect(rng() * w, y, (3 + rng() * 26) * (0.2 + y / h), 1);
    }
    for (const [worldX, hue, width] of lamps) {
      const x = (0.5 + worldX / RIVER_WIDTH) * w;
      ctx.save();
      ctx.translate(x, 0);
      ctx.scale(0.24, 1);
      const radius = h * (0.35 + width * 0.11);
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      glow.addColorStop(0, 'hsla(' + hue + ',80%,61%,0.26)');
      glow.addColorStop(1, 'hsla(' + hue + ',80%,61%,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(-radius, 0, radius * 2, radius);
      ctx.restore();
    }
  });

  const plane = new THREE.PlaneGeometry(RIVER_WIDTH, RIVER_NEAR_Z - RIVER_FAR_Z);
  const middleZ = (RIVER_NEAR_Z + RIVER_FAR_Z) / 2;
  placeMesh(parent, plane, unlit(0xffffff, { map: waterTexture }), 0, WATER_Y, middleZ).rotation.x = -Math.PI / 2;

  const highlights = paintedTexture(1024, 512, () => {});
  const canvas = highlights.image;
  const ctx = canvas.getContext('2d');
  placeMesh(parent, plane, unlit(0xffffff, {
    map: highlights, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }), 0, WATER_Y + 0.012, middleZ).rotation.x = -Math.PI / 2;

  let lastFrame = -Infinity;
  return time => {
    if (time - lastFrame < 1 / 18) return;
    lastFrame = time;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const { lamp, d, spread, phase, strength } of ripples) {
      const [worldX, hue, width] = lamp;
      const y = d * canvas.height;
      const x = (0.5 + (worldX + spread * width * (0.26 + d * 1.75)) / RIVER_WIDTH) * canvas.width;
      const wave = Math.sin(time * (1.3 + d * 1.5) + phase);
      const length = (3 + strength * 11) * (0.4 + d * 1.2);
      const opacity = (0.21 + wave * 0.14) * (1 - d * 0.79) * (0.22 + strength);
      ctx.fillStyle = 'hsla(' + hue + ',88%,64%,' + opacity + ')';
      ctx.fillRect(x + wave * 3 - length / 2, y, length, 1 + 1.5 * d);
    }
    highlights.needsUpdate = true;
  };
}

function facadeTexture(seed, hue, columns, rows) {
  return paintedTexture(256, 512, (ctx, w, h) => {
    const rng = randomSequence(seed);
    ctx.fillStyle = '#0a1427';
    ctx.fillRect(0, 0, w, h);
    const cellX = w / columns;
    const cellY = h / rows;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const light = rng();
        const x = col * cellX;
        const y = row * cellY;
        ctx.fillStyle = light < 0.43 ? '#192c48' :
          'hsl(' + (light > 0.82 ? 42 : hue) + ',68%,' + (16 + light * light * 62) + '%)';
        ctx.fillRect(x + 3, y + 2, cellX - 5, cellY * 0.55);
        ctx.fillStyle = '#7595be35';
        ctx.fillRect(x, y, 1, cellY);
      }
    }
  });
}

function createSkyline(penthouse) {
  const sky = createNightSky();
  placeMesh(penthouse, new THREE.PlaneGeometry(184, 76), unlit(0xffffff, { map: sky }), 0, 16, -78);
  const room = new THREE.Group();
  room.scale.y = 0.52;
  room.position.z = RIVER_FAR_Z + 29;
  room.position.y = WATER_Y + 1.36 * room.scale.y;
  penthouse.add(room);
  const ground = unlit(0x0c1423);
  box(room, ground, 0, -1.67, -34, 89, 0.55, 10);
  box(room, unlit(0xdd9d58), 0, -1.32, -29.05, 86, 0.03, 0.14);
  const shoreLights = new THREE.InstancedMesh(new THREE.BoxGeometry(0.13, 0.075, 0.12), unlit(0xffcc86), 98);
  const transform = new THREE.Matrix4();
  for (let i = 0; i < shoreLights.count; i++) {
    shoreLights.setMatrixAt(i, transform.makeTranslation((i - 49) * 0.69, -1.19, -29.08));
  }
  room.add(shoreLights);

  const cyan = unlit(0x76d6ff);
  const blue = unlit(0x3a82ff);
  const gold = unlit(0xffcb78);
  const amber = unlit(0xf59e42);
  const crimson = unlit(0xff2e76);
  const emerald = unlit(0x46e0a8);
  const iceViolet = unlit(0xd6c8ff);
  const dark = unlit(0x1b2338);
  const base = -1.36;
  const rng = randomSequence(89);
  const facades = [
    unlit(0xd9ecff, { map: facadeTexture(100, 208, 10, 44) }),
    unlit(0xffcedb, { map: facadeTexture(231, 334, 8, 38) }),
    unlit(0xffe9cf, { map: facadeTexture(582, 36, 12, 48) }),
    unlit(0xd2e5f4, { map: facadeTexture(911, 214, 10, 49) })
  ];
  // Background waterfront skyline (denser, finer-grained towers matching Bund reference)
  for (let i = 0; i < 34; i++) {
    const x = (i - 16.5) * 1.45 + rng() * 0.45;
    const z = -34.2 - rng() * 3.8;
    const h = 2.4 + rng() * 4.4;
    const w = 0.72 + rng() * 0.95;
    const d = 0.8 + rng() * 1.4;
    box(room, facades[i % facades.length], x, base + h / 2, z, w, h, d);
    box(room, dark, x, base + h + 0.12, z, w * 0.74, 0.24, d * 0.72);
    if (i % 2 === 0) {
      const accent = [gold, cyan, blue, amber][i % 4];
      box(room, accent, x, base + h - 0.10, z + d / 2 + 0.03, w, 0.05, 0.045);
    }
  }
  // Left Bund-facing blue/gold financial waterfront & right warm/crimson waterfront towers
  for (const [x, z, h, w, fIdx, accent] of [
    [-19.2, -31.0, 4.4, 1.9, 0, blue],
    [-17.2, -30.2, 5.2, 2.2, 0, blue],
    [-14.2, -30.6, 5.8, 1.85, 2, gold],
    [-11.8, -31.2, 4.7, 1.7, 2, amber],
    [10.2, -30.8, 5.3, 1.8, 2, gold],
    [12.6, -30.5, 6.2, 2.2, 1, crimson],
    [15.6, -31.0, 4.9, 1.9, 2, gold],
    [18.2, -31.4, 4.1, 1.8, 0, cyan]
  ]) {
    box(room, facades[fIdx], x, base + h / 2, z, w, h, 1.5);
    box(room, accent, x, base + h, z + 0.77, w * 0.96, 0.08, 0.065);
    if (accent === crimson) {
      // Glowing crimson media panel on right-hand Citigroup-style tower
      box(room, crimson, x, base + h * 0.56, z + 0.78, w * 0.74, h * 0.46, 0.04);
    } else if (accent === blue) {
      box(room, blue, x, base + h * 0.48, z + 0.78, w * 0.78, h * 0.55, 0.04);
    }
  }

  // Oriental Pearl Tower (warm amber-gold matching Bund night photo, center-left)
  const pearl = new THREE.Group();
  pearl.position.set(-7.8, base, -30.0);
  pearl.scale.set(0.42, 1, 0.42);
  room.add(pearl);
  const pearlMetal = unlit(0x8e562e);
  const bloom = paintedTexture(128, 128, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, w * 0.05, w / 2, h / 2, w / 2);
    g.addColorStop(0, '#fff4c8');
    g.addColorStop(0.3, '#ffddacaa');
    g.addColorStop(1, '#ffae7100');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
  const addGlow = (parent, x, y, z, scale, color, opacity) => {
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: bloom, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    glow.position.set(x, y, z);
    glow.scale.setScalar(scale);
    parent.add(glow);
  };
  placeMesh(pearl, new THREE.CylinderGeometry(0.2, 0.31, 8.3, 24), pearlMetal, 0, 4.15, 0);
  for (let i = 0; i < 3; i++) {
    const a = TAU * i / 3 + Math.PI / 2;
    beam(pearl, pearlMetal, new THREE.Vector3(Math.cos(a) * 1.52, 0, Math.sin(a) * 1.52),
      new THREE.Vector3(Math.cos(a) * 0.38, 3.35, Math.sin(a) * 0.38), 0.115);
  }
  for (const [y, r] of [[3.45, 1.05], [7.61, 0.65], [8.98, 0.25]]) {
    const ball = placeMesh(pearl, new THREE.SphereGeometry(r, 32, 20), unlit(0xd96b27), 0, y, 0);
    if (y > 8) ball.scale.y = 1.36;
    for (const latitude of [-0.48, -0.22, 0.03, 0.29, 0.53]) {
      const ring = placeMesh(pearl, new THREE.TorusGeometry(r * Math.sqrt(1 - latitude ** 2), r * 0.027, 6, 40),
        latitude === 0.03 ? gold : amber, 0, y + r * latitude, 0);
      ring.rotation.x = Math.PI / 2;
    }
    addGlow(pearl, 0, y, r * 0.78, r * 3.6, 0xffaa4c, 0.32);
  }
  beam(pearl, gold, new THREE.Vector3(0, 8.23, 0), new THREE.Vector3(0, 10.95, 0), 0.039);
  beam(pearl, amber, new THREE.Vector3(0.22, 4.35, 0.05), new THREE.Vector3(0.21, 7.03, 0.05), 0.024);
  addGlow(pearl, 0, 10.95, 0, 0.68, 0xffe29a, 0.76);

  // Shanghai International Convention Center (low illuminated white facade + twin emerald domes at Pearl's base)
  box(room, unlit(0xf0e6d2, { map: facadeTexture(402, 42, 12, 8) }), -4.6, base + 0.95, -29.8, 3.8, 1.9, 1.1);
  for (const domeX of [-5.85, -3.15]) {
    placeMesh(room, new THREE.SphereGeometry(0.68, 24, 16), unlit(0x289974), domeX, base + 1.15, -29.3);
    addGlow(room, domeX, base + 1.25, -29.0, 1.85, 0x4ae8ac, 0.26);
  }

  // Shanghai World Financial Center (behind/left of Jin Mao, cool cyan trapezoid crown)
  const swfc = new THREE.Group();
  swfc.position.set(4.2, base, -32.8);
  swfc.rotation.y = -0.11;
  swfc.scale.set(0.74, 1.05, 0.74);
  room.add(swfc);
  const swfcFacade = unlit(0xc8deff, { map: facadeTexture(314, 218, 9, 76) });
  const tapered = placeMesh(swfc, new THREE.CylinderGeometry(0.79, 1.44, 8.83, 4, 1, false, Math.PI / 4),
    swfcFacade, 0, 4.415, 0);
  tapered.scale.z = 0.86;
  const crown = new THREE.Shape();
  crown.moveTo(-0.56, 0);
  crown.lineTo(0.56, 0);
  crown.lineTo(0.87, 2.0);
  crown.lineTo(-0.87, 2.0);
  crown.closePath();
  const opening = new THREE.Path();
  opening.moveTo(-0.32, 0.27);
  opening.lineTo(-0.57, 1.58);
  opening.lineTo(0.57, 1.58);
  opening.lineTo(0.32, 0.27);
  opening.closePath();
  crown.holes.push(opening);
  placeMesh(swfc, new THREE.ExtrudeGeometry(crown, { depth: 0.79, bevelEnabled: false }),
    unlit(0x3f6e9c), 0, 8.82, -0.39);
  for (const side of [-1, 1]) {
    beam(swfc, cyan, new THREE.Vector3(side * 0.33, 9.09, 0.42), new THREE.Vector3(side * 0.58, 10.4, 0.42), 0.027);
    beam(swfc, blue, new THREE.Vector3(side * 1.02, 0.2, 0.88), new THREE.Vector3(side * 0.55, 8.82, 0.48), 0.027);
  }
  box(swfc, cyan, 0, 10.42, 0.41, 1.16, 0.045, 0.055);
  box(swfc, blue, 0, 10.78, 0.41, 1.68, 0.051, 0.055);

  // Jin Mao Tower (warm amber-gold stepped pagoda foreground, center-right)
  const jin = new THREE.Group();
  jin.position.set(2.6, base, -30.5);
  jin.rotation.y = -0.15;
  jin.scale.set(0.70, 0.96, 0.70);
  room.add(jin);
  const jinFacade = facades[2];
  for (let i = 0, y = 0; i < 12; i++) {
    const h = i === 0 ? 3.1 : 0.93 - i * 0.054;
    const w = 2.12 * Math.pow(0.863, i);
    box(jin, jinFacade, 0, y + h / 2, 0, w, h, w * 0.76);
    box(jin, i < 2 ? dark : gold, 0, y + h, 0, w * 1.045, 0.06, w * 0.8);
    y += h;
    if (i === 11) {
      beam(jin, gold, new THREE.Vector3(0, y, 0), new THREE.Vector3(0, y + 1.15, 0), 0.043);
      addGlow(jin, 0, y + 0.7, 0.05, 1.05, 0xffc36d, 0.52);
    }
  }

  // Shanghai Tower (tallest of the Lujiazui Trio, on the right with spiraling ice-violet crown)
  const tower = new THREE.Group();
  tower.position.set(6.9, base, -31.4);
  tower.rotation.y = -0.22;
  tower.scale.set(0.74, 1.02, 0.74);
  room.add(tower);
  const towerHeight = 13.8;
  const profile = (u, v, extra = 0) => {
    const angle = u + v * 1.9;
    const radius = (1.45 - v * 0.65) * (1 + 0.12 * Math.cos(u * 3)) + extra;
    return new THREE.Vector3(Math.cos(angle) * radius, v * towerHeight - 0.43 * v ** 12 * Math.cos(u - 0.7),
      Math.sin(angle) * radius * 0.78);
  };
  const pos = [];
  const uv = [];
  const indices = [];
  const segments = 42;
  const levels = 36;
  for (let j = 0; j <= levels; j++) {
    for (let k = 0; k <= segments; k++) {
      pos.push(...profile(k / segments * TAU, j / levels).toArray());
      uv.push(k / segments, j / levels);
      if (j && k) {
        const end = j * (segments + 1) + k;
        indices.push(end - segments - 2, end - 1, end, end - segments - 2, end, end - segments - 1);
      }
    }
  }
  const twisted = new THREE.BufferGeometry();
  twisted.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  twisted.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  twisted.setIndex(indices);
  twisted.computeVertexNormals();
  placeMesh(tower, twisted, unlit(0xd9e6ff, {
    map: facadeTexture(741, 224, 27, 92), side: THREE.DoubleSide
  }), 0, 0, 0);
  for (let i = 0; i < 7; i++) {
    const points = Array.from({ length: 21 }, (_, j) => profile(i * TAU / 7, j / 20, 0.018));
    const curve = new THREE.CatmullRomCurve3(points);
    placeMesh(tower, new THREE.TubeGeometry(curve, 38, i % 2 ? 0.024 : 0.044, 6, false),
      i % 2 ? blue : iceViolet, 0, 0, 0);
  }
  const crownPoints = Array.from({ length: 42 }, (_, i) => profile(i * TAU / 42, 1));
  placeMesh(tower, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(crownPoints, true), 64, 0.052, 8, true),
    iceViolet, 0, 0, 0);
  addGlow(tower, 0, towerHeight - 0.5, 0.2, 2.2, 0xd8ccff, 0.34);
  return addGlow;
}

function createCarpetTexture() {
  return paintedTexture(1024, 768, (ctx, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, w * 0.52);
    grad.addColorStop(0, '#2a1c24');
    grad.addColorStop(0.62, '#1d141c');
    grad.addColorStop(1, '#120d14');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Fine woven wool carpet grain
    for (let y = 0; y < h; y += 3) {
      ctx.fillStyle = y % 2 ? 'rgba(232, 198, 146, 0.035)' : 'rgba(6, 4, 8, 0.14)';
      ctx.fillRect(0, y, w, 1);
    }
    for (let x = 0; x < w; x += 4) {
      ctx.fillStyle = x % 2 ? 'rgba(255, 220, 175, 0.022)' : 'rgba(5, 3, 7, 0.10)';
      ctx.fillRect(x, 0, 1, h);
    }

    // Art-Deco champagne-gold inlaid rug borders
    for (const [rx, ry, color, lw] of [
      [cx * 0.94, cy * 0.92, 'rgba(218, 180, 118, 0.72)', 5],
      [cx * 0.89, cy * 0.87, 'rgba(218, 180, 118, 0.38)', 2],
      [cx * 0.78, cy * 0.75, 'rgba(196, 156, 98, 0.22)', 1.5]
    ]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
      ctx.stroke();
    }
  });
}

function createPenthouse() {
  const room = new THREE.Group();
  const updateWater = createRiver(room);
  const addGlow = createSkyline(room);
  const gold = makeMat(0xc8a478, 0.30, 0.70);
  const goldEdge = unlit(0xe0b67e);
  const stoneMap = createStoneTexture();
  stoneMap.wrapS = stoneMap.wrapT = THREE.RepeatWrapping;
  stoneMap.repeat.set(0.16, 0.16);
  const stone = makeMat(0xdfd0c2, 0.34, 0.16, { map: stoneMap });
  const walnutMap = createWalnutTexture();
  walnutMap.wrapS = walnutMap.wrapT = THREE.RepeatWrapping;
  walnutMap.repeat.set(6, 1);
  const walnutWall = makeMat(0x8a6452, 0.44, 0.16, { map: walnutMap, side: THREE.DoubleSide });
  const ceilingWalnut = makeMat(0x52372d, 0.50, 0.12, { map: walnutMap, side: THREE.DoubleSide });
  const trim = makeMat(0x9a7a60, 0.40, 0.36);
  const warm = unlit(0xffd796);
  const coveWarm = unlit(0xffe0a8);
  const glassSheen = paintedTexture(16, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#ffd4a252');
    g.addColorStop(0.10, '#c89b7818');
    g.addColorStop(0.50, '#8fb4e406');
    g.addColorStop(0.88, '#c89b7814');
    g.addColorStop(1, '#ffd09d44');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
  const glass = unlit(0xffffff, {
    map: glassSheen, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide
  });

  const arcLimit = 1.02;
  const arcSamples = 96;
  const CEILING_Y = 6.25;
  const SOFFIT_TOP_Y = 6.62;
  const arcPoint = (angle, y, inset = 0) => new THREE.Vector3(
    (24 - inset) * Math.sin(angle), y, -1.30 - (7.45 - inset) * Math.cos(angle)
  );
  const edge = (i, y, inset = 0) => arcPoint(arcLimit * (2 * i / arcSamples - 1), y, inset);
  const buildArcRibbon = (y0, inset0, y1, inset1, material, renderOrder = 0) => {
    const vertices = [];
    const indices = [];
    const uvs = [];
    for (let i = 0; i <= arcSamples; i++) {
      vertices.push(...edge(i, y0, inset0).toArray(), ...edge(i, y1, inset1).toArray());
      uvs.push(i / arcSamples, 0, i / arcSamples, 1);
      if (i === arcSamples) continue;
      const v = i * 2;
      indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = placeMesh(room, geo, material, 0, 0, 0);
    if (renderOrder) mesh.renderOrder = renderOrder;
    return mesh;
  };

  // Luxury inlaid dark marble floor
  const outline = new THREE.Shape();
  outline.moveTo(edge(0, 0).x, -20);
  outline.lineTo(edge(arcSamples, 0).x, -20);
  for (let i = arcSamples; i >= 0; i--) {
    const point = edge(i, 0);
    outline.lineTo(point.x, -point.z);
  }
  outline.closePath();
  const floor = placeMesh(room, new THREE.ExtrudeGeometry(outline, {
    depth: 0.29, bevelEnabled: false
  }), stone, 0, -0.30, 0);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;

  // Luxury woven indoor carpet beneath the poker table
  const carpetTex = createCarpetTexture();
  const carpetMat = makeMat(0xffffff, 0.88, 0.04, { map: carpetTex });
  const carpet = placeMesh(room, new THREE.CylinderGeometry(1, 1, 0.012, 72), carpetMat, 0, 0.006, 0.15);
  carpet.scale.set(7.65, 1, 6.05);
  carpet.receiveShadow = true;

  // Indoor low walnut baseboard / window sill & concealed floor-wash LED strip
  buildArcRibbon(0.0, 0.035, 0.28, 0.035, walnutWall);
  buildArcRibbon(0.28, 0.035, 0.28, 0.34, stone);
  buildArcRibbon(0.0, 0.34, 0.28, 0.34, walnutWall);
  for (const [y, inset, radius, material] of [
    [0.035, 0.345, 0.024, gold],
    [0.285, 0.335, 0.028, gold],
    [0.285, 0.04, 0.022, gold],
    [0.012, 0.44, 0.018, warm],
    // Upper window frame transom & ceiling cornice rails
    [5.20, 0.045, 0.024, gold],
    [CEILING_Y, 0.045, 0.045, gold],
    [CEILING_Y + 0.06, 0.28, 0.022, goldEdge],
    // Recessed warm-gold ceiling cove LED strip (safely above camera sightlines)
    [SOFFIT_TOP_Y - 0.04, 1.95, 0.042, coveWarm],
    [SOFFIT_TOP_Y - 0.11, 2.24, 0.034, gold]
  ]) {
    const points = Array.from({ length: arcSamples + 1 }, (_, i) => edge(i, y, inset));
    const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), arcSamples, radius, 8, false);
    placeMesh(room, tube, material, 0, 0, 0);
  }

  // Full-height enclosed curved panoramic glass curtain wall (floor sill to ceiling)
  buildArcRibbon(0.28, 0.035, CEILING_Y, 0.035, glass, 2);

  // Curved indoor dark-walnut ceiling bulkhead & recessed cove soffit
  buildArcRibbon(CEILING_Y, 0.02, CEILING_Y + 0.85, 0.02, ceilingWalnut);
  buildArcRibbon(CEILING_Y, 0.02, SOFFIT_TOP_Y, 2.28, ceilingWalnut);
  buildArcRibbon(SOFFIT_TOP_Y - 0.14, 2.28, SOFFIT_TOP_Y + 0.38, 2.28, walnutWall);

  // High enclosing indoor ceiling cap above maximum camera height (never intersects frustum)
  const highCeiling = placeMesh(room, new THREE.ShapeGeometry(outline), ceilingWalnut, 0, 11.4, 0);
  highCeiling.rotation.x = Math.PI / 2;

  // Enclosed side wing walls at both ends of the curved glass curtain wall
  for (const side of [-1, 1]) {
    const endPt = arcPoint(side * arcLimit, 0, 0.035);
    box(room, walnutWall, endPt.x + side * 0.45, CEILING_Y / 2, endPt.z + 7.5, 0.9, CEILING_Y + 0.9, 15.2);
    box(room, gold, endPt.x + side * 0.01, 0.14, endPt.z + 7.5, 0.06, 0.28, 15.0);
    box(room, coveWarm, endPt.x + side * 0.02, CEILING_Y - 0.06, endPt.z + 7.5, 0.05, 0.06, 14.8);
  }

  // Sleek champagne-gold vertical curtain-wall mullions (symmetric, wide center bay clear of dealer)
  const mullionAngles = [-1.02, -0.88, -0.73, -0.58, -0.43, -0.29, -0.15, 0.15, 0.29, 0.43, 0.58, 0.73, 0.88, 1.02];
  for (const angle of mullionAngles) {
    const post = arcPoint(angle, (0.28 + CEILING_Y) / 2, 0.045);
    const upright = box(room, gold, post.x, post.y, post.z, 0.062, CEILING_Y - 0.28, 0.11);
    upright.rotation.y = -Math.atan2(7.45 * Math.sin(angle), 24 * Math.cos(angle));
  }

  // Subtle recessed floor uplights & upper cove glow sprites along the curved window perimeter
  const lampBezel = new THREE.CylinderGeometry(0.11, 0.11, 0.018, 16);
  const lampLens = new THREE.CylinderGeometry(0.075, 0.075, 0.014, 16);
  for (let i = 0; i <= 18; i++) {
    const angle = arcLimit * (2 * i / 18 - 1);
    const lamp = arcPoint(angle, 0.014, 0.68);
    placeMesh(room, lampBezel, gold, lamp.x, 0.001, lamp.z);
    placeMesh(room, lampLens, warm, lamp.x, lamp.y, lamp.z);
    addGlow(room, lamp.x, 0.04, lamp.z, 0.34, 0xffb970, 0.22);
    if (i % 2 === 0) {
      const covePt = arcPoint(angle, SOFFIT_TOP_Y - 0.08, 1.92);
      addGlow(room, covePt.x, covePt.y, covePt.z, 1.85, 0xffcc88, 0.24);
    }
  }

  // Full-height fluted indoor architectural columns + decorative side-wall sconces
  const shaft = new THREE.CylinderGeometry(0.32, 0.41, 5.45, 144);
  const shaftVertices = shaft.attributes.position;
  for (let i = 0; i < shaftVertices.count; i++) {
    const x = shaftVertices.getX(i);
    const z = shaftVertices.getZ(i);
    const radial = Math.hypot(x, z);
    if (radial === 0) continue;
    const groove = 0.033 * (0.5 + 0.5 * Math.cos(18 * Math.atan2(x, z))) ** 2;
    shaftVertices.setX(i, x * (1 - groove / radial));
    shaftVertices.setZ(i, z * (1 - groove / radial));
  }
  shaftVertices.needsUpdate = true;
  shaft.computeVertexNormals();
  for (const side of [-1, 1]) {
    const { x, z } = arcPoint(side * 0.48, 0, 0.90);
    box(room, trim, x, 0.12, z, 1.13, 0.24, 1.13);
    box(room, stone, x, 0.29, z, 0.94, 0.17, 0.94);
    placeMesh(room, shaft, stone, x, 3.14, z);
    for (const [y, radius, height, material] of [
      [0.40, 0.48, 0.11, gold], [5.90, 0.38, 0.12, gold], [6.04, 0.46, 0.14, stone]
    ]) {
      placeMesh(room, new THREE.CylinderGeometry(radius, radius, height, 40), material, x, y, z);
    }
    box(room, stone, x, 6.18, z, 0.98, 0.16, 0.98);
    const lampZ = z + 0.59;
    beam(room, gold, new THREE.Vector3(x, 2.27, z + 0.29), new THREE.Vector3(x, 2.42, lampZ), 0.042);
    placeMesh(room, new THREE.CylinderGeometry(0.19, 0.14, 0.39, 6), warm, x, 2.66, lampZ);
    placeMesh(room, new THREE.ConeGeometry(0.25, 0.23, 6), gold, x, 2.97, lampZ);
    placeMesh(room, new THREE.CylinderGeometry(0.20, 0.12, 0.11, 6), gold, x, 2.41, lampZ);
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6;
      beam(room, gold, new THREE.Vector3(x + 0.14 * Math.sin(a), 2.46, lampZ + 0.14 * Math.cos(a)),
        new THREE.Vector3(x + 0.19 * Math.sin(a), 2.85, lampZ + 0.19 * Math.cos(a)), 0.012);
    }
    addGlow(room, x, 2.66, lampZ + 0.18, 1.38, 0xffba70, 0.44);

    // Far left/right side-wall luxury decorative sconces
    const farPt = arcPoint(side * 0.86, 0, 0.82);
    box(room, walnutWall, farPt.x, 3.12, farPt.z, 0.42, CEILING_Y, 0.42);
    const farLampZ = farPt.z + 0.46;
    beam(room, gold, new THREE.Vector3(farPt.x, 2.48, farPt.z + 0.20), new THREE.Vector3(farPt.x, 2.60, farLampZ), 0.036);
    placeMesh(room, new THREE.CylinderGeometry(0.15, 0.12, 0.34, 6), warm, farPt.x, 2.82, farLampZ);
    placeMesh(room, new THREE.ConeGeometry(0.20, 0.18, 6), gold, farPt.x, 3.08, farLampZ);
    addGlow(room, farPt.x, 2.82, farLampZ + 0.14, 1.25, 0xffbe74, 0.40);
  }

  // Two compact VIP lounge accent side tables on the far left and right flanks
  const loungeWalnut = makeMat(0x2e1a12, 0.36, 0.22);
  const loungeGlass = makeMat(0xeef6ff, 0.08, 0.12, { transparent: true, opacity: 0.42 });
  const loungeWine = makeMat(0x7c1528, 0.18, 0.12);
  for (const side of [-1, 1]) {
    const sx = side * 9.2;
    const sz = -1.6;
    placeMesh(room, new THREE.CylinderGeometry(0.68, 0.62, 0.07, 28), loungeWalnut, sx, 0.96, sz);
    placeMesh(room, new THREE.CylinderGeometry(0.70, 0.70, 0.025, 28), gold, sx, 0.94, sz);
    placeMesh(room, new THREE.CylinderGeometry(0.11, 0.16, 0.92, 16), gold, sx, 0.48, sz);
    placeMesh(room, new THREE.CylinderGeometry(0.38, 0.42, 0.05, 20), loungeWalnut, sx, 0.025, sz);
    // Two wine glasses on each side table
    for (const gxOff of [-0.18, 0.16]) {
      const gx = sx + gxOff;
      const gz = sz + (gxOff > 0 ? 0.12 : -0.08);
      placeMesh(room, new THREE.CylinderGeometry(0.05, 0.05, 0.012, 12), loungeGlass, gx, 1.00, gz);
      placeMesh(room, new THREE.CylinderGeometry(0.01, 0.01, 0.14, 8), loungeGlass, gx, 1.07, gz);
      placeMesh(room, new THREE.CylinderGeometry(0.06, 0.025, 0.11, 12), loungeGlass, gx, 1.18, gz);
      placeMesh(room, new THREE.CylinderGeometry(0.048, 0.028, 0.055, 12), loungeWine, gx, 1.155, gz);
    }
  }

  // Concealed warm indoor fill lighting (zero hanging meshes in the camera-to-dealer sightline)
  const overheadWarm = new THREE.PointLight(0xffcb8c, 68, 24, 1.7);
  overheadWarm.position.set(0, 7.6, -1.2);
  room.add(overheadWarm);
  for (const side of [-1, 1]) {
    const wingLight = new THREE.PointLight(0xffbe78, 38, 18, 1.8);
    wingLight.position.set(side * 8.2, 5.1, -3.2);
    room.add(wingLight);
  }

  return { room, updateWater };
}

function ellipsePath(path, rx, rz) {
  path.absellipse(0, 0, rx, rz, 0, TAU, false);
  return path;
}

function createOvalTable(feltTex) {
  const group = new THREE.Group();
  const walnut = makeMat(0xffffff, 0.32, 0.24, { map: createWalnutTexture() });
  const gold = makeMat(0xd8b486, 0.30, 0.67);
  const railLeather = makeMat(0x1d1519, 0.48, 0.06);
  const wellInterior = makeMat(0x31201b, 0.55, 0.16);
  for (const [top, bottom, height, y, material] of [
    [1.03, 1.05, 0.07, 0.042, gold],
    [0.94, 1.03, 0.15, 0.144, walnut],
    [0.83, 0.94, 0.40, 0.419, walnut],
    [0.94, 0.83, 0.045, 0.627, gold]
  ]) {
    const pedestal = placeMesh(group, new THREE.CylinderGeometry(top, bottom, height, 80),
      material, 0, y, 0);
    pedestal.scale.set(TABLE_RX * 0.56, 1, TABLE_RZ * 0.44);
    pedestal.castShadow = true;
    pedestal.receiveShadow = true;
  }

  for (const [height, y, inset, mat] of [
    [0.24, 0.741, 0.012, walnut], [0.051, 0.625, 0.076, walnut], [0.024, 0.665, 0.004, gold]
  ]) {
    const frame = placeMesh(group, new THREE.CylinderGeometry(1, 1, height, 100), mat, 0, y, 0);
    frame.scale.set(TABLE_OUTER_RX - inset, 1, TABLE_OUTER_RZ - inset);
    frame.castShadow = true;
    frame.receiveShadow = true;
  }

  // Beveled leather bolster with real circular cutouts over the recessed cup wells.
  const bolster = ellipsePath(new THREE.Shape(), TABLE_OUTER_RX - 0.045, TABLE_OUTER_RZ - 0.045);
  bolster.holes.push(ellipsePath(new THREE.Path(), TABLE_RX + 0.021, TABLE_RZ + 0.021));
  const wellPositions = SEAT_ANGLE_TEMPLATES[8].map(a => new THREE.Vector2(
    Math.cos(a) * (TABLE_RX + TABLE_OUTER_RX) / 2, Math.sin(a) * (TABLE_RZ + TABLE_OUTER_RZ) / 2
  ));
  for (const { x, y } of wellPositions) {
    const hole = new THREE.Path();
    hole.absarc(x, y, 0.162, 0, TAU, false);
    bolster.holes.push(hole);
  }
  const rail = placeMesh(group, new THREE.ExtrudeGeometry(bolster, {
    depth: 0.135, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.035,
    bevelSegments: 4, curveSegments: 56
  }), railLeather, 0, 1.015, 0);
  rail.rotation.x = Math.PI / 2;
  rail.castShadow = true;
  rail.receiveShadow = true;

  const lipGeo = new THREE.RingGeometry(0.11, 0.161, 32);
  const wellGeo = new THREE.CylinderGeometry(0.11, 0.095, 0.13, 32, 1, true);
  const baseGeo = new THREE.CircleGeometry(0.111, 32);
  const inside = makeMat(0x97764f, 0.37, 0.65, { side: THREE.BackSide });
  for (const { x, y: z } of wellPositions) {
    placeMesh(group, lipGeo, gold, x, 1.056, z).rotation.x = -Math.PI / 2;
    placeMesh(group, wellGeo, inside, x, 0.991, z);
    placeMesh(group, baseGeo, wellInterior, x, 0.927, z).rotation.x = -Math.PI / 2;
  }

  const felt = placeMesh(group, new THREE.CircleGeometry(1, 112),
    makeMat(0xffffff, 0.88, 0.01, { map: feltTex }), 0, TABLE_TOP_Y, 0);
  felt.rotation.x = -Math.PI / 2;
  felt.scale.set(TABLE_RX, TABLE_RZ, 1);
  felt.receiveShadow = true;

  const edge = placeMesh(group, new THREE.RingGeometry(0.995, 1.004, 112),
    gold, 0, TABLE_TOP_Y + 0.006, 0);
  edge.rotation.x = -Math.PI / 2;
  edge.scale.set(TABLE_RX, TABLE_RZ, 1);
  return group;
}

function createCasinoChair() {
  const root = new THREE.Group();
  const leather = makeMat(0x302127, 0.46, 0.06);
  const backLeather = makeMat(0x3b282d, 0.52, 0.06);
  const stitching = makeMat(0x865c4b, 0.61, 0.12);
  const metal = makeMat(0xc4a17a, 0.30, 0.72);
  const cyl = (r1, r2, h, y, material) => placeMesh(root,
    new THREE.CylinderGeometry(r1, r2, h, 30), material, 0, y, 0);
  cyl(0.40, 0.49, 0.07, 0.045, metal);
  cyl(0.21, 0.29, 0.085, 0.12, leather);
  cyl(0.105, 0.13, 0.34, 0.27, metal);
  cyl(0.33, 0.26, 0.085, 0.425, metal);

  const cushion = placeMesh(root, new THREE.SphereGeometry(1, 30, 16), leather,
    0, SEAT_CUSHION_TOP_Y - 0.115, 0.075);
  cushion.scale.set(0.66, 0.115, 0.56);
  const welt = placeMesh(root, new THREE.TorusGeometry(1, 0.017, 8, 48), stitching,
    0, SEAT_CUSHION_TOP_Y - 0.125, 0.075);
  welt.rotation.x = Math.PI / 2;
  welt.scale.set(0.645, 0.549, 0.65);

  const back = new THREE.Shape();
  back.moveTo(-0.48, 0.52);
  back.quadraticCurveTo(-0.61, 0.79, -0.57, 1.44);
  back.quadraticCurveTo(-0.58, 1.88, -0.33, 1.94);
  back.quadraticCurveTo(0, 2.02, 0.33, 1.94);
  back.quadraticCurveTo(0.58, 1.88, 0.57, 1.44);
  back.quadraticCurveTo(0.61, 0.79, 0.48, 0.52);
  back.closePath();
  const backGeo = new THREE.ExtrudeGeometry(back, {
    depth: 0.13, bevelEnabled: true, bevelThickness: 0.075, bevelSize: 0.075, bevelSegments: 4
  });
  const backVertices = backGeo.attributes.position;
  // Sides curl toward the sitter. Even the beveled front stays behind local z = -0.53.
  for (let i = 0; i < backVertices.count; i++) {
    const x = backVertices.getX(i);
    const y = backVertices.getY(i);
    backVertices.setZ(i, backVertices.getZ(i) + x * x * 0.26 - Math.max(0, y - 0.7) * 0.12);
  }
  backGeo.computeVertexNormals();
  placeMesh(root, backGeo, backLeather, 0, 0, -0.86);

  for (const side of [-1, 1]) {
    const x = side * 0.665;
    beam(root, metal, new THREE.Vector3(x * 0.84, 0.48, 0.28), new THREE.Vector3(x, 0.94, 0.37), 0.037);
    beam(root, metal, new THREE.Vector3(x * 0.79, 0.52, -0.48), new THREE.Vector3(x, 0.94, -0.35), 0.035);
    const pad = placeMesh(root, new THREE.CapsuleGeometry(0.073, 0.66, 7, 12),
      backLeather, x, 0.98, 0.005);
    pad.rotation.x = Math.PI / 2;
    const seam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.38, 0.64, -0.991),
      new THREE.Vector3(side * 0.55, 1.23, -0.917),
      new THREE.Vector3(side * 0.49, 1.76, -0.924),
      new THREE.Vector3(side * 0.30, 1.93, -0.938),
      new THREE.Vector3(0, 1.96, -0.959)
    ]);
    placeMesh(root, new THREE.TubeGeometry(seam, 24, 0.008, 5, false), stitching, 0, 0, 0);
  }
  root.traverse(node => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
  });
  return root;
}

function createTurnArc() {
  const texture = paintedTexture(128, 32, (ctx, w, h) => {
    for (let x = 0; x < w; x++) {
      const envelope = Math.sin(Math.PI * x / (w - 1)) ** 0.7;
      for (let y = 0; y < h; y++) {
        const core = Math.exp(-((y - h / 2) ** 2) / 32);
        ctx.fillStyle = 'rgba(255,194,94,' + envelope * core + ')';
        ctx.fillRect(x, y, 1, 1);
      }
    }
  });
  const geometry = new THREE.PlaneGeometry(1, 1, 48, 1);
  const material = unlit(0xffffff, {
    map: texture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

function aimTurnArc(mesh, angle) {
  const geometry = mesh.geometry;
  const points = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  const arcSpeed = Math.hypot(TABLE_RX * Math.sin(angle), TABLE_RZ * Math.cos(angle));
  for (let i = 0; i < points.count; i++) {
    const a = angle + (uv.getX(i) - 0.5) * 2.05 / arcSpeed;
    const inset = 0.046 + uv.getY(i) * 0.16;
    points.setXYZ(i, (TABLE_RX - inset) * Math.cos(a), TABLE_TOP_Y + 0.014,
      (TABLE_RZ - inset) * Math.sin(a));
  }
  points.needsUpdate = true;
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

  // Acting turn golden halo ring (hidden unless active)
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xffd86b,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide
  });
  const halo = new THREE.Mesh(new THREE.RingGeometry(0.58, 0.78, 36), haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.set(0, (0.016 - SEAT_CUSHION_TOP_Y) / AVATAR_SCALE, -0.18 / AVATAR_SCALE);
  root.add(halo);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.08, 0);
  bodyPivot.add(headGroup);

  root.scale.setScalar(AVATAR_SCALE);
  const armL = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.2, 8, 12), null);
  const armR = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.2, 8, 12), null);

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
    tail.position.set(0.27, 0.46, -0.29);
    tail.rotation.x = -0.35;
    tail.rotation.z = -0.42;
    bodyPivot.add(tail);

    const tailTip = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 12), cream);
    tailTip.position.set(0.39, 0.69, -0.31);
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

  const pawGeo = new THREE.SphereGeometry(1, 16, 12);
  const fur = bodyPivot.children.find(node => node.isMesh).material;
  for (const side of [-1, 1]) {
    const paw = placeMesh(root, pawGeo, fur, side * 0.2, 0.1, 0.19);
    paw.scale.set(0.155, 0.1, 0.22);
    paw.castShadow = true;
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

  const trimGold = makeMat(0xd5ae78, 0.37, 0.53);
  const satin = makeMat(type === 'sakura' ? 0x661e32 : 0x202736, 0.52, 0.1);
  for (const side of [-1, 1]) {
    beam(bodyGroup, satin, new THREE.Vector3(side * 0.20, 1.49, 0.22),
      new THREE.Vector3(side * 0.065, 1.21, 0.306), 0.045);
    beam(bodyGroup, trimGold, new THREE.Vector3(side * 0.20, 1.49, 0.258),
      new THREE.Vector3(side * 0.065, 1.21, 0.341), 0.009);
  }
  for (const y of [1.075, 1.145, 1.215]) {
    placeMesh(bodyGroup, new THREE.SphereGeometry(0.023, 10, 8), trimGold, 0, y, 0.337);
  }
  const badge = box(bodyGroup, trimGold, 0.19, 1.37, 0.254, 0.097, 0.039, 0.015);
  badge.rotation.y = 0.52;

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
    const cuff = placeMesh(pivot, new THREE.CylinderGeometry(0.098, 0.094, 0.062, 14),
      trimGold, side * 0.136, -0.367, 0.113);
    cuff.rotation.z = side * 0.28;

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

  // Keep the crown above the eyes and extend the hairline only across the back.
  const hairCap = placeMesh(headGroup, new THREE.SphereGeometry(0.485, 28, 16, 0, TAU, 0, Math.PI * 0.42),
    hairMat, 0, 0.027, -0.04);
  hairCap.rotation.x = -0.12;
  hairCap.castShadow = true;
  const backCap = placeMesh(headGroup, new THREE.SphereGeometry(0.48, 20, 18, Math.PI, Math.PI, 0, Math.PI * 0.67),
    hairMat, 0, 0.022, -0.058);
  backCap.castShadow = true;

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

function disposeObjects(root, textures = false, resources = new Set()) {
  root.traverse(node => {
    if (node.geometry) resources.add(node.geometry);
    if (node.shadow) resources.add(node.shadow);
    if (node.isInstancedMesh) resources.add(node);
    if (!node.material) return;
    for (const material of [].concat(node.material)) {
      resources.add(material);
      if (textures && material.map) resources.add(material.map);
    }
  });
  for (const resource of resources) resource.dispose();
}

function seatAngleToPos(angle) {
  return new THREE.Vector3(
    Math.cos(angle) * (TABLE_OUTER_RX + CHAIR_CLEARANCE),
    0,
    Math.sin(angle) * (TABLE_OUTER_RZ + CHAIR_CLEARANCE)
  );
}

function fitCamera(camera, aspect) {
  const pitch = THREE.MathUtils.degToRad(33.5);
  const sin = Math.sin(pitch);
  const cos = Math.cos(pitch);
  const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const upperSlope = 0.84 * halfFov;
  const lowerSlope = 0.94 * halfFov;
  let distance = 11.4;
  let upperExtent = -Infinity;
  let lowerExtent = Infinity;
  function include(x, y, z) {
    const up = cos * y - sin * z;
    const depth = sin * y + cos * z;
    distance = Math.max(distance, depth + Math.abs(x) / (0.95 * aspect * halfFov));
    upperExtent = Math.max(upperExtent, up + upperSlope * depth);
    lowerExtent = Math.min(lowerExtent, up - lowerSlope * depth);
  }
  for (const angles of Object.values(SEAT_ANGLE_TEMPLATES)) {
    for (const angle of angles) {
      const { x, z } = seatAngleToPos(angle);
      const yaw = Math.atan2(-x, -z);
      for (const side of [-0.62, 0.62]) {
        for (const reach of [-0.72, 0.68]) {
          const edgeX = x + side * Math.cos(yaw) + reach * Math.sin(yaw);
          const edgeZ = z - side * Math.sin(yaw) + reach * Math.cos(yaw);
          include(edgeX, 0, edgeZ);
          include(edgeX, 2.65, edgeZ);
        }
      }
    }
  }
  const headY = 3.26;
  const headZ = DEALER_POS.z - 0.5;
  include(1.25, headY, headZ);
  include(1.25, 0, DEALER_POS.z + 0.7);
  distance = Math.max(distance, (upperExtent - lowerExtent) / (upperSlope + lowerSlope));

  const up = cos * headY - sin * headZ;
  const depth = sin * headY + cos * headZ;
  const shift = THREE.MathUtils.clamp(up - 0.52 * halfFov * (distance - depth),
    upperExtent - upperSlope * distance, lowerExtent + lowerSlope * distance);
  camera.aspect = aspect;
  camera.position.set(0, sin * distance + cos * shift, cos * distance - sin * shift);
  camera.lookAt(0, cos * shift, -sin * shift);
  camera.updateProjectionMatrix();
}

function getDealingOrder(sortedSeats, sbSeat, buttonSeat) {
  const eligible = sortedSeats.filter(seat => seat.hasCards && !seat.folded);
  if (!eligible.length) return eligible;
  const anchor = Number.isFinite(sbSeat) ? sbSeat : buttonSeat;
  let start = 0;
  if (Number.isFinite(anchor)) {
    start = eligible.findIndex(seat => Number.isFinite(sbSeat)
      ? seat.seatIndex >= anchor : seat.seatIndex > anchor);
    if (start === -1) start = 0;
  }
  return eligible.slice(start).concat(eligible.slice(0, start));
}

// ------------------------------------------------------------------ main controller
const ACTION_RIPPLES = {
  check: { colors: [0x22e58b], duration: 0.74, radius: 0.54 },
  call: { colors: [0x38bdf8, 0x6097ff], duration: 0.79, radius: 0.59 },
  bet: { colors: [0xfbbf24], duration: 0.84, radius: 0.66 },
  raise: { colors: [0xff4d4f, 0xffc53d], duration: 0.73, radius: 0.77 },
  allin: { colors: [0xc084fc, 0xffd700, 0xe6adff], duration: 0.99, radius: 0.90 }
};

function normalizeRippleAction(value) {
  const action = String(value ?? '').trim().toLowerCase();
  if (/^(?:blind\b|(?:small|big)[\s_-]+blind\b|[大小]盲|盲注)/.test(action)) return 'blind';
  if (/^(?:fold\b|弃牌)/.test(action)) return 'fold';
  if (/all[\s_-]*in\b|全下/.test(action)) return 'allin';
  if (/^(?:check\b|过牌)/.test(action)) return 'check';
  if (/^(?:call\b|跟注)/.test(action)) return 'call';
  if (/^(?:bet\b|下注)/.test(action)) return 'bet';
  if (/^(?:raise\b|re[\s_-]?raise\b|再?加注)/.test(action)) return 'raise';
  return null;
}

function detectSeatRipple(seat, previous, sameStreet) {
  const typed = normalizeRippleAction(seat.lastActionType);
  const displayed = normalizeRippleAction(seat.lastAction);
  if (seat.folded || typed === 'blind' || displayed === 'blind' || typed === 'fold' || displayed === 'fold') return null;
  const action = seat.allIn || displayed === 'allin' ? 'allin' : typed ?? displayed;
  if (!action || (action === 'allin' && previous.allIn)) return null;
  const changed = (seat.lastAction ?? null) !== previous.lastAction ||
    (seat.lastActionType ?? null) !== previous.lastActionType;
  const contributed = (Number(seat.totalCommitted) || 0) > previous.totalCommitted ||
    (sameStreet && (Number(seat.streetBet) || 0) > previous.streetBet);
  if (action === 'check') return changed ? action : null;
  if (action === 'allin' && seat.allIn) return action;
  return (sameStreet ? contributed || changed : contributed && changed) ? action : null;
}

function readRippleActions(view, seats, previousSeq) {
  const actions = new Map();
  let lastActionSeq = previousSeq;
  const byIndex = new Map(seats.map(seat => [seat.seatIndex, seat]));
  for (const entry of Array.isArray(view.actionLog) ? view.actionLog : []) {
    if (entry.handId !== view.handId || !Number.isFinite(entry.seq) || entry.seq <= previousSeq) continue;
    lastActionSeq = Math.max(lastActionSeq, entry.seq);
    const seat = byIndex.get(entry.seatIndex);
    if (!seat || typeof entry.text !== 'string') continue;
    const prefix = seat.nickname ? seat.nickname + ' ' : '';
    if (!entry.text.startsWith(prefix)) continue;
    const action = normalizeRippleAction(entry.text.slice(prefix.length));
    if (!action || action === 'blind' || action === 'fold') continue;
    if (!actions.has(entry.seatIndex)) actions.set(entry.seatIndex, []);
    actions.get(entry.seatIndex).push(action);
  }
  return { actions, lastActionSeq };
}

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
  let boardCardGeo = null;
  let boardShadowGeo = null;
  let boardShadowMat = null;
  let cardEdgeMat = null;
  let cardBackMat = null;
  let chipGeo = null;

  // Scene groups
  let dealerObj = null;
  let currentDealerId = 'miku';
  let dealerPopTimer = 0;
  let dealerWaveTimer = 0;
  let activeToss = null;
  let updateWater = null;
  let turnArc = null;
  let turnLight = null;
  let actingRecord = null;
  let dealerCheerTimer = 0;

  let seatsGroup = null;
  let cardsGroup = null;
  let boardGroup = null;
  let betsGroup = null;
  let stacksGroup = null;
  let potGroup = null;
  let potAmountShown = 0;
  let potTarget = 0;
  let sweepingAmount = 0;
  let pendingPayout = null;
  let showdownRevealDelay = 0;
  let deferredShowdown = null;
  let fxGroup = null;
  let dealerButtonMesh = null;
  let ambientMotes = null;

  // Dynamic entities
  const seatRecords = new Map();
  const boardCardMeshes = [];
  const flyingCards = [];
  const flyingChips = [];
  const retiringBets = new Set();
  const showdownMarks = new Map();
  let showdownFrameGeo = null;
  let showdownShadeGeo = null;
  let showdownFrameMat = null;
  let showdownShadeMat = null;
  const particles = []; // { sprite, vel, life, maxLife, baseScale }
  const actionRipples = [];

  // Previous state for diffing animations
  let prevSnapshot = null;

  // ---------------------------------------------------------------- helpers
  function getCardFaceMat(code) {
    if (!cardFaceCache.has(code)) {
      cardFaceCache.set(code, unlit(0xffffff, { map: createCardFaceTexture(code), toneMapped: false }));
    }
    return cardFaceCache.get(code);
  }

  function createCardMesh(code, faceUp, geometry = cardGeo) {
    const faceMat = code ? getCardFaceMat(code) : cardBackMat;
    // BoxGeometry material order: +x, -x, +y (top), -y (bottom), +z, -z
    const mats = [cardEdgeMat, cardEdgeMat, faceMat, cardBackMat, cardEdgeMat, cardEdgeMat];
    const mesh = new THREE.Mesh(geometry, mats);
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
      { value: 10, main: '#f2ece4', accent: '#d9485b', side: 0xd6cec3 },
      { value: 5, main: '#a782e8', accent: '#f1e5ff', side: 0x7953b9 },
      { value: 1, main: '#e8844a', accent: '#fff0d4', side: 0xb45a2f }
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
    mesh.userData.denomIndex = denomIndex;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  function spawnSparkles(origin, count = 18, colorHex = 0xffe28a, speed = 2.6, lift = 1, scale = 1) {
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
        (1.4 + Math.random() * 2.2) * lift,
        Math.sin(a) * r * speed
      );
      const baseScale = (0.22 + Math.random() * 0.24) * scale;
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

  function spawnActionRipple(origin, action, delay = 0) {
    const { colors, duration, radius } = ACTION_RIPPLES[action];
    colors.forEach((color, index) => {
      const mesh = placeMesh(fxGroup, new THREE.RingGeometry(0.86, 1, 56), unlit(color, {
        transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false
      }), origin.x, TABLE_TOP_Y + 0.016, origin.z);
      mesh.rotation.x = -Math.PI / 2;
      const age = -delay - index * (action === 'call' ? 0.04 : 0.105);
      actionRipples.push({ mesh, duration, radius: radius * (1 - index * 0.17), age });
    });
    if (action !== 'raise' && action !== 'allin') return;
    const starOrigin = origin.clone();
    starOrigin.y = TABLE_TOP_Y + 0.12;
    if (action === 'raise') spawnSparkles(starOrigin, 7, 0xffc53d, 0.75, 0.58, 0.52);
    else {
      spawnSparkles(starOrigin, 16, 0xffd700, 1.22, 1.60, 0.92);
      spawnSparkles(starOrigin, 10, 0xc084fc, 1.05, 1.48, 0.82);
    }
  }

  function removeActionRipple(index) {
    const { mesh } = actionRipples[index];
    fxGroup.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
    actionRipples.splice(index, 1);
  }

  function clearActionRipples() {
    while (actionRipples.length) removeActionRipple(actionRipples.length - 1);
  }

  function animateActionRipples(dt) {
    for (let i = actionRipples.length - 1; i >= 0; i--) {
      const ripple = actionRipples[i];
      const { mesh, duration, radius } = ripple;
      ripple.age += dt;
      const progress = ripple.age / duration;
      if (progress < 0) continue;
      if (progress >= 1) {
        removeActionRipple(i);
        continue;
      }
      const expansion = 1 - (1 - progress) ** 2;
      mesh.scale.setScalar(radius * (0.33 + expansion * 0.67));
      mesh.material.opacity = 0.94 * (1 - progress) ** 1.32;
    }
  }

  function cardSlot(slot, target) {
    return target.set(slot === 0 ? -0.228 : 0.228, slot * 0.012, 0);
  }

  function clearDeal() {
    for (const card of flyingCards) fxGroup.remove(card.mesh);
    flyingCards.length = 0;
    activeToss = null;
  }

  function queueDeal(eligible) {
    const start = clock.elapsedTime;
    for (let slot = 0; slot < 2; slot++) {
      eligible.forEach((seat, index) => {
        const rec = seatRecords.get(seat.seatIndex);
        const mesh = createCardMesh(null, true);
        mesh.visible = false;
        mesh.scale.setScalar(0.76);
        fxGroup.add(mesh);
        flyingCards.push({
          mesh, rec, seatIndex: seat.seatIndex, slot,
          launchesAt: start + DEAL_STAGGER * (slot * eligible.length + index),
          end: new THREE.Vector3()
        });
      });
    }
  }

  function animateDeal(time) {
    let remaining = 0;
    for (const flight of flyingCards) {
      const { mesh, seatIndex, rec, slot, launchesAt, end } = flight;
      if (seatRecords.get(seatIndex) !== rec) {
        fxGroup.remove(mesh);
        continue;
      }
      const elapsed = time - launchesAt;
      if (elapsed >= 0) {
        rec.holeCardsGroup.localToWorld(cardSlot(slot, end));
        if (!mesh.visible) {
          mesh.visible = true;
          activeToss = { time: launchesAt, yaw: Math.atan2(end.x, Math.max(0.55, end.z - DEAL_ORIGIN.z)) };
        }
        const u = clamp01(elapsed / DEAL_DURATION);
        const yaw = rec.holeCardsGroup.rotation.y + (slot === 0 ? 0.13 : -0.13);
        mesh.rotation.set(0.32 * Math.sin(u * Math.PI), yaw + 0.85 * (1 - u), 0);
        mesh.position.copy(DEAL_ORIGIN).lerp(end, u);
        mesh.position.y += 2.9 * u * (1 - u);
        if (u >= 1) {
          fxGroup.remove(mesh);
          rec.landedCards = slot + 1;
          updateSeatHoleCards(rec);
          continue;
        }
      }
      flyingCards[remaining++] = flight;
    }
    flyingCards.length = remaining;
  }

  function launchChipSweep(startPos, endPos, denominations, options) {
    launchChipArc(startPos, endPos, denominations, { ...options, kind: 'sweep', scale: BET_CHIP_SCALE });
  }

  function launchChipArc(startPos, endPos, denominations, {
    kind = 'bet', delay = 0, scale = BET_CHIP_SCALE, tag, onLaunch, onLand
  } = {}) {
    const sliding = kind !== 'bet';
    const seatPos = kind === 'payout' ? endPos : startPos;
    const boardHalfWidth = 2 * BOARD_SPACING + BOARD_CARD_WIDTH / 2;
    const boardHalfDepth = BOARD_CARD_DEPTH / 2;
    const aroundBoard = sliding && seatPos.z > BOARD_Z - boardHalfDepth - 0.33;
    const duration = aroundBoard ? 0.82 : sliding ? 0.58 : 0.44;
    const stagger = sliding ? 0.037 : 0.043;
    denominations.forEach((denomIndex, i) => {
      const mesh = createChipMesh(denomIndex);
      mesh.position.copy(startPos);
      mesh.scale.setScalar(scale);
      mesh.visible = false;
      fxGroup.add(mesh);

      const target = endPos.clone();
      if (denominations.length > 1 && kind !== 'bet') {
        target.x += (i % 3 - 1) * 0.09;
        target.z += (Math.floor(i / 3) % 2 - 0.5) * 0.09;
      }
      const origin = startPos.clone();
      origin.y = Math.max(origin.y, TABLE_TOP_Y + 0.024 * scale);
      target.y = Math.max(target.y, TABLE_TOP_Y + 0.024 * scale);
      const mid = origin.clone().lerp(target, 0.5);
      mid.y += sliding ? 0.08 : 0.82;

      let path = null;
      if (aroundBoard) {
        // Keep sweeps and passing payouts clear of the community cards.
        const side = seatPos.x < -0.05 ? -1 : 1;
        const outside = side * (boardHalfWidth + 0.48 + (i % 3) * 0.06);
        const back = BOARD_Z - boardHalfDepth - 0.41;
        const front = BOARD_Z + boardHalfDepth + 0.40;
        const waypoints = [new THREE.Vector3(outside, TABLE_TOP_Y + 0.08, back)];
        if (seatPos.z > front - 0.18) waypoints.push(new THREE.Vector3(outside, TABLE_TOP_Y + 0.08, front));
        if (kind === 'sweep') waypoints.reverse();
        path = new THREE.CatmullRomCurve3([origin, ...waypoints, target], false, 'centripetal');
      }
      flyingChips.push({
        mesh,
        p0: origin,
        p1: mid,
        p2: target,
        elapsed: 0,
        delay: delay + i * stagger,
        duration,
        kind,
        tag,
        path,
        onLaunch: i === 0 ? onLaunch : null,
        onLand: i === denominations.length - 1 ? onLand : null
      });
    });
  }

  function createBetPile() {
    const betChipsGroup = new THREE.Group();
    betsGroup.add(betChipsGroup);
    return { betChipsGroup, amount: 0, incoming: 0, shown: 0 };
  }

  function refreshBetPile(pile) {
    const amount = Math.max(0, pile.amount - pile.incoming);
    if (amount === pile.shown) return;
    rebuildChipStacks(pile.betChipsGroup, amount, BET_CHIP_SCALE);
    pile.shown = amount;
  }

  function launchBet(rec, pile, amount) {
    const origin = seatAngleToStackPos(rec.angle);
    const top = rec.stackChipsGroup.children.reduce((height, chip) => Math.max(height, chip.position.y), 0);
    origin.y += top;
    pile.incoming += amount;
    rec.leanTimer = 0.65;
    launchChipArc(origin, pile.betChipsGroup.position, movingDenominations(amount, 6), {
      tag: pile,
      onLand: () => {
        pile.incoming -= amount;
        refreshBetPile(pile);
      }
    });
  }

  function refreshPersonalStack(rec) {
    const amount = Math.max(0, (Number(rec.latestSeat.stack) || 0) - rec.payoutPending);
    if (amount === rec.stackAmount) return;
    rebuildChipStacks(rec.stackChipsGroup, amount, STACK_CHIP_SCALE, true);
    rec.stackAmount = amount;
  }

  function queueSweeps(piles) {
    if (!piles.length) return;
    const delay = flyingChips.reduce((wait, chip) =>
      retiringBets.has(chip.tag) || chip.kind === 'sweep'
        ? Math.max(wait, Math.max(0, chip.delay) + chip.duration - chip.elapsed) : wait, 0);
    piles.forEach((pile, index) => {
      sweepingAmount += pile.amount;
      launchChipSweep(pile.betChipsGroup.position, DEALER_POT_POS, movingDenominations(pile.amount, 6), {
        delay: delay + index * 0.025,
        onLaunch: () => {
          betsGroup.remove(pile.betChipsGroup);
          retiringBets.delete(pile);
        },
        onLand: () => {
          sweepingAmount -= pile.amount;
          refreshPotChips();
        }
      });
    });
  }

  function startPayout(payouts) {
    const recipients = [...payouts].filter(([seatIndex]) => seatRecords.has(seatIndex));
    if (!recipients.length) {
      potTarget = 0;
      refreshPotChips();
      return;
    }
    dealerCheerTimer = DEALER_CHEER_DURATION;
    dealerWaveTimer = 0;
    const chips = [...potGroup.children];
    // A compressed pot can contain fewer visible chips than there are winners.
    while (chips.length < recipients.length && potTarget > 0) {
      const chip = createChipMesh(chips.length % chipMatBank.length);
      chip.position.set((chips.length % 3 - 1) * 0.39, 0.024 + Math.floor(chips.length / 3) * 0.052, 0.39);
      potGroup.add(chip);
      chips.push(chip);
    }
    potTarget = 0;
    potAmountShown = 0;

    const totalPaid = recipients.reduce((sum, [, amount]) => sum + amount, 0);
    const allocations = recipients.map(([seatIndex, amount]) => ({
      rec: seatRecords.get(seatIndex), share: amount / totalPaid, chips: []
    }));
    chips.forEach((chip, index) => {
      const allocation = allocations[index] || allocations.reduce((best, entry) =>
        entry.share * (index + 1) - entry.chips.length > best.share * (index + 1) - best.chips.length
          ? entry : best);
      allocation.chips.push({ chip, index });
    });
    for (const { rec, chips: winnings } of allocations) {
      const target = seatAngleToStackPos(rec.angle);
      let remaining = winnings.length;
      const payoutAmount = rec.payoutPending;
      const finish = () => {
        rec.payoutPending = 0;
        refreshPersonalStack(rec);
        spawnSparkles(target.clone().add(new THREE.Vector3(0, 0.22, 0)), 18, 0xffdf78, 1.35);
      };
      rec.celebrateTimer = 3;
      if (!winnings.length) finish();
      winnings.forEach(({ chip, index }, i) => {
        const origin = DEALER_POT_POS.clone().add(chip.position);
        const landing = target.clone();
        landing.x += (i % 3 - 1) * 0.085;
        landing.z += (Math.floor(i / 3) % 3 - 1) * 0.075;
        launchChipArc(origin, landing, [chip.userData.denomIndex], {
          kind: 'payout',
          scale: STACK_CHIP_SCALE,
          delay: index * 0.045,
          onLaunch: () => potGroup.remove(chip),
          onLand: () => {
            remaining--;
            if (remaining === 0) {
              finish();
            } else {
              rec.payoutPending = Math.round(payoutAmount * remaining / winnings.length);
              refreshPersonalStack(rec);
            }
          }
        });
      });
    }
  }

  function resetChipAnimations() {
    for (const chip of flyingChips) fxGroup.remove(chip.mesh);
    flyingChips.length = 0;
    for (const pile of retiringBets) betsGroup.remove(pile.betChipsGroup);
    retiringBets.clear();
    potGroup.clear();
    potAmountShown = potTarget = sweepingAmount = 0;
    pendingPayout = null;
    dealerCheerTimer = dealerWaveTimer = 0;
  }

  function chipColumns(amount) {
    let remaining = Math.max(0, Math.floor(amount));
    const stacks = [];
    for (let i = 0; remaining > 0 && i < chipMatBank.length; i++) {
      const val = chipMatBank[i].value;
      const count = Math.floor(remaining / val);
      remaining -= count * val;
      if (count > 0) stacks.push({ denomIdx: i, count });
    }
    return stacks;
  }

  function movingDenominations(amount, limit) {
    const columns = chipColumns(amount);
    const chipCount = columns.reduce((sum, column) => sum + column.count, 0);
    const colors = [];
    for (let row = 0; colors.length < Math.min(chipCount, limit); row++) {
      for (const column of columns) {
        if (column.count > row && colors.length < limit) colors.push(column.denomIdx);
      }
    }
    return colors;
  }

  function rebuildChipStacks(group, amount, scale, personal = false) {
    group.clear();
    const stacks = chipColumns(amount).slice(0, personal ? 5 : chipMatBank.length);
    // A consistent height cue lets a single high-denomination chip read as a deep stack.
    const height = Math.min(14, Math.max(Math.min(amount, 5), Math.ceil(Math.log2(amount + 1) * 1.3)));
    const columns = 3;
    const spacing = 0.39 * scale;
    const rows = Math.ceil(stacks.length / columns);
    stacks.forEach((st, idx) => {
      const column = idx % columns;
      const row = Math.floor(idx / columns);
      const rowLength = Math.min(columns, stacks.length - row * columns);
      const x = (column - (rowLength - 1) / 2) * spacing;
      const z = (row - (rows - 1) / 2) * spacing;
      let count = Math.min(st.count, 8);
      if (personal || group === potGroup) count = idx === 0 ? height : Math.min(st.count, height);
      if (group === potGroup) count = Math.min(count, 18 - group.children.length - (stacks.length - idx - 1));
      for (let c = 0; c < count; c++) {
        const chip = createChipMesh(st.denomIdx);
        chip.scale.setScalar(scale);
        chip.position.set(x, (0.024 + c * 0.052) * scale, z);
        group.add(chip);
      }
    });
  }

  function refreshPotChips() {
    const potAmount = Math.max(0, potTarget - sweepingAmount);
    if (potAmount === potAmountShown) return;
    rebuildChipStacks(potGroup, potAmount, 1);
    potAmountShown = potAmount;
  }

  function seatAngleToCardPos(angle) {
    return new THREE.Vector3(
      Math.cos(angle) * (TABLE_RX * 0.76),
      TABLE_TOP_Y + 0.021,
      Math.sin(angle) * (TABLE_RZ * 0.76)
    );
  }

  function seatAngleToBetPos(angle) {
    return new THREE.Vector3(
      Math.cos(angle) * (TABLE_RX * 0.57),
      TABLE_TOP_Y,
      Math.sin(angle) * (TABLE_RZ * 0.57)
    );
  }

  function seatAngleToStackPos(angle) {
    return new THREE.Vector3(
      Math.cos(angle - 0.26) * (TABLE_RX * 0.88),
      TABLE_TOP_Y,
      Math.sin(angle - 0.26) * (TABLE_RZ * 0.88)
    );
  }

  function seatAngleToShowdownPos(angle) {
    const pos = seatAngleToCardPos(angle + 0.03);
    pos.x *= 0.72 / 0.76;
    pos.z *= 0.72 / 0.76;
    // Leave space at both ends of the community row for the larger hole cards.
    if (Math.abs(pos.z - BOARD_Z) < BOARD_CARD_DEPTH && Math.abs(pos.x) > BOARD_SPACING * 2) {
      pos.x = Math.sign(pos.x) * Math.max(2 * BOARD_SPACING + BOARD_CARD_WIDTH / 2 + 0.72, Math.abs(pos.x));
    }
    return pos;
  }

  function seatAngleToButtonPos(angle) {
    return new THREE.Vector3(
      Math.cos(angle + 0.20) * (TABLE_RX * 0.64),
      TABLE_TOP_Y + 0.04,
      Math.sin(angle + 0.20) * (TABLE_RZ * 0.64)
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

  function settlementPayouts(settlement, winnerSeatSet, pot) {
    const payouts = new Map();
    for (const seatIndex of winnerSeatSet) {
      const payout = Number(settlement.payouts?.[seatIndex]);
      const potShare = (settlement.pots ?? []).reduce((total, sidePot) =>
        sidePot.winners?.includes(seatIndex) ? total + (Number(sidePot.amount) || 0) / sidePot.winners.length : total, 0);
      payouts.set(seatIndex, payout > 0 ? payout : potShare || pot / winnerSeatSet.size);
    }
    return payouts;
  }

  function setAvatarFolded(avatarObj, folded) {
    const materials = new Set();
    avatarObj.bodyPivot.traverse(node => {
      if (node.isMesh) materials.add(node.material);
    });
    for (const material of materials) {
      material.userData.originalColor ??= material.color.clone();
      material.color.copy(material.userData.originalColor);
      if (folded) material.color.lerp(new THREE.Color(0x726977), 0.72);
    }
  }

  function removeShowdownMark(mesh) {
    const mark = showdownMarks.get(mesh);
    if (!mark) return;
    mesh.remove(mark.overlay);
    mark.anchor.position.y = mark.baseY;
    showdownMarks.delete(mesh);
  }

  function clearShowdownMarks() {
    for (const mesh of showdownMarks.keys()) removeShowdownMark(mesh);
  }

  function markShowdownCard(mesh, winner, anchor = mesh, boardCard = null) {
    if (showdownMarks.get(mesh)?.winner === winner) return;
    removeShowdownMark(mesh);
    const { width, height, depth } = mesh.geometry.parameters;
    const overlay = placeMesh(mesh, winner ? showdownFrameGeo : showdownShadeGeo,
      winner ? showdownFrameMat : showdownShadeMat, 0, height / 2 + 0.004, 0);
    overlay.rotation.x = -Math.PI / 2;
    overlay.scale.set(width, depth, 1);
    overlay.visible = false;
    showdownMarks.set(mesh, { overlay, anchor, baseY: anchor.position.y, winner, boardCard });
  }

  function animateShowdownMarks(time) {
    showdownFrameMat.opacity = 0.83 + 0.17 * Math.sin(time * 4.2);
    for (const [mesh, mark] of showdownMarks) {
      if (mark.boardCard && mark.boardCard.flipProgress < 1) continue;
      if (mark.winner) {
        mark.anchor.position.y = mark.baseY + 0.16 + 0.023 * Math.sin(time * 3.4 + mesh.position.x);
        if (!mark.overlay.visible) {
          spawnSparkles(mesh.getWorldPosition(new THREE.Vector3()), 9, 0xffdc6d, 1.0);
        }
      }
      mark.overlay.visible = true;
    }
  }

  function clearSeatHoleCards(rec) {
    rec.holeCardsGroup.children.forEach(removeShowdownMark);
    rec.holeCardsGroup.clear();
  }

  function updateSeatHoleCards(rec) {
    const seat = rec.latestSeat;
    const count = !seat.folded && (seat.hasCards || rec.revealedCards?.length) ? rec.landedCards : 0;
    const cards = Array.from({ length: count }, (_, slot) => rec.revealedCards?.[slot] ?? null);
    const key = cards.join('|') + ':' + count + ':' + (rec.revealedCards ? rec.holeCardsGroup.rotation.y : 'normal');
    if (key === rec.cardKey) return;
    rec.cardKey = key;
    clearSeatHoleCards(rec);
    cards.forEach((code, slot) => {
      const mesh = createCardMesh(code, true);
      mesh.userData.cardCode = code;
      if (rec.revealedCards) {
        const yaw = rec.holeCardsGroup.rotation.y;
        const offset = slot === 0 ? -0.33 : 0.33;
        mesh.position.set(offset * Math.cos(yaw), 0.105, offset * Math.sin(yaw));
        mesh.rotation.set(BOARD_TILT_RAD, -yaw, 0, 'YXZ');
        mesh.scale.setScalar(0.94);
      } else {
        mesh.scale.setScalar(0.76);
        cardSlot(slot, mesh.position);
        mesh.rotation.y = slot === 0 ? 0.13 : -0.13;
      }
      rec.holeCardsGroup.add(mesh);
    });
  }

  function removeBoardCard(item) {
    removeShowdownMark(item.mesh);
    boardGroup.remove(item.group, item.shadowPlane);
    item.ring.geometry.dispose();
    item.ringMat.dispose();
  }

  function syncShowdownMarks(showdownBySeat, winnerSeatSet) {
    const winningBestFiveSet = new Set();
    for (const seatIndex of winnerSeatSet) {
      for (const code of showdownBySeat.get(seatIndex)?.bestFive ?? []) winningBestFiveSet.add(code);
    }
    for (const item of boardCardMeshes) {
      markShowdownCard(item.mesh, winningBestFiveSet.has(item.code), item.group, item);
    }
    for (const [seatIndex, rec] of seatRecords) {
      if (!rec.revealedCards) continue;
      for (const mesh of rec.holeCardsGroup.children) {
        markShowdownCard(mesh, winnerSeatSet.has(seatIndex) && winningBestFiveSet.has(mesh.userData.cardCode));
      }
    }
  }

  function syncBoardCards(board, reset) {
    const cards = Array.isArray(board) ? board.slice(0, 5) : [];
    if (reset || cards.length < boardCardMeshes.length) {
      boardCardMeshes.forEach(removeBoardCard);
      boardCardMeshes.length = 0;
    }

    let newCards = 0;
    for (let i = 0; i < cards.length; i++) {
      const code = cards[i];
      if (boardCardMeshes[i]?.code === code) continue;
      if (boardCardMeshes[i]) removeBoardCard(boardCardMeshes[i]);

      const group = new THREE.Group();
      const x = (i - 2) * BOARD_SPACING;
      group.position.set(x, BOARD_Y, BOARD_Z);
      group.rotation.x = BOARD_TILT_RAD;
      const mesh = createCardMesh(code, false, boardCardGeo);
      mesh.visible = false;
      group.add(mesh);
      const shadowPlane = placeMesh(boardGroup, boardShadowGeo, boardShadowMat, x, TABLE_TOP_Y + 0.008, BOARD_Z);
      shadowPlane.rotation.x = -Math.PI / 2;
      shadowPlane.visible = false;
      const ringMat = unlit(0xffe494, {
        transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending
      });
      const ring = placeMesh(group, new THREE.RingGeometry(0.31, 0.405, 40), ringMat, 0, -0.017, 0);
      ring.rotation.x = -Math.PI / 2;
      boardGroup.add(group);
      boardCardMeshes[i] = {
        group, mesh, shadowPlane, ring, ringMat, code, flipProgress: 0, flipDelay: newCards++ * 0.19
      };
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
    updateWater(t);
    animateDeal(t);

    // 1. Anime Dealer animations (idle sway + deal wave + cheer clap + pop-in)
    if (dealerObj) {
      if (dealerPopTimer > 0) {
        dealerPopTimer = Math.max(0, dealerPopTimer - dt);
        const s = easeOutBack(1 - dealerPopTimer / 0.45);
        dealerObj.root.scale.setScalar(0.93 + Math.min(1.025, s) * 0.07);
      } else {
        dealerObj.root.scale.setScalar(1);
      }

      dealerObj.bodyGroup.position.y = Math.sin(t * 2.2) * 0.035;
      dealerObj.headGroup.rotation.x = -0.24;
      dealerObj.headGroup.rotation.z = Math.sin(t * 1.4) * 0.045;
      dealerObj.headGroup.rotation.y = Math.sin(t * 0.9) * 0.08;

      for (const sp of dealerObj.swayParts) {
        sp.node.rotation.z = sp.baseZ + Math.sin(t * 2.1 + sp.side) * 0.07;
      }

      const tossAge = activeToss ? t - activeToss.time : Infinity;
      dealerObj.rightArm.rotation.y = 0;
      if (tossAge < 0.20) {
        const extension = Math.pow(1 - tossAge / 0.20, 0.8);
        dealerObj.rightArm.rotation.set(-0.25 - 1.15 * extension,
          activeToss.yaw * extension, -0.07 + activeToss.yaw * 0.40 * extension, 'YXZ');
        dealerObj.leftArm.rotation.set(-0.28, 0, 0.12);
        dealerObj.headGroup.rotation.y += activeToss.yaw * 0.18 * extension;
      } else if (dealerCheerTimer > 0) {
        dealerCheerTimer = Math.max(0, dealerCheerTimer - dt);
        const elapsed = DEALER_CHEER_DURATION - dealerCheerTimer;
        const clap = (1 - Math.cos(elapsed * 15)) / 2;
        dealerObj.leftArm.rotation.set(-0.83, 0, -0.24 + clap * 1.32, 'XYZ');
        dealerObj.rightArm.rotation.set(-0.83, 0, 0.24 - clap * 1.32, 'XYZ');
        if (elapsed > 2.15) {
          dealerObj.leftArm.rotation.set(-0.31, 0, 0.12);
          dealerObj.rightArm.rotation.set(-1.92, 0, 0.46 + Math.sin(elapsed * 15) * 0.42);
        }
        dealerObj.bodyGroup.position.y = Math.abs(Math.sin(elapsed * 7.5)) * 0.14;
        dealerObj.headGroup.rotation.z += Math.sin(elapsed * 6) * 0.09;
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
      let yOffset = (1 + Math.sin(t * 2.6 + phase)) * 0.012;
      let leanX = 0;
      let headPitch = 0;
      hg.rotation.z = Math.sin(t * 1.6 + phase) * 0.04;

      if (rec.folded) {
        headPitch = 0.36;
        yOffset = 0;
      } else if (rec.celebrateTimer > 0) {
        rec.celebrateTimer = Math.max(0, rec.celebrateTimer - dt);
        yOffset = Math.abs(Math.sin(t * 9.5 + phase)) * 0.38;
        hg.rotation.z = Math.sin(t * 11) * 0.14;
      } else {
        if (rec.isActing) {
          yOffset = Math.abs(Math.sin(t * 5.2)) * 0.16;
        }
      }

      if (rec.leanTimer > 0) {
        rec.leanTimer = Math.max(0, rec.leanTimer - dt);
        leanX = Math.sin((rec.leanTimer / 0.65) * Math.PI) * 0.205;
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

    if (actingRecord) {
      const pulse = 0.7 + 0.28 * Math.sin(t * 5.5);
      turnArc.material.opacity = pulse;
      turnLight.intensity = 1.65 * pulse;
    }

    // 3. Board cards flip & shimmer landing
    for (const item of boardCardMeshes) {
      if (!item || item.flipProgress >= 1) continue;
      if (item.flipDelay > 0) {
        item.flipDelay -= dt;
        continue;
      }
      item.mesh.visible = true;
      item.flipProgress = Math.min(1, item.flipProgress + dt * 2.45);
      const p = easeOutCubic(item.flipProgress);
      item.mesh.rotation.z = Math.PI * (1 - p);
      item.mesh.position.y = Math.sin(p * Math.PI) * 0.47;

      if (item.flipProgress > 0.65) {
        const rp = (item.flipProgress - 0.65) / 0.35;
        item.ringMat.opacity = Math.sin(rp * Math.PI) * 0.72;
        item.ring.scale.setScalar(1 + rp * 0.75);
      }
      if (item.flipProgress >= 1) {
        item.mesh.rotation.z = 0;
        item.mesh.position.y = 0;
        item.ringMat.opacity = 0;
        item.shadowPlane.visible = true;
      }
    }
    animateShowdownMarks(t);

    // Flying betting and payout chips
    for (let i = flyingChips.length - 1; i >= 0; i--) {
      const ch = flyingChips[i];
      if (ch.delay > 0) {
        ch.delay -= dt;
        continue;
      }
      if (!ch.mesh.visible) {
        ch.mesh.visible = true;
        ch.onLaunch?.();
      }
      ch.elapsed += dt;
      const progress = clamp01(ch.elapsed / ch.duration);
      const sliding = ch.kind !== 'bet';
      const u = sliding ? progress * progress * (3 - 2 * progress) : progress;
      const inv = 1 - u;
      if (ch.path) {
        ch.path.getPointAt(u, ch.mesh.position);
      } else {
        ch.mesh.position.set(
          inv * inv * ch.p0.x + 2 * inv * u * ch.p1.x + u * u * ch.p2.x,
          inv * inv * ch.p0.y + 2 * inv * u * ch.p1.y + u * u * ch.p2.y,
          inv * inv * ch.p0.z + 2 * inv * u * ch.p1.z + u * u * ch.p2.z
        );
      }
      ch.mesh.rotation.x = sliding ? 0 : Math.sin(u * Math.PI) * 0.85;
      if (ch.elapsed >= ch.duration) {
        fxGroup.remove(ch.mesh);
        flyingChips.splice(i, 1);
        ch.onLand?.();
      }
    }
    if (showdownRevealDelay > 0) {
      showdownRevealDelay = Math.max(0, showdownRevealDelay - dt);
      if (showdownRevealDelay <= 0 && deferredShowdown) {
        const { showdownBySeat, winnerSeatSet } = deferredShowdown;
        deferredShowdown = null;
        for (const [seatIndex, rec] of seatRecords) {
          if (rec.folded) continue;
          const revealed = showdownBySeat.get(seatIndex)?.holeCards ?? rec.latestSeat?.holeCards ?? null;
          if (!revealed) continue;
          rec.revealedCards = revealed;
          rec.landedCards = 2;
          const pos = seatAngleToPos(rec.angle);
          rec.holeCardsGroup.position.copy(seatAngleToShowdownPos(rec.angle));
          rec.holeCardsGroup.rotation.y = Math.atan2(pos.x, pos.z);
          updateSeatHoleCards(rec);
        }
        syncShowdownMarks(showdownBySeat, winnerSeatSet);
      }
    }
    if (pendingPayout && sweepingAmount === 0 && showdownRevealDelay <= 0) {
      const payouts = pendingPayout;
      pendingPayout = null;
      startPayout(payouts);
    }

    animateActionRipples(dt);

    // Starburst particles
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

    // Ambient motes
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
    scene.background = new THREE.Color(0x0a101d);
    scene.environment = createRoomReflections();
    scene.environmentIntensity = 0.65;
    const w = Math.max(container.clientWidth || 960, 1);
    const h = Math.max(container.clientHeight || 540, 1);
    camera = new THREE.PerspectiveCamera(54, w / h, 0.1, 180);
    fitCamera(camera, w / h);
    renderer.setSize(w, h, false);

    const hemi = new THREE.HemisphereLight(0xffecda, 0x57404e, 1.6);
    scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffebcb, 2.1);
    keyLight.position.set(-4.5, 8.5, 6);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    Object.assign(keyLight.shadow.camera, {
      near: 0.5, far: 29, left: -11.5, right: 11.5, top: 10.5, bottom: -10.5
    });
    keyLight.shadow.camera.updateProjectionMatrix();
    keyLight.shadow.normalBias = 0.022;
    scene.add(keyLight);

    const dealerFill = new THREE.SpotLight(0xffdabe, 53, 12, 0.49, 0.76, 2);
    dealerFill.position.set(1.6, 3.8, DEALER_POS.z + 4.25);
    dealerFill.target.position.set(0, 1.83, DEALER_POS.z);
    scene.add(dealerFill, dealerFill.target);
    const blueRim = new THREE.DirectionalLight(0x809dff, 1.0);
    blueRim.position.set(3, 4, -8);
    scene.add(blueRim);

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
    boardCardGeo = new THREE.BoxGeometry(BOARD_CARD_WIDTH, 0.022, BOARD_CARD_DEPTH);
    const frame = new THREE.Shape();
    frame.moveTo(-0.52, -0.515).lineTo(0.52, -0.515).lineTo(0.52, 0.515).lineTo(-0.52, 0.515).closePath();
    const cutout = new THREE.Path();
    cutout.moveTo(-0.455, -0.466).lineTo(-0.455, 0.466).lineTo(0.455, 0.466).lineTo(0.455, -0.466).closePath();
    frame.holes.push(cutout);
    showdownFrameGeo = new THREE.ShapeGeometry(frame);
    showdownShadeGeo = new THREE.PlaneGeometry(0.987, 0.987);
    showdownFrameMat = unlit(0xffdb58, { transparent: true, depthWrite: false, toneMapped: false });
    showdownShadeMat = unlit(0x182032, { transparent: true, opacity: 0.29, depthWrite: false });
    boardShadowGeo = new THREE.PlaneGeometry(1.12, 1.48);
    boardShadowMat = unlit(0xffffff, {
      map: createBoardShadowTexture(), transparent: true, opacity: 0.36, depthWrite: false
    });
    cardEdgeMat = makeMat(0xf7efe2, 0.6);
    cardBackMat = new THREE.MeshStandardMaterial({
      map: cardBackTex,
      roughness: 0.42,
      metalness: 0.08
    });
    chipGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.048, 20);
    initChipMaterials();

    // Build table & scene layers
    const penthouse = createPenthouse();
    updateWater = penthouse.updateWater;
    turnArc = createTurnArc();
    turnLight = new THREE.PointLight(0xffb845, 0, 2.4, 2);
    scene.add(penthouse.room, createOvalTable(feltTex), turnArc, turnLight);

    seatsGroup = new THREE.Group();
    cardsGroup = new THREE.Group();
    boardGroup = new THREE.Group();
    betsGroup = new THREE.Group();
    stacksGroup = new THREE.Group();
    potGroup = new THREE.Group();
    potGroup.position.copy(DEALER_POT_POS);
    fxGroup = new THREE.Group();
    scene.add(seatsGroup, cardsGroup, boardGroup, betsGroup, stacksGroup, potGroup, fxGroup);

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
      disposeObjects(dealerObj.root);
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

    const count = Math.max(2, Math.min(8, ordered.length));
    const angles = SEAT_ANGLE_TEMPLATES[count] || SEAT_ANGLE_TEMPLATES[8];

    const handChanged = prevSnapshot?.handId !== view.handId;
    const settled = !!view.settlement || view.phase === 'hand_over';
    const showdown = view.settlement?.reason === 'showdown' && view.phase !== 'waiting';
    const ending = settled || view.phase === 'showdown';
    const waiting = view.phase === 'waiting';
    const idle = waiting || ending;
    const wasIdle = prevSnapshot && ['waiting', 'hand_over'].includes(prevSnapshot.phase);
    const startingDeal = !idle && (wasIdle || (handChanged && view.phase === 'preflop'));
    const dealOrder = startingDeal ? getDealingOrder(sorted, view.sbSeat, view.buttonSeat) : [];
    const dealSeats = new Set(dealOrder.map(seat => seat.seatIndex));
    const prevBoardLen = prevSnapshot?.board.length ?? 0;
    const curBoardLen = Array.isArray(view.board) ? view.board.length : 0;
    const sameHand = prevSnapshot && !handChanged && !startingDeal && !wasIdle;
    const nextStreet = view.phase !== prevSnapshot?.phase && ['flop', 'turn', 'river'].includes(view.phase);
    const sweepBets = !waiting && sameHand && ['preflop', 'flop', 'turn', 'river'].includes(prevSnapshot.phase) &&
      (nextStreet || ending);
    const sameStreet = !idle && sameHand && view.phase === prevSnapshot.phase;
    // The engine clears seat action labels when the closing action advances the street.
    const { actions: rippleActions, lastActionSeq } = readRippleActions(
      view, rawSeats, sameHand ? prevSnapshot.lastActionSeq : -1
    );
    const pot = Math.max(0, Math.floor(Number(view.pot) || 0));
    const curSettlementKey = view.settlement && !waiting ? `${view.handId}:${view.settlement.reason || 'end'}` : null;
    const newSettlement = curSettlementKey && curSettlementKey !== prevSnapshot?.settlementKey;
    const winnerSeatSet = new Set(extractWinnerSeats(view.settlement));
    const showdownBySeat = new Map(showdown ? (view.settlement.showdown ?? []).map(result => [result.seatIndex, result]) : []);
    const resetHand = handChanged || startingDeal || waiting;
    if (resetHand) {
      showdownRevealDelay = 0;
      deferredShowdown = null;
      resetChipAnimations();
      clearActionRipples();
      for (const particle of particles) {
        fxGroup.remove(particle.sprite);
        particle.sprite.material.dispose();
      }
      particles.length = 0;
    }
    if (resetHand || showdown) clearDeal();
    if (resetHand || !showdown) clearShowdownMarks();
    if (newSettlement) pendingPayout = settlementPayouts(view.settlement, winnerSeatSet, pot);

    const activeSeatIds = new Set(ordered.map(seat => seat.seatIndex));
    for (const [seatIndex, rec] of seatRecords) {
      if (activeSeatIds.has(seatIndex)) continue;
      seatsGroup.remove(rec.chair);
      disposeObjects(rec.chair);
      clearSeatHoleCards(rec);
      cardsGroup.remove(rec.holeCardsGroup);
      betsGroup.remove(rec.betPile.betChipsGroup);
      stacksGroup.remove(rec.stackChipsGroup);
      seatRecords.delete(seatIndex);
    }

    dealerButtonMesh.visible = false;
    actingRecord = null;
    const pilesToSweep = [];

    const deferReveal = !!(newSettlement && showdown && sweepBets);
    if (deferReveal) {
      showdownRevealDelay = 0.48;
      deferredShowdown = { showdownBySeat, winnerSeatSet };
    }

    ordered.slice(0, 8).forEach((seat, idx) => {
      const angle = angles[idx];
      const avatarType = AVATAR_TYPES.includes(seat.avatar)
        ? seat.avatar : AVATAR_TYPES[seat.seatIndex % AVATAR_TYPES.length];
      let rec = seatRecords.get(seat.seatIndex);
      if (!rec) {
        const chair = createCasinoChair();
        const holeCardsGroup = new THREE.Group();
        const stackChipsGroup = new THREE.Group();
        seatsGroup.add(chair);
        cardsGroup.add(holeCardsGroup);
        stacksGroup.add(stackChipsGroup);
        rec = {
          chair, holeCardsGroup, stackChipsGroup, betPile: createBetPile(),
          stackAmount: 0, payoutPending: 0, leanTimer: 0, celebrateTimer: 0, landedCards: 2
        };
        seatRecords.set(seat.seatIndex, rec);
      }
      if (rec.avatarObj?.type !== avatarType) {
        if (rec.avatarObj) {
          rec.chair.remove(rec.avatarObj.root);
          disposeObjects(rec.avatarObj.root);
        }
        rec.avatarObj = createAnimalAvatar(avatarType);
        rec.avatarObj.root.position.set(0, SEAT_CUSHION_TOP_Y, 0.18);
        rec.avatarObj.root.updateMatrixWorld(true);
        rec.avatarBounds = new THREE.Box3().setFromObject(rec.avatarObj.bodyPivot).expandByScalar(0.12);
        rec.chair.add(rec.avatarObj.root);
        rec.folded = false;
      }
      if (resetHand) {
        rec.landedCards = dealSeats.has(seat.seatIndex) ? 0 : 2;
        rec.leanTimer = 0;
        rec.celebrateTimer = 0;
        rec.payoutPending = 0;
        rec.betPile.incoming = 0;
      }

      rec.angle = angle;
      rec.latestSeat = seat;
      const canRevealNow = showdown && !seat.folded && showdownRevealDelay <= 0;
      rec.revealedCards = canRevealNow
        ? showdownBySeat.get(seat.seatIndex)?.holeCards ?? seat.holeCards ?? null : null;
      if (rec.revealedCards) rec.landedCards = 2;
      if (newSettlement) rec.payoutPending = pendingPayout.get(seat.seatIndex) ?? 0;
      const pos = seatAngleToPos(angle);
      rec.chair.position.copy(pos);
      rec.chair.rotation.y = Math.atan2(-pos.x, -pos.z);
      rec.holeCardsGroup.position.copy(rec.revealedCards ? seatAngleToShowdownPos(angle) : seatAngleToCardPos(angle));
      rec.holeCardsGroup.rotation.y = Math.atan2(pos.x, pos.z);
      const betPos = seatAngleToBetPos(angle);
      rec.stackChipsGroup.position.copy(seatAngleToStackPos(angle));
      rec.isActing = !idle && !seat.folded && view.actingSeat === seat.seatIndex;
      if (rec.isActing) actingRecord = rec;

      if (rec.folded !== !!seat.folded) {
        rec.folded = !!seat.folded;
        setAvatarFolded(rec.avatarObj, rec.folded);
      }
      const streetBet = Number(seat.streetBet) || 0;
      const betAmount = idle ? 0 : streetBet;
      const prevSeat = sameHand ? prevSnapshot.seatsByIdx.get(seat.seatIndex) : null;
      if (prevSeat && !waiting) {
        const logged = rippleActions.get(seat.seatIndex);
        if (logged) logged.forEach((action, index) => spawnActionRipple(betPos, action, index * 0.17));
        else {
          const action = detectSeatRipple(seat, prevSeat, sameStreet);
          if (action) spawnActionRipple(betPos, action);
        }
      }
      if (sweepBets && prevSeat) {
        // A closing call can arrive in the same update as the reset of streetBet.
        const pile = rec.betPile;
        const committedDelta = (Number(seat.totalCommitted) || 0) - prevSeat.totalCommitted;
        const closingAmount = Math.max(0, pile.amount + committedDelta - (nextStreet ? streetBet : 0),
          ending ? streetBet : 0);
        if (closingAmount > 0) {
          const added = closingAmount - pile.amount;
          pile.amount = closingAmount;
          if (added > 0) launchBet(rec, pile, added);
          refreshBetPile(pile);
          retiringBets.add(pile);
          pilesToSweep.push(pile);
          rec.betPile = createBetPile();
        }
      }
      const pile = rec.betPile;
      pile.betChipsGroup.position.copy(betPos);
      const added = betAmount - pile.amount;
      pile.amount = betAmount;
      if (sameStreet && prevSeat && added > 0) launchBet(rec, pile, added);
      refreshBetPile(pile);
      refreshPersonalStack(rec);

      updateSeatHoleCards(rec);
      if (seat.isButton || view.buttonSeat === seat.seatIndex) {
        dealerButtonMesh.visible = true;
        dealerButtonMesh.position.copy(seatAngleToButtonPos(angle));
      }
    });

    turnArc.visible = !!actingRecord;
    turnLight.intensity = 0;
    if (actingRecord) {
      aimTurnArc(turnArc, actingRecord.angle);
      const { angle } = actingRecord;
      turnLight.position.set((TABLE_RX - 0.07) * Math.cos(angle), 1.42, (TABLE_RZ - 0.07) * Math.sin(angle));
    }
    queueSweeps(pilesToSweep);
    if (startingDeal) queueDeal(dealOrder);
    if (curBoardLen > (handChanged ? 0 : prevBoardLen)) dealerWaveTimer = 0.85;

    syncBoardCards(waiting ? [] : view.board, resetHand);
    if (showdown && showdownRevealDelay <= 0) syncShowdownMarks(showdownBySeat, winnerSeatSet);
    const sumStreetBets = rawSeats.reduce((sum, seat) => sum + (Number(seat.streetBet) || 0), 0);
    if (waiting) potTarget = 0;
    else if (!ending) potTarget = Math.max(0, pot - sumStreetBets);
    else if (pendingPayout || !curSettlementKey) potTarget = pot;
    refreshPotChips();

    // Save snapshot for next diff
    const seatsByIdx = new Map();
    for (const s of ordered) {
      seatsByIdx.set(s.seatIndex, {
        totalCommitted: Number(s.totalCommitted) || 0,
        streetBet: Number(s.streetBet) || 0,
        lastAction: s.lastAction ?? null,
        lastActionType: s.lastActionType ?? null,
        allIn: Boolean(s.allIn)
      });
    }
    prevSnapshot = {
      handId: view.handId,
      phase: view.phase,
      board: Array.isArray(view.board) ? [...view.board] : [],
      settlementKey: curSettlementKey,
      lastActionSeq,
      seatsByIdx
    };
  }

  function resize() {
    if (!initialized || !container || !renderer || !camera) return;
    const w = Math.max(container.clientWidth || 1, 1);
    const h = Math.max(container.clientHeight || 1, 1);
    fitCamera(camera, w / h);
    renderer.setSize(w, h, false);
  }

  function getAnchors() {
    if (!initialized || !camera || !container) return null;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return null;

    camera.updateMatrixWorld();
    function projectToContainer(worldVec3) {
      const v = worldVec3.clone().project(camera);
      const x = (v.x + 1) * width / 2;
      const y = (1 - v.y) * height / 2;
      return {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        visible: v.z >= -1 && v.z <= 1 && x >= -40 && x <= width + 40 && y >= -40 && y <= height + 40
      };
    }

    const seats = {};
    for (const [seatIndex, rec] of seatRecords) {
      const pos = seatAngleToPos(rec.angle);
      pos.x += Math.cos(rec.angle) * 0.48;
      pos.y = -0.18;
      pos.z += Math.sin(rec.angle) * 0.48;
      const basePt = projectToContainer(pos);

      const headPos = seatAngleToPos(rec.angle);
      headPos.y = 2.82;
      const headPt = projectToContainer(headPos);

      const betPos = seatAngleToBetPos(rec.angle);
      betPos.y = TABLE_TOP_Y + 0.16;
      const betPt = projectToContainer(betPos);

      seats[seatIndex] = {
        x: basePt.x,
        y: basePt.y,
        visible: basePt.visible,
        headX: headPt.x,
        headY: headPt.y,
        betX: betPt.x,
        betY: betPt.y,
        betVisible: betPt.visible
      };
    }
    const potAnchor = DEALER_POT_POS.clone();
    potAnchor.y = TABLE_TOP_Y + 0.42;
    const myEdge = new THREE.Vector3(0, TABLE_TOP_Y + 0.05, TABLE_OUTER_RZ * 0.94);
    return {
      dealerPot: projectToContainer(potAnchor),
      dealerSpeech: projectToContainer(DEALER_SPEECH_POS),
      myEdge: projectToContainer(myEdge),
      seats,
      width,
      height,
      webgl: true
    };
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
      clearActionRipples();
      clearShowdownMarks();
      const resources = new Set([
        feltTex, cardBackTex, starTex, dealerBtnTex, cardGeo, boardCardGeo, boardShadowGeo,
        boardShadowMat, boardShadowMat.map, cardEdgeMat, cardBackMat, chipGeo,
        showdownFrameGeo, showdownShadeGeo, showdownFrameMat, showdownShadeMat,
        scene.environment, ...Object.values(dealerFaceTextures)
      ]);
      for (const material of cardFaceCache.values()) resources.add(material).add(material.map);
      for (const { mats } of chipMatBank) {
        for (const material of mats) {
          resources.add(material);
          if (material.map) resources.add(material.map);
        }
      }
      disposeObjects(scene, true, resources);
    }
    cardFaceCache.clear();
    feltTex = cardBackTex = starTex = dealerBtnTex = dealerFaceTextures = null;
    cardGeo = cardEdgeMat = cardBackMat = chipGeo = chipMatBank = null;
    boardCardGeo = boardShadowGeo = boardShadowMat = null;
    showdownFrameGeo = showdownShadeGeo = showdownFrameMat = showdownShadeMat = null;

    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      renderer = null;
    }

    seatRecords.clear();
    boardCardMeshes.length = 0;
    flyingCards.length = 0;
    flyingChips.length = 0;
    retiringBets.clear();
    particles.length = 0;
    prevSnapshot = null;
    potAmountShown = potTarget = sweepingAmount = 0;
    pendingPayout = null;
    dealerCheerTimer = dealerWaveTimer = dealerPopTimer = 0;
    dealerObj = activeToss = actingRecord = null;
    turnArc = turnLight = ambientMotes = updateWater = null;
    betsGroup?.clear();
    stacksGroup?.clear();
    stacksGroup = null;
    seatsGroup = cardsGroup = boardGroup = betsGroup = potGroup = fxGroup = dealerButtonMesh = null;
    clock = null;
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
    dispose,
    getAnchors
  };
}

if (typeof window !== 'undefined') {
  window.HoldLab3D = createSceneController();
}

export default createSceneController;
