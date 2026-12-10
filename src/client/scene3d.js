import * as THREE from './vendor/three.module.js';

/**
 * HoldLab v0.6 — 3D Table, Animal Avatars, Anime Dealers & Animation Engine
 * Exposes window.HoldLab3D for the game client.
 * Textures are painted locally.
 */

const AVATAR_TYPES = ['bear', 'shark', 'lion', 'shiba', 'fox', 'rabbit'];
const DEALER_TYPES = ['miku', 'sakura', 'yuki'];
const DEALER_PALETTES = {
  miku: {
    hair: 0x2ca9ac, shadow: 0x176570, highlight: 0x72d8cb, vest: 0x202e3d, silk: 0x117f86,
    iris: '#227f8e', glint: '#94f2e1', brow: '#477376', blush: '#ef9aaaac'
  },
  sakura: {
    hair: 0xd682a2, shadow: 0x9e4f77, highlight: 0xf8b4c4, vest: 0x392338, silk: 0x9a3f61,
    iris: '#a94a76', glint: '#ffc4b8', brow: '#9e5b73', blush: '#ed899da8'
  },
  yuki: {
    hair: 0xb7c5df, shadow: 0x7d92ba, highlight: 0xe2eafb, vest: 0x232b43, silk: 0x5269a5,
    iris: '#455fa8', glint: '#a9e9ff', brow: '#6c6c89', blush: '#eb8daea8'
  }
};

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

function createDealerFaceTexture(palette, openness) {
  return paintedTexture(512, 512, (ctx, width, height) => {
    const oval = (x, y, rx, ry, color, angle = 0) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, angle, 0, TAU);
      ctx.fill();
    };
    ctx.fillStyle = '#ffdfd0';
    ctx.fillRect(0, 0, width, height);
    const porcelain = ctx.createRadialGradient(256, 229, 35, 256, 259, 170);
    porcelain.addColorStop(0, '#fff2e8');
    porcelain.addColorStop(1, '#fff2e800');
    ctx.fillStyle = porcelain;
    ctx.fillRect(0, 0, width, height);

    for (const side of [-1, 1]) {
      const cheekX = 256 + side * 111;
      const cheek = ctx.createRadialGradient(cheekX, 301, 1, cheekX, 301, 34);
      cheek.addColorStop(0, palette.blush);
      cheek.addColorStop(1, '#ee8c9c00');
      oval(cheekX, 301, 34, 17, cheek, side * -0.1);

      ctx.save();
      ctx.translate(256 + side * 81, 256);
      ctx.scale(side * 1.19, 1.22);
      ctx.lineCap = 'round';
      ctx.strokeStyle = palette.brow;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-29, -46);
      ctx.quadraticCurveTo(1, -57, 27, -43);
      ctx.stroke();

      // Compress the painted iris and highlights into a closed lash line.
      ctx.scale(1, openness);
      const outline = new Path2D();
      outline.moveTo(-34, 1);
      outline.bezierCurveTo(-27, -31, 14, -39, 36, -8);
      outline.bezierCurveTo(31, 21, -12, 36, -34, 1);
      const whites = ctx.createLinearGradient(0, -31, 0, 29);
      whites.addColorStop(0, '#c6bad4');
      whites.addColorStop(0.77, '#fff9f4');
      ctx.fillStyle = whites;
      ctx.fill(outline);

      ctx.save();
      ctx.clip(outline);
      const iris = ctx.createLinearGradient(0, -28, 0, 27);
      iris.addColorStop(0, '#211a34');
      iris.addColorStop(0.50, palette.iris);
      iris.addColorStop(1, palette.glint);
      oval(-3, -2, 23, 30, '#30263c');
      oval(-3, -2, 20, 27, iris);
      oval(-4, -7, 10, 17, '#32253d');
      for (const x of [-16, -10, 5, 12]) oval(x, 15, 1.5, 4, '#fff1cf9c', x * 0.031);
      oval(-11, -13, 7, 8, '#fffaf3', -0.4);
      oval(9, 7, 4, 4, '#ffffff');
      ctx.restore();

      ctx.strokeStyle = '#a66576';
      ctx.lineWidth = 2;
      ctx.stroke(outline);
      ctx.fillStyle = '#302032';
      ctx.beginPath();
      ctx.moveTo(-34, 2);
      ctx.bezierCurveTo(-25, -37, 16, -44, 36, -12);
      ctx.quadraticCurveTo(41, -12, 45, -22);
      ctx.quadraticCurveTo(44, -4, 34, -1);
      ctx.bezierCurveTo(14, -30, -22, -28, -34, 2);
      ctx.fill();
      ctx.restore();

      if (openness < 0.1) {
        ctx.strokeStyle = '#583144';
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(256 + side * 41, 256);
        ctx.quadraticCurveTo(256 + side * 81, 275, 256 + side * 124, 254);
        ctx.stroke();
      }
    }

    oval(258, 293, 5, 2.5, '#da9a87', -0.31);
    oval(255, 288, 4, 2, '#fff7ed', -0.31);
    oval(256, 329, 13, 3, '#efa79170');
    ctx.strokeStyle = '#a94860';
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(239, 317);
    ctx.bezierCurveTo(246, 322, 266, 325, 273, 315);
    ctx.stroke();
  });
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

function createPenthouseGlow() {
  const bloom = paintedTexture(96, 96, (ctx, w, h) => {
    const glow = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    glow.addColorStop(0, '#ffffffcf');
    glow.addColorStop(0.25, '#ffffff60');
    glow.addColorStop(1, '#ffffff00');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  });
  return (parent, x, y, z, scale, color, opacity) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      color, map: bloom, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    sprite.position.set(x, y, z);
    sprite.scale.set(scale, scale, 1);
    parent.add(sprite);
    return sprite;
  };
}

function createCityWindows(anisotropy) {
  const rng = randomSequence(731);
  const map = paintedTexture(128, 256, (ctx, width, height) => {
    ctx.fillStyle = '#29384e';
    ctx.fillRect(0, 0, width, height);
    for (let y = 0; y < height; y += 16) {
      ctx.fillStyle = '#445568';
      ctx.fillRect(0, y + 13, width, 1);
      for (let x = 0; x < width; x += 16) {
        const light = rng();
        ctx.fillStyle = light > 0.83 ? '#fff5dc' : light > 0.38 ? '#8eabc0' : '#304154';
        ctx.fillRect(x + 2, y + 3, 11, 8);
        ctx.fillStyle = light > 0.83 ? '#c9d4d9' : '#52677d';
        ctx.fillRect(x + 11, y + 3, 2, 8);
      }
    }
  });
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = Math.min(anisotropy, 4);
  return map;
}

// Loft a cross-section through [height, width, depth, rotation] profiles.
function cityLoft(section, levels, repeats, shadeFaces = false, columns = 1) {
  const positions = [];
  const uvs = [];
  const colors = [];
  const indices = [];
  const count = section.length;
  const distances = [0];
  for (let side = 0; side < count; side++) {
    const [ax, az] = section[side];
    const [bx, bz] = section[(side + 1) % count];
    distances.push(distances[side] + Math.hypot(bx - ax, bz - az));
  }
  const uScale = columns / distances[count];
  const top = levels.at(-1)[0];
  const put = (point, [y, width, depth, turn = 0], u, v, shade) => {
    const x = point[0] * width;
    const z = point[1] * depth;
    const sin = Math.sin(turn);
    const cos = Math.cos(turn);
    positions.push(x * cos + z * sin, y, z * cos - x * sin);
    uvs.push(u, v);
    colors.push(shade, shade, shade);
  };
  for (let side = 0; side < count; side++) {
    const a = section[side];
    const b = section[(side + 1) % count];
    const faceAngle = Math.atan2(a[1] - b[1], b[0] - a[0]);
    for (const [row, level] of levels.entries()) {
      const start = positions.length / 3;
      const v = level[0] / top * repeats;
      const shade = shadeFaces ? 0.73 + 0.24 * Math.cos(faceAngle - 0.48 + (level[3] ?? 0)) : 1;
      put(a, level, distances[side] * uScale, v, shade);
      put(b, level, distances[side + 1] * uScale, v, shade);
      if (row > 0) indices.push(start - 2, start - 1, start, start, start - 1, start + 1);
    }
  }
  const roof = positions.length / 3;
  for (const point of section) put(point, levels.at(-1), 0, 0, 0.57);
  for (let side = 1; side < count - 1; side++) indices.push(roof, roof + side, roof + side + 1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  return geometry;
}

function createHuangpuWater(city, time, waterY, bankZ, reflections) {
  const width = 108;
  const map = paintedTexture(512, 4, (ctx, w, h) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (const [x, radius, color] of reflections) {
      const center = (x / width + 0.5) * w;
      const span = radius / width * w;
      const gradient = ctx.createLinearGradient(center - span, 0, center + span, 0);
      gradient.addColorStop(0, '#' + color + '00');
      gradient.addColorStop(0.5, '#' + color);
      gradient.addColorStop(1, '#' + color + '00');
      ctx.fillStyle = gradient;
      ctx.fillRect(center - span, 0, span * 2, h);
    }
  });
  const depth = 20;
  const material = new THREE.ShaderMaterial({
    uniforms: { time, reflections: { value: map } },
    vertexShader: `
      varying vec2 surface;
      void main() {
        surface = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float time;
      uniform sampler2D reflections;
      varying vec2 surface;
      void main() {
        float x = surface.x * 108.0;
        float d = 1.0 - surface.y;
        float wave = sin(d * 189.0 + sin(x * 0.83 + d * 36.0) * 1.7 - time * 2.1);
        float chop = sin(d * 435.0 - x * 1.7 + sin(x * 1.6 - d * 86.0) * 1.2 + time * 2.7);
        float ripple = 0.45 + 0.27 * wave + 0.19 * chop;
        float refX = surface.x + (0.004 * wave + 0.002 * chop) * (1.0 + 2.0 * d);
        vec3 neon = texture2D(reflections, vec2(refX, 0.5)).rgb;
        float falloff = exp(-4.7 * d);
        float quay = cos(x * 4.52 + 0.40 * wave + 0.27 * chop);
        float bank = pow(max(0.0, quay), 9.0) * exp(-68.0 * d);
        vec3 color = vec3(0.005, 0.013, 0.028) + ripple * vec3(0.005, 0.009, 0.014);
        color += neon * ripple * falloff * 0.67 + bank * vec3(0.24, 0.11, 0.04);
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`
  });
  const water = placeMesh(city, new THREE.PlaneGeometry(width, depth), material, 0, waterY, bankZ + depth / 2);
  water.rotation.x = -Math.PI / 2;
}

function createRiverBoat(city, waterY, lightColor, direction) {
  const boat = new THREE.Group();
  city.add(boat);
  const hull = new THREE.Shape();
  hull.moveTo(-1.02, -0.28);
  hull.quadraticCurveTo(-1.23, -0.26, -1.23, 0);
  hull.quadraticCurveTo(-1.23, 0.26, -1.02, 0.28);
  hull.lineTo(0.67, 0.28);
  hull.quadraticCurveTo(1.14, 0.25, 1.33, 0);
  hull.quadraticCurveTo(1.14, -0.25, 0.67, -0.28);
  hull.closePath();
  const hullMesh = placeMesh(boat, new THREE.ExtrudeGeometry(hull, {
    depth: 0.12, bevelEnabled: false, curveSegments: 5
  }), unlit(0x263247), 0, -0.045, 0);
  hullMesh.rotation.x = -Math.PI / 2;
  const light = unlit(lightColor);
  const roof = unlit(0x556577);
  box(boat, light, -0.18, 0.16, 0, 1.57, 0.14, 0.40);
  box(boat, roof, -0.18, 0.242, 0, 1.65, 0.045, 0.46);
  box(boat, light, -0.29, 0.31, 0, 1.12, 0.09, 0.31);
  box(boat, roof, -0.29, 0.365, 0, 1.21, 0.045, 0.38);
  box(boat, unlit(0xe6fbff), 1.05, 0.10, 0, 0.10, 0.068, 0.14);

  const wake = new THREE.BufferGeometry();
  wake.setAttribute('position', new THREE.Float32BufferAttribute([
    -1.08, 0.015, 0, -5.1, 0.015, 1.10, -5.1, 0.015, -1.10
  ], 3));
  wake.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0.5, 1, 1, 1, 0], 2));
  const foam = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, transparent: true, depthWrite: false,
    uniforms: { phase: { value: 0 }, tint: { value: new THREE.Color(lightColor) } },
    vertexShader: `
      varying vec2 surface;
      void main() {
        surface = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float phase;
      uniform vec3 tint;
      varying vec2 surface;
      void main() {
        float u = surface.x;
        float v = abs(surface.y - 0.5);
        float crest = exp(-90.0 * abs(v - u * 0.39));
        float trail = exp(-24.0 * v) * 0.38;
        float ripple = 0.56 + 0.44 * sin(u * 64.0 - phase * 4.0);
        gl_FragColor = vec4(mix(vec3(0.20, 0.39, 0.54), tint, 0.39),
          (crest + trail) * ripple * (1.0 - u) * 0.72);
        #include <colorspace_fragment>
      }`
  });
  placeMesh(boat, wake, foam, 0, 0, 0).renderOrder = 1;
  boat.position.y = waterY + 0.025;
  boat.rotation.y = direction < 0 ? Math.PI : 0;
  return { boat, phase: foam.uniforms.phase };
}

function createSkyline(room, anisotropy, addGlow) {
  const city = new THREE.Group();
  // Fit the river and the rooftops inside the existing window's vertical sightlines.
  city.scale.y = 0.64;
  city.position.y = 0.45;
  room.add(city);
  const rng = randomSequence(716);
  const time = { value: 0 };
  const waterY = -8.9;
  const bankY = waterY + 0.32;
  const bankZ = -24.5;
  const map = createCityWindows(anisotropy);
  const octagon = [
    [-0.38, 0.5], [0.38, 0.5], [0.5, 0.38], [0.5, -0.38],
    [0.38, -0.5], [-0.38, -0.5], [-0.5, -0.38], [-0.5, 0.38]
  ];
  const round = Array.from({ length: 48 }, (_, i) => {
    const angle = i / 48 * TAU;
    const radius = 0.48 + 0.065 * Math.cos(angle * 3);
    return [Math.sin(angle) * radius, Math.cos(angle) * radius];
  });
  const facade = (color, options = {}) => {
    const material = unlit(color, { map, vertexColors: true, toneMapped: false, ...options });
    material.onBeforeCompile = shader => {
      shader.uniforms.cityTime = time;
      shader.vertexShader = 'varying float facadeDepth;\n' + shader.vertexShader.replace(
        '#include <project_vertex>', '#include <project_vertex>\nfacadeDepth = -mvPosition.z;'
      );
      shader.fragmentShader = 'uniform float cityTime;\nvarying float facadeDepth;\n' +
        shader.fragmentShader.replace('#include <color_fragment>', `
          #include <color_fragment>
          vec2 pane = floor(vMapUv * vec2(8.0, 16.0));
          float seed = fract(sin(dot(pane, vec2(12.9898, 78.233))) * 43758.5453);
          float flicker = smoothstep(0.80, 0.99, sin(cityTime * 1.1 + seed * 47.0));
          diffuseColor.rgb *= 1.0 + 0.58 * flicker * step(0.72, seed);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.039, 0.057, 0.096),
            smoothstep(36.0, 82.0, facadeDepth) * 0.8);
        `);
    };
    return material;
  };
  const loft = (material, section, levels, repeats, x, y, z, shade = true) =>
    placeMesh(city, cityLoft(section, levels, repeats, shade, 2.5), material, x, y, z);
  const glassBlue = facade(0x82c6ff);
  const glassGold = facade(0xffcd79);
  const glassCyan = facade(0x79eaff);
  const glassViolet = facade(0xb5bfff);
  const goldEdge = unlit(0xffcc79, { toneMapped: false });
  const darkGold = unlit(0xa77753);
  const coolEdge = unlit(0x8addeb, { toneMapped: false });
  const foundation = unlit(0x222a3d, { toneMapped: false });
  const lights = [];

  const sky = paintedTexture(32, 256, (ctx, w, h) => {
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, '#060b1d');
    gradient.addColorStop(0.47, '#111b34');
    gradient.addColorStop(0.72, '#314064');
    gradient.addColorStop(0.87, '#20283f');
    gradient.addColorStop(1, '#111829');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  });
  placeMesh(city, new THREE.PlaneGeometry(260, 150), unlit(0xffffff, {
    map: sky, toneMapped: false
  }), 0, -51, -85);

  box(city, foundation, 0, bankY - 0.16, bankZ - 20, 108, 0.32, 40);
  box(city, unlit(0x806746), 0, bankY + 0.01, bankZ - 0.45, 108, 0.05, 0.95);
  box(city, unlit(0xd6a66e), 0, bankY - 0.07, bankZ + 0.015, 108, 0.027, 0.04);

  const matrix = new THREE.Matrix4();
  const roads = [[0, -4.35, 102, 0.39], [0, -11.6, 101, 0.47], [0, -20.9, 98, 0.34]];
  for (let i = -8; i <= 8; i++) {
    roads.push([i * 5.5 + (rng() - 0.5) * 2.2, -8.2, 0.24 + rng() * 0.28, 10 + rng() * 9]);
  }
  const asphalt = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
    unlit(0x313448, { toneMapped: false }), roads.length);
  roads.forEach(([x, z, w, d], i) => {
    asphalt.setMatrixAt(i, matrix.makeScale(w, 0.008, d).setPosition(x, bankY + 0.006, bankZ + z));
  });
  city.add(asphalt);

  const rowLength = 70;
  const quayLights = new THREE.InstancedMesh(new THREE.BoxGeometry(0.13, 0.09, 0.065), goldEdge, rowLength);
  for (let i = 0; i < rowLength; i++) {
    matrix.makeTranslation((i - (rowLength - 1) / 2) * 1.39, bankY + 0.11, bankZ - 0.07);
    quayLights.setMatrixAt(i, matrix);
  }
  city.add(quayLights);

  const buildings = [];
  for (let row = 0; row < 3; row++) {
    const count = [37, 35, 28][row];
    for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * (2.6 + row * 0.51) + (rng() - 0.5) * 1.54;
      buildings.push({
        x, z: bankZ - 1.0 - row * 6.1 - rng() * (1.8 + row * 1.4),
        w: 0.65 + rng() * 1.65, d: 0.7 + rng() * 1.85,
        h: row === 0 ? 0.24 + rng() * 0.63 : 0.7 + rng() * (1.65 + 0.55 * row)
      });
    }
  }
  const distant = new THREE.InstancedMesh(cityLoft(octagon, [
    [0, 1, 1], [0.76, 1, 1], [0.83, 0.85, 0.85], [1, 0.78, 0.78]
  ], 0.88, true, 1.7), facade(0xffffff), buildings.length);
  const tints = [0x607aa5, 0x808cb7, 0xb29c81, 0x52728a, 0x686799].map(color => new THREE.Color(color));
  buildings.forEach(({ x, z, w, h, d }, i) => {
    matrix.makeScale(w, h, d).setPosition(x, bankY, z);
    distant.setMatrixAt(i, matrix);
    distant.setColorAt(i, tints[i % tints.length]);
  });
  city.add(distant);

  function beacon(x, y, z, color, phase) {
    const lens = addGlow(city, x, y, z, 0.28, color, 0.66);
    lens.renderOrder = 1;
    lights.push({ lens, phase });
  }

  // West of the Pearl, blue glass and gold-lit framing.
  loft(glassBlue, octagon, [
    [0, 2.48, 1.82], [0.50, 2.48, 1.82], [0.68, 2.10, 1.50],
    [5.36, 2.10, 1.50, 0.13], [5.68, 1.50, 1.05, 0.13]
  ], 2.5, -13.1, bankY, -27.0);
  loft(glassGold, octagon, [
    [0, 1.70, 1.45], [4.23, 1.60, 1.37], [4.53, 1.41, 1.28], [4.72, 1.28, 1.14]
  ], 2.3, -10.5, bankY, -28.5);
  loft(goldEdge, octagon, [[0, 1.63, 1.39], [0.055, 1.60, 1.37]], 1, -10.5, bankY + 4.24, -28.5, false);
  beacon(-13.1, bankY + 5.72, -26.8, 0x9dcaff, 0.2);

  // Oriental Pearl's tripod, paired observation spheres and broadcast mast.
  const pearlX = -7.95;
  const pearlZ = -26.4;
  const pearlGlass = facade(0xfca944, { vertexColors: false });
  const ribs = unlit(0xffc781);
  const orb = new THREE.SphereGeometry(1, 32, 20);
  const vec = (x, y, z) => new THREE.Vector3(pearlX + x, bankY + y, pearlZ + z);
  for (let i = 0; i < 3; i++) {
    const angle = i / 3 * TAU;
    const x = Math.sin(angle);
    const z = Math.cos(angle);
    beam(city, ribs, vec(x * 1.27, 0, z * 1.0), vec(x * 0.18, 2.52, z * 0.18), 0.075);
    beam(city, darkGold, vec(x * 0.21, 2.40, z * 0.21), vec(x * 0.12, 5.72, z * 0.12), 0.087);
  }
  const ring = new THREE.TorusGeometry(1, 0.022, 6, 40);
  for (const [height, radius] of [[2.64, 0.81], [5.40, 0.58], [6.28, 0.21]]) {
    placeMesh(city, orb, pearlGlass, pearlX, bankY + height, pearlZ).scale.set(radius, radius * 0.86, radius);
    const band = placeMesh(city, ring, goldEdge, pearlX, bankY + height, pearlZ);
    band.scale.setScalar(radius * 1.01);
    band.rotation.x = Math.PI / 2;
  }
  const mast = new THREE.LatheGeometry([
    [0.12, 0], [0.12, 0.24], [0.07, 0.25], [0.07, 0.52], [0.026, 0.53], [0.014, 1]
  ].map(point => new THREE.Vector2(...point)), 12);
  placeMesh(city, mast, goldEdge, pearlX, bankY + 6.27, pearlZ);
  beacon(pearlX, bankY + 7.29, pearlZ, 0xff934f, 2.1);

  // The Convention Center's ribbed emerald globes rise from a shared podium.
  const domeZ = -25.63;
  const domeGreen = facade(0x55dba6, { vertexColors: false });
  const domeRib = unlit(0x387e70);
  const dome = new THREE.SphereGeometry(1, 32, 16, 0, TAU, 0, Math.PI * 0.62);
  const conventionX = -3.65;
  loft(glassCyan, octagon, [[0, 3.64, 1.72], [0.32, 3.48, 1.60]], 0.25, conventionX, bankY, domeZ);
  for (const [x, r] of [[conventionX - 0.81, 0.79], [conventionX + 0.78, 0.61]]) {
    placeMesh(city, dome, domeGreen, x, bankY + 0.48, domeZ).scale.set(r, r, r);
    for (let i = 0; i < 4; i++) {
      const meridian = placeMesh(city, ring, domeRib, x, bankY + 0.49, domeZ);
      meridian.rotation.y = i * Math.PI / 4;
      meridian.scale.setScalar(r * 0.995);
    }
  }

  // Jin Mao's eight setbacks and the illuminated pagoda eaves.
  const jinX = 1.38;
  const jinZ = -27.0;
  const pagoda = [[0, 1.82, 1.55], [2.72, 1.73, 1.46]];
  for (let i = 0; i < 8; i++) {
    const y = 2.72 + i * 0.51;
    const w = 1.72 - i * 0.16;
    pagoda.push([y + 0.025, w * 1.09, w * 0.90], [y + 0.11, w * 1.09, w * 0.90],
      [y + 0.19, w * 0.94, w * 0.79], [y + 0.51, w * 0.92, w * 0.78]);
    loft(goldEdge, octagon, [[0, w * 1.09, w * 0.90], [0.032, w * 1.10, w * 0.91]],
      1, jinX, bankY + y + 0.081, jinZ, false);
  }
  loft(glassGold, octagon, pagoda, 3.3, jinX, bankY, jinZ);
  placeMesh(city, mast, goldEdge, jinX, bankY + 6.68, jinZ).scale.set(0.8, 0.74, 0.8);
  beacon(jinX, bankY + 7.44, jinZ, 0xffdfa2, 3.6);

  // SWFC's narrowing slab meets a genuinely open trapezoid at its crown.
  const swfcX = 4.49;
  const swfcZ = -28.0;
  loft(glassCyan, octagon, [
    [0, 2.06, 1.71], [1.2, 2.06, 1.71], [4.8, 1.81, 1.38], [7.27, 1.59, 0.74]
  ], 3.6, swfcX, bankY, swfcZ);
  const crown = new THREE.Shape();
  crown.moveTo(-0.79, 0);
  crown.lineTo(0.79, 0);
  crown.lineTo(0.74, 1.36);
  crown.lineTo(-0.74, 1.36);
  crown.closePath();
  const aperture = new THREE.Path();
  aperture.moveTo(-0.39, 0.32);
  aperture.lineTo(-0.49, 1.10);
  aperture.lineTo(0.49, 1.10);
  aperture.lineTo(0.39, 0.32);
  aperture.closePath();
  crown.holes.push(aperture);
  placeMesh(city, new THREE.ExtrudeGeometry(crown, {
    depth: 0.53, bevelEnabled: true, bevelSegments: 1, steps: 1, bevelSize: 0.028, bevelThickness: 0.028
  }), [unlit(0x59aebd), unlit(0x2f7189)], swfcX, bankY + 7.24, swfcZ - 0.27);
  box(city, coolEdge, swfcX, bankY + 8.43, swfcZ + 0.29, 1.45, 0.034, 0.031);
  beacon(swfcX + 0.60, bankY + 8.64, swfcZ, 0xc2f8ff, 1.2);

  // Shanghai Tower's rounded triangular skin tapers and twists 120 degrees.
  const shX = 7.79;
  const shZ = -26.9;
  const shLevels = Array.from({ length: 39 }, (_, i) => {
    const t = i / 38;
    const w = 2.45 - t * 0.72 - 0.26 * t ** 4;
    return [t * 9.47, w, w * 0.86, t * TAU / 3];
  });
  loft(glassViolet, round, shLevels, 4, shX, bankY, shZ);
  const helicalRib = unlit(0x7688bb, { toneMapped: false });
  for (let corner = 0; corner < 3; corner++) {
    const [x, z] = round[corner * 16];
    const points = shLevels.map(([y, w, d, turn]) => new THREE.Vector3(
      x * w * Math.cos(turn) + z * d * Math.sin(turn), y,
      z * d * Math.cos(turn) - x * w * Math.sin(turn)
    ));
    const curve = new THREE.CatmullRomCurve3(points);
    placeMesh(city, new THREE.TubeGeometry(curve, 38, 0.015, 5), helicalRib, shX, bankY, shZ);
  }
  const crownLevels = shLevels.slice(-2).map(([y, w, d, turn]) => [y + 0.018, w * 1.015, d * 1.015, turn]);
  loft(unlit(0xbcb9ff, { toneMapped: false }), round, crownLevels, 1, shX, bankY, shZ, false);
  const glow = addGlow(city, shX, bankY + 9.37, shZ + 0.31, 1.65, 0xa5afff, 0.29);
  glow.renderOrder = 1;
  beacon(shX, bankY + 9.48, shZ, 0xdbd5ff, 4.4);

  // The media tower uses a pixel grid over its curved, stepped envelope.
  const mediaX = 11.78;
  const mediaZ = -25.85;
  loft(facade(0xc76aab), octagon, [
    [0, 2.18, 1.58], [0.53, 2.18, 1.58], [0.80, 1.92, 1.45],
    [5.60, 1.92, 1.45], [5.95, 1.62, 1.37]
  ], 2.6, mediaX, bankY, mediaZ);
  const media = new THREE.ShaderMaterial({
    uniforms: { time },
    vertexShader: `
      varying vec2 panel;
      void main() {
        panel = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float time;
      varying vec2 panel;
      void main() {
        vec2 grid = panel * vec2(30.0, 86.0);
        vec2 cell = floor(grid);
        vec2 local = abs(fract(grid) - 0.5);
        float pixel = 1.0 - smoothstep(0.29, 0.48, max(local.x, local.y));
        float wave = 0.5 + 0.5 * sin(cell.y * 0.20 + cell.x * 0.28 - time * 0.90);
        float ribbon = pow(0.5 + 0.5 * sin(panel.y * 21.0 - panel.x * 4.0 - time * 0.62), 4.0);
        vec3 tint = mix(vec3(0.59, 0.012, 0.087), vec3(0.94, 0.07, 0.53), wave);
        gl_FragColor = vec4(vec3(0.09, 0.007, 0.038) + tint * pixel * (0.30 + 0.58 * ribbon), 1.0);
        #include <colorspace_fragment>
      }`
  });
  const panelSection = Array.from({ length: 11 }, (_, i) => {
    const t = (i - 5) / 5;
    return [0.5 * t, 0.45 - 0.095 * t * t];
  });
  // The screen loft is open at the back, inside the facade.
  const screen = cityLoft([...panelSection, [0.37, 0.18], [-0.37, 0.18]], [
    [0, 1.85, 1.83], [4.66, 1.85, 1.83]
  ], 1);
  placeMesh(city, screen, media, mediaX, bankY + 0.80, mediaZ);
  beacon(mediaX, bankY + 5.99, mediaZ, 0xff6eac, 5.1);

  createHuangpuWater(city, time, waterY, bankZ, [
    [-25, 6, '686f98'], [-13.1, 2.8, '65baff'], [-9, 2.7, 'ffae51'],
    [pearlX, 1.8, 'ffc273'], [conventionX, 1.8, '63d6b0'], [jinX, 2.1, 'ffc064'],
    [swfcX, 1.8, '78dffc'], [shX, 2.05, 'b8abff'], [mediaX, 2.45, 'fb4a96'], [23, 7, '655ba8']
  ]);
  const boats = [
    { ...createRiverBoat(city, waterY, 0xffcd8b, 1), offset: 0.35, z: -20.25, speed: 0.15 },
    { ...createRiverBoat(city, waterY, 0x7ddaff, -1), offset: 0.55, z: -16.55, speed: -0.12 },
    { ...createRiverBoat(city, waterY, 0xff9ab4, 1), offset: 0.63, z: -22.98, speed: 0.11 }
  ];
  boats[1].boat.scale.setScalar(0.77);
  boats[2].boat.scale.setScalar(0.58);

  const mistMap = paintedTexture(256, 64, (ctx, w, h) => {
    for (let i = 0; i < 16; i++) {
      const x = (0.13 + 0.74 * rng()) * w;
      const y = (0.34 + 0.32 * rng()) * h;
      const r = 17 + rng() * 19;
      const fade = ctx.createRadialGradient(x, y, 0, x, y, r);
      fade.addColorStop(0, '#afbbea45');
      fade.addColorStop(1, '#8897ce00');
      ctx.fillStyle = fade;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  });
  const mists = [
    [-8, -5.55, -34, 38, 2.32, 0.31],
    [15, -1.40, -44, 52, 4.20, 0.32],
    [-11, 1.85, -61, 57, 3.4, 0.38],
    [14, -8.0, -25.1, 40, 1.38, 0.12]
  ].map(([x, y, z, w, h, opacity]) => ({
    x, mesh: placeMesh(city, new THREE.PlaneGeometry(w, h), unlit(0xffffff, {
      map: mistMap, transparent: true, depthWrite: false, opacity, toneMapped: false
    }), x, y, z)
  }));

  const aircraft = addGlow(city, -35, 2, -45, 0.30, 0xe0ecff, 0);
  aircraft.renderOrder = 1;
  return elapsed => {
    time.value = elapsed;
    city.position.x = 0.24 * Math.sin(elapsed * 0.13);
    city.rotation.y = 0.0038 * Math.sin(elapsed * 0.10);
    for (const { lens, phase } of lights) {
      lens.material.opacity = 0.30 + 0.66 * Math.max(0, Math.sin(elapsed * 1.9 + phase)) ** 8;
    }
    for (const { boat, phase, offset, z, speed } of boats) {
      boat.position.x = 94 * THREE.MathUtils.euclideanModulo(offset + elapsed * speed / 94, 1) - 47;
      boat.position.z = z + 0.045 * Math.sin(elapsed * 0.83 + offset * 10);
      boat.rotation.z = 0.016 * Math.sin(elapsed * 1.13 + offset * 10);
      phase.value = elapsed;
    }
    mists.forEach(({ x, mesh }, i) => {
      mesh.position.x = x + (3 + i * 0.9) * Math.sin(elapsed * 0.042 + i * 1.7);
    });
    const flight = elapsed % 79;
    aircraft.visible = flight > 22 && flight < 59;
    aircraft.position.set(-43 + (flight - 22) * 2.26, -0.8 + 0.013 * flight, -43);
    aircraft.material.opacity = 0.28 + 0.62 * Math.max(0, Math.sin(flight * 4.1)) ** 17;
  };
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

function createPenthouse(anisotropy) {
  const room = new THREE.Group();
  const addGlow = createPenthouseGlow();
  const updateSkyline = createSkyline(room, anisotropy, addGlow);
  const gold = makeMat(0xcd9d60, 0.27, 0.68);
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
  const glassSheen = paintedTexture(512, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#ffd4a252');
    g.addColorStop(0.10, '#c89b7818');
    g.addColorStop(0.50, '#8fb4e412');
    g.addColorStop(0.88, '#c89b7814');
    g.addColorStop(1, '#ffd09d44');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    for (const [x, color] of [[w * 0.24, '#90bdff36'], [w * 0.77, '#f2b78e3d']]) {
      ctx.save();
      ctx.translate(x, h * 0.37);
      ctx.scale(0.42, 1);
      const reflection = ctx.createRadialGradient(0, 0, 0, 0, 0, 122);
      reflection.addColorStop(0, color);
      reflection.addColorStop(1, '#ffffff00');
      ctx.fillStyle = reflection;
      ctx.fillRect(-122, -122, 244, 244);
      ctx.restore();
    }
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

  for (const [x, color] of [[-5.6, 0x83b5ed], [5.6, 0xba87d8]]) {
    const cityBounce = new THREE.PointLight(color, 7, 8.5, 2);
    cityBounce.position.set(x, 3.05, -7.45);
    room.add(cityBounce);
  }
  return { room, updateSkyline };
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

// Smooth profiles for the porcelain head, fitted vest and neck.
function dealerLathe(profile, depth) {
  const spline = new THREE.CatmullRomCurve3(profile.map(([radius, y]) => new THREE.Vector3(radius, y, 0)));
  const points = spline.getPoints(40).map(({ x, y }) => new THREE.Vector2(Math.max(0, x), y));
  return new THREE.LatheGeometry(points, 48).scale(1, 1, depth);
}

// Sweep elliptical cross-sections along a curve with individually tapered widths.
function dealerStrand(parent, material, sections, depth = 0.6, front = new THREE.Vector3(0, 0, 1)) {
  const curve = new THREE.CatmullRomCurve3(sections.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const lengthSteps = (sections.length - 1) * 6;
  const sides = 12;
  const vertices = [];
  const indices = [];
  const wide = new THREE.Vector3();
  const deep = new THREE.Vector3();
  for (let i = 0; i <= lengthSteps; i++) {
    const t = i / lengthSteps;
    const center = curve.getPoint(t);
    const tangent = curve.getTangent(t);
    wide.crossVectors(tangent, front).normalize();
    deep.crossVectors(wide, tangent).normalize();
    const section = Math.min(sections.length - 2, Math.floor(i / 6));
    const fraction = THREE.MathUtils.smoothstep(i / 6 - section, 0, 1);
    const width = THREE.MathUtils.lerp(sections[section][3], sections[section + 1][3], fraction);
    for (let j = 0; j < sides; j++) {
      const angle = TAU * j / sides;
      const point = center.clone().addScaledVector(wide, width * Math.cos(angle))
        .addScaledVector(deep, width * depth * Math.sin(angle));
      vertices.push(point.x, point.y, point.z);
      if (i === lengthSteps) continue;
      const a = i * sides + j;
      const b = i * sides + (j + 1) % sides;
      indices.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = placeMesh(parent, geometry, material, 0, 0, 0);
  mesh.castShadow = true;
  return mesh;
}

function dealerFabric(parent, material, x, y, z, outline, bevel = 0.01, depth = 0.012) {
  const shape = new THREE.Shape();
  outline(shape);
  return placeMesh(parent, new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3
  }), material, x, y, z);
}

function createDealerShoe(root, gold, vest) {
  const shoe = new THREE.Group();
  shoe.position.set(0, TABLE_TOP_Y + 0.015, 1.88);
  root.add(shoe);
  const casing = dealerFabric(shoe, vest, 0.32, 0, 0, shape => {
    shape.moveTo(-0.35, 0).lineTo(0.33, 0).lineTo(0.33, 0.24);
    shape.quadraticCurveTo(0.33, 0.33, 0.24, 0.31).lineTo(-0.35, 0.075).closePath();
  }, 0.009, 0.64);
  casing.rotation.y = -Math.PI / 2;
  const ivory = makeMat(0xeadbcb, 0.73);
  for (let i = 0; i < 5; i++) {
    const card = box(shoe, ivory, 0, 0.261 + i * 0.012, -0.011 - i * 0.024, 0.54, 0.012, 0.39);
    card.rotation.x = -0.36;
  }
  const topCard = box(shoe, makeMat(0x67283e, 0.58), 0, 0.316, -0.108, 0.49, 0.009, 0.34);
  topCard.rotation.x = -0.36;
  box(shoe, gold, 0, 0.056, 0.345, 0.59, 0.018, 0.017);
}

function createAnimeDealer(type, faceTextures) {
  const palette = DEALER_PALETTES[type];
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const skin = makeMat(0xffdfd0, 0.65);
  const hair = makeMat(palette.hair, 0.46, 0.08);
  const hairShadow = makeMat(palette.shadow, 0.49, 0.06);
  const hairLight = makeMat(palette.highlight, 0.42, 0.08);
  const vest = makeMat(palette.vest, 0.58);
  const white = makeMat(0xfff6ee, 0.72);
  const cuffMat = makeMat(0xfffbf5, 0.57);
  const silk = makeMat(palette.silk, 0.36, 0.1);
  const gold = makeMat(0xd7ad69, 0.36, 0.56);
  const bead = new THREE.SphereGeometry(1, 16, 12);
  const oval = (parent, material, x, y, z, sx, sy, sz) => {
    const mesh = placeMesh(parent, bead, material, x, y, z);
    mesh.scale.set(sx, sy, sz);
    return mesh;
  };
  const curveLine = (parent, material, points, radius) => {
    const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
    return placeMesh(parent, new THREE.TubeGeometry(curve, 24, radius, 6), material, 0, 0, 0);
  };

  const jacket = placeMesh(bodyGroup, dealerLathe([
    [0, 0.03], [0.49, 0.05], [0.57, 0.12], [0.54, 0.48],
    [0.48, 0.84], [0.47, 1.11], [0.46, 1.19], [0, 1.2]
  ], 0.62), vest, 0, 0, 0);
  const waistcoat = placeMesh(bodyGroup, dealerLathe([
    [0, 0.91], [0.49, 0.94], [0.49, 1.04], [0.40, 1.29], [0.41, 1.5],
    [0.51, 1.79], [0.51, 1.93], [0.43, 2.03], [0.24, 2.1], [0, 2.11]
  ], 0.65), vest, 0, 0, 0.02);
  jacket.castShadow = waistcoat.castShadow = true;

  placeMesh(bodyGroup, dealerLathe([
    [0, 1.99], [0.15, 2.01], [0.127, 2.2], [0.146, 2.32], [0, 2.33]
  ], 0.88), skin, 0, 0, 0.027);
  const bib = new THREE.BufferGeometry();
  bib.setAttribute('position', new THREE.Float32BufferAttribute([
    -0.14, 2.09, 0.155, 0.14, 2.09, 0.155, 0, 2.1, 0.225,
    -0.19, 1.91, 0.334, 0.19, 1.91, 0.334, 0, 1.91, 0.368,
    -0.095, 1.73, 0.343, 0.095, 1.73, 0.343, 0, 1.58, 0.322
  ], 3));
  bib.setIndex([0, 3, 5, 0, 5, 2, 2, 5, 4, 2, 4, 1, 3, 6, 5, 5, 6, 8, 5, 8, 7, 5, 7, 4]);
  bib.computeVertexNormals();
  placeMesh(bodyGroup, bib, white, 0, 0, 0);
  for (const side of [-1, 1]) {
    curveLine(bodyGroup, gold, [
      [side * 0.19, 1.91, 0.339], [side * 0.097, 1.73, 0.35], [0, 1.58, 0.332]
    ], 0.009);
    const collar = dealerFabric(bodyGroup, cuffMat, side * 0.022, 2.01, 0.296, shape => {
      shape.moveTo(0, 0.057).lineTo(0.124, 0.099).lineTo(0.169, -0.005).lineTo(0.081, -0.095).closePath();
    });
    collar.scale.x = side;
    collar.rotation.x = -0.68;
    const bow = dealerFabric(bodyGroup, silk, 0, 1.959, 0.371, shape => {
      shape.moveTo(0, 0.009).bezierCurveTo(0.044, 0.035, 0.135, 0.09, 0.153, 0.055);
      shape.quadraticCurveTo(0.175, 0.01, 0.151, -0.052);
      shape.bezierCurveTo(0.135, -0.077, 0.043, -0.034, 0, -0.013).closePath();
    }, 0.014);
    bow.scale.x = side;
    bow.rotation.y = side * 0.14;
    curveLine(bodyGroup, gold, [
      [side * 0.24, 1.34, 0.244], [side * 0.31, 1.36, 0.205], [side * 0.35, 1.38, 0.154]
    ], 0.008);
  }
  oval(bodyGroup, silk, 0, 1.959, 0.395, 0.039, 0.041, 0.027);
  for (const [y, z] of [[1.52, 0.294], [1.39, 0.287], [1.26, 0.291], [1.13, 0.306]]) {
    oval(bodyGroup, gold, 0, y, z, 0.024, 0.024, 0.013);
  }
  const namePin = box(bodyGroup, gold, 0.283, 1.78, 0.295, 0.125, 0.035, 0.015);
  namePin.rotation.y = 0.42;

  const makeArm = side => {
    const arm = new THREE.Group();
    arm.position.set(side * 0.46, 1.89, 0.035);
    bodyGroup.add(arm);
    dealerStrand(arm, white, [
      [0, 0.13, -0.025, 0.005], [side * 0.043, -0.034, 0, 0.144],
      [side * 0.07, -0.22, 0.032, 0.117], [side * 0.065, -0.38, 0.15, 0.103],
      [side * 0.016, -0.45, 0.34, 0.092], [-side * 0.059, -0.46, 0.52, 0.077]
    ], 0.91, new THREE.Vector3(1, 0, 0));
    const glove = new THREE.Group();
    glove.position.set(-side * 0.062, -0.46, 0.52);
    glove.rotation.y = -side * 0.25;
    arm.add(glove);
    const cuff = placeMesh(glove, new THREE.CylinderGeometry(0.078, 0.083, 0.076, 24),
      cuffMat, 0, 0, -0.01);
    cuff.rotation.x = Math.PI / 2;
    oval(glove, gold, side * 0.039, 0.069, -0.017, 0.018, 0.01, 0.018);
    oval(glove, cuffMat, 0, 0, 0.064, 0.073, 0.047, 0.09);
    for (let i = 0; i < 4; i++) {
      oval(glove, cuffMat, side * (i - 1.5) * 0.032, -0.006, 0.125 - Math.abs(i - 1) * 0.013,
        0.023, 0.027, 0.064 - Math.abs(i - 1) * 0.007).rotation.x = -0.13;
    }
    oval(glove, cuffMat, -side * 0.058, -0.013, 0.064, 0.031, 0.031, 0.054).rotation.y = -side * 0.48;
    return arm;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);
  createDealerShoe(root, gold, vest);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 2.586, 0.034);
  bodyGroup.add(headGroup);
  const headGeometry = dealerLathe([
    [0, -0.435], [0.14, -0.413], [0.265, -0.354], [0.35, -0.267],
    [0.417, -0.148], [0.449, -0.015], [0.448, 0.119], [0.408, 0.267],
    [0.314, 0.385], [0.17, 0.45], [0, 0.471]
  ], 0.86);
  const faceUV = headGeometry.attributes.uv;
  const vertices = headGeometry.attributes.position;
  for (let i = 0; i < faceUV.count; i++) {
    const x = vertices.getX(i);
    const z = vertices.getZ(i);
    const u = 0.5 + x / 1.02;
    faceUV.setXY(i, z >= 0 ? u : THREE.MathUtils.lerp(u, x < 0 ? 0 : 1, Math.min(1, -z * 7)),
      0.5 + vertices.getY(i) / 1.02);
  }
  const faceMaterial = makeMat(0xe4c8ba, 0.78, 0, { map: faceTextures[0], envMapIntensity: 0.22 });
  const head = placeMesh(headGroup, headGeometry, faceMaterial, 0, 0, 0);
  head.castShadow = true;
  for (const side of [-1, 1]) {
    oval(headGroup, skin, side * 0.43, -0.096, 0.019, 0.061, 0.104, 0.064);
    oval(headGroup, gold, side * 0.437, -0.163, 0.068, 0.023, 0.028, 0.016);
  }

  const cap = new THREE.PlaneGeometry(1, 1, 48, 20);
  const capPositions = cap.attributes.position;
  const capUV = cap.attributes.uv;
  for (let i = 0; i < capPositions.count; i++) {
    const angle = (capUV.getX(i) - 0.5) * TAU;
    const front = (1 + Math.cos(angle)) / 2;
    const hem = THREE.MathUtils.lerp(2.24, 1.32, front ** 1.7);
    const latitude = (1 - capUV.getY(i)) * hem;
    capPositions.setXYZ(i, 0.488 * Math.sin(angle) * Math.sin(latitude),
      0.034 + 0.488 * Math.cos(latitude), -0.018 + 0.439 * Math.cos(angle) * Math.sin(latitude));
  }
  cap.computeVertexNormals();
  placeMesh(headGroup, cap, hair, 0, 0, 0).castShadow = true;

  const part = type === 'sakura' ? -1 : 1;
  for (const [material, sections] of [
    [hair, [[0.12, 0.497, 0.12, 0.01], [0.052, 0.406, 0.30, 0.133], [-0.098, 0.29, 0.409, 0.133], [-0.241, 0.162, 0.366, 0.005]]],
    [hairLight, [[0.164, 0.47, 0.15, 0.003], [0.052, 0.392, 0.368, 0.059], [-0.077, 0.295, 0.452, 0.054], [-0.215, 0.193, 0.397, 0.003]]],
    [hair, [[0.143, 0.465, 0.18, 0.01], [0.226, 0.36, 0.322, 0.118], [0.279, 0.238, 0.344, 0.105], [0.325, 0.113, 0.275, 0.003]]],
    [hairShadow, [[-0.041, 0.492, 0.09, 0.003], [-0.218, 0.372, 0.318, 0.125], [-0.321, 0.233, 0.329, 0.09], [-0.39, 0.116, 0.236, 0.004]]]
  ]) {
    dealerStrand(headGroup, material, sections.map(([x, y, z, width]) => [x * part, y, z, width]), 0.4);
  }

  const swayParts = [];
  for (const side of [-1, 1]) {
    dealerStrand(headGroup, hair, [
      [side * 0.266, 0.383, 0.17, 0.012], [side * 0.405, 0.213, 0.245, 0.107],
      [side * 0.441, -0.064, 0.21, 0.084], [side * 0.397, -0.33, 0.238, 0.052],
      [side * 0.342, type === 'miku' ? -0.43 : -0.56, 0.282, 0.003]
    ]);
  }

  if (type === 'miku') {
    const headset = makeMat(0x242239, 0.38, 0.24);
    const ribbon = makeMat(0xe478a0, 0.4, 0.22);
    for (const side of [-1, 1]) {
      const tail = new THREE.Group();
      tail.position.set(side * 0.452, 0.275, -0.13);
      headGroup.add(tail);
      swayParts.push({ node: tail, side });
      for (const [offset, material] of [[0, hair], [-0.093, hairShadow], [0.105, hairLight]]) {
        dealerStrand(tail, material, [
          [0, 0, 0, 0.075], [side * (0.23 + offset), -0.105, -0.04 + offset, 0.143],
          [side * (0.31 + offset), -0.44, -0.06 + offset, 0.136],
          [side * (0.33 + offset), -0.84, -0.16 + offset, 0.107],
          [side * (0.52 + offset), -1.19 + offset, -0.125, 0.004]
        ], 0.67);
      }
      for (const [offset, width, material] of [[0, 0.092, headset], [0.037, 0.02, ribbon]]) {
        const tie = placeMesh(tail, new THREE.CylinderGeometry(0.125, 0.125, width, 8),
          material, side * 0.046, -0.013 + offset, -0.005);
        tie.rotation.z = side * 1.03;
      }
      oval(headGroup, headset, side * 0.459, -0.061, 0.058, 0.058, 0.105, 0.105);
      oval(headGroup, hairLight, side * 0.509, -0.061, 0.058, 0.014, 0.07, 0.07);
    }
    curveLine(headGroup, headset, [[0.49, -0.1, 0.12], [0.428, -0.188, 0.27], [0.312, -0.247, 0.32]], 0.013);
    oval(headGroup, headset, 0.3, -0.248, 0.325, 0.033, 0.018, 0.018);
  } else {
    const locks = new THREE.Group();
    headGroup.add(locks);
    swayParts.push({ node: locks, side: 1 });
    for (let i = -3; i <= 3; i++) {
      const x = i * 0.122;
      dealerStrand(locks, i % 3 === 0 ? hairLight : i % 3 === 1 ? hairShadow : hair, [
        [x * 0.74, 0.288, -0.285, 0.035], [x, 0.055, -0.283, 0.168],
        [x * 1.36, -0.34, -0.253, 0.16], [x * 1.64 + 0.035, -0.73, -0.223, 0.109],
        [x * 1.68 - 0.10, -1.08 + Math.abs(x) * 0.22, -0.173, 0.004]
      ]);
    }

    if (type === 'sakura') {
      const pin = new THREE.Group();
      pin.position.set(-0.369, 0.264, 0.411);
      pin.rotation.set(0.18, -0.38, 0.2);
      headGroup.add(pin);
      for (const [x, y, scale] of [[0, 0, 1], [-0.135, -0.081, 0.62]]) {
        for (let i = 0; i < 5; i++) {
          const angle = TAU * i / 5;
          const petal = oval(pin, hairLight, x + Math.sin(angle) * 0.058 * scale,
            y + Math.cos(angle) * 0.058 * scale, 0, 0.037 * scale, 0.054 * scale, 0.025 * scale);
          petal.rotation.z = -angle;
        }
        oval(pin, gold, x, y, 0.021, 0.024 * scale, 0.024 * scale, 0.019 * scale);
      }
      curveLine(pin, gold, [[0, -0.044, 0], [-0.02, -0.135, 0.018], [0.001, -0.20, 0.029]], 0.007);
      oval(pin, hairLight, 0.001, -0.207, 0.029, 0.019, 0.032, 0.014);
    } else {
      for (const side of [-1, 1]) {
        for (let i = 0; i < 9; i++) {
          const braid = oval(headGroup, i % 2 ? hairLight : hair, side * (0.44 + i * 0.012 + (i % 2) * 0.04),
            -0.13 - i * 0.069, 0.225 - i * 0.02, 0.071 - i * 0.003, 0.072, 0.039);
          braid.rotation.z = side * (i % 2 ? -0.56 : 0.51);
        }
        oval(headGroup, silk, side * 0.547, -0.743, 0.056, 0.038, 0.026, 0.035);
      }

      const jewel = new THREE.OctahedronGeometry(1);
      const crystal = makeMat(0x629ed5, 0.28, 0.31, { emissive: 0x364a68, emissiveIntensity: 0.28 });
      curveLine(headGroup, gold, [
        [-0.32, 0.342, 0.296], [-0.18, 0.414, 0.319], [0, 0.447, 0.323],
        [0.18, 0.414, 0.319], [0.32, 0.342, 0.296]
      ], 0.014);
      for (let i = -2; i <= 2; i++) {
        const gem = placeMesh(headGroup, jewel, crystal, i * 0.104, 0.501 - Math.abs(i) * 0.041, 0.348);
        gem.scale.set(0.044 - Math.abs(i) * 0.008, 0.087 - Math.abs(i) * 0.022, 0.035);
        gem.rotation.z = -i * 0.17;
      }
    }
  }

  return { root, bodyGroup, headGroup, leftArm, rightArm, swayParts, faceMaterial, faceTextures };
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
      if (textures && material.isShaderMaterial) {
        for (const { value } of Object.values(material.uniforms)) {
          if (value?.isTexture) resources.add(value);
        }
      }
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
  let updateSkyline = null;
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
    updateSkyline(t);
    animateDeal(t);

    if (dealerObj) {
      dealerPopTimer = Math.max(0, dealerPopTimer - dt);
      const pop = easeOutBack(1 - dealerPopTimer / 0.45);
      dealerObj.bodyGroup.scale.setScalar(0.93 + Math.min(1.025, pop) * 0.07);

      dealerObj.bodyGroup.position.y = Math.sin(t * 2.2) * 0.013;
      dealerObj.headGroup.rotation.set(-0.2, Math.sin(t * 0.85) * 0.064, Math.sin(t * 1.4) * 0.025);
      for (const { node, side } of dealerObj.swayParts) {
        node.rotation.z = Math.sin(t * 1.8 + side) * 0.033;
        node.rotation.x = Math.cos(t * 1.25 + side) * 0.022;
      }

      const blink = clamp01((t % 4.7 - 3.2) / 0.19);
      dealerObj.faceMaterial.map = dealerObj.faceTextures[Math.round(Math.sin(Math.PI * blink) * 3)];

      let rightPitch = -0.16 + Math.cos(t * 1.8) * 0.025;
      let leftPitch = -0.16 + Math.sin(t * 1.8) * 0.025;
      let rightYaw = 0;
      let leftYaw = 0;
      let rightRoll = -0.07;
      let leftRoll = 0.07;
      const tossAge = activeToss ? t - activeToss.time : Infinity;
      if (tossAge < DEAL_STAGGER) {
        const reach = Math.sin(Math.PI * clamp01(tossAge / DEAL_STAGGER));
        rightPitch -= 0.55 * reach;
        rightYaw = activeToss.yaw * 0.45 * reach - 0.14 * reach;
        rightRoll += activeToss.yaw * 0.15 * reach;
        dealerObj.headGroup.rotation.y += activeToss.yaw * 0.13 * reach;
      } else if (dealerCheerTimer > 0) {
        dealerCheerTimer = Math.max(0, dealerCheerTimer - dt);
        const elapsed = DEALER_CHEER_DURATION - dealerCheerTimer;
        const intensity = Math.sin(Math.PI * elapsed / DEALER_CHEER_DURATION) ** 0.6;
        const clap = (1 - Math.cos(elapsed * 13)) / 2;
        leftPitch -= 0.63 * intensity;
        rightPitch -= 0.63 * intensity;
        leftYaw = (0.14 + clap * 0.38) * intensity;
        rightYaw = -leftYaw;
        dealerObj.bodyGroup.position.y += clap * 0.047 * intensity;
      } else if (dealerWaveTimer > 0) {
        dealerWaveTimer = Math.max(0, dealerWaveTimer - dt);
        const progress = 1 - dealerWaveTimer / 0.85;
        const intensity = Math.sin(Math.PI * progress);
        rightPitch -= 1.44 * intensity;
        rightRoll += (0.5 + Math.sin(progress * TAU * 2) * 0.25) * intensity;
      }

      const follow = 1 - Math.exp(-dt * 29);
      for (const [arm, pitch, yaw, roll] of [
        [dealerObj.leftArm, leftPitch, leftYaw, leftRoll],
        [dealerObj.rightArm, rightPitch, rightYaw, rightRoll]
      ]) {
        arm.rotation.set(
          THREE.MathUtils.lerp(arm.rotation.x, pitch, follow),
          THREE.MathUtils.lerp(arm.rotation.y, yaw, follow),
          THREE.MathUtils.lerp(arm.rotation.z, roll, follow),
          'YXZ'
        );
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
    dealerFaceTextures = Object.fromEntries(Object.entries(DEALER_PALETTES).map(([type, palette]) => [
      type, [1, 0.65, 0.30, 0.035].map(openness => createDealerFaceTexture(palette, openness))
    ]));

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
    const penthouse = createPenthouse(renderer.capabilities.getMaxAnisotropy());
    updateSkyline = penthouse.updateSkyline;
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
    dealerObj = createAnimeDealer(nextId, dealerFaceTextures[nextId]);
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
        scene.environment, ...Object.values(dealerFaceTextures).flat()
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
    turnArc = turnLight = ambientMotes = updateSkyline = null;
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
    mount: init,
    updateState: syncView,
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
