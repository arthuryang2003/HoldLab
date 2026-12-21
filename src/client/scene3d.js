import {createPoolArt} from '../games/pool/client/art.js';
import {WORLD_R} from '../games/pool/client/geometry.mjs';
import {createCuePlacementGuide, poolVisibleState} from '../games/pool/client/index.js';
import {createPoolSight} from './poolSight.mjs';
import {createRemoteCue,idlePoolAI,poolAISeat} from '../games/pool/client/remoteCue.mjs';
import {createRemotePaths} from '../games/pool/client/remotePaths.mjs';
import { createMahjongTable } from '../games/mahjong/client/mahjongTable3d.js';
import { fitClubMahjongCamera } from '../games/mahjong/client/clubCamera.js';
import { createCueRig } from '../games/pool/client/shooter.js';
import * as THREE from './vendor/three.module.js';
import './audio.js';
import { applausePose, applyApplause } from './dealerApplause.mjs';
import { updateAvatarBlink } from './avatarBlink.mjs';
import { loadAvatarModel, loadDealerModel } from './modelLoader.js';
import { createRoomArt, createBaseballBat, liftFrameVisual, limitWalkCameraBoom } from './roomArt.js';
import { FOG_SEAT_COUNT, bindFogSeatPointer, createFogbellSeats, paintFogBellFelt } from './fogbellScene.js';
import { applyClubLighting, selectClubTheme } from './clubTheme.mjs';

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
  s: { symbol: '♠', color: '#1e2433' },
  h: { symbol: '♥', color: '#d63638' },
  d: { symbol: '♦', color: '#d63638' },
  c: { symbol: '♣', color: '#1e2433' }
};

// Balanced clockwise seat angles (in radians on XZ plane, +Z = bottom/camera, -Z = top/dealer).
// Seat 0 is fixed on the +Z side of the room.
// Opponents fill sides and upper-sides while leaving a clean gap around -PI/2 for the anime dealer.
const SEAT_ANGLE_TEMPLATES = globalThis.HoldLabProtocol?.SEAT_ANGLE_TEMPLATES ?? {
  2: [Math.PI * 0.5, -Math.PI * 0.72],
  3: [Math.PI * 0.5, Math.PI * 0.96, Math.PI * 0.04],
  4: [Math.PI * 0.5, Math.PI * 0.92, -Math.PI * 0.72, -Math.PI * 0.28],
  5: [Math.PI * 0.5, Math.PI * 0.88, -Math.PI * 0.78, -Math.PI * 0.22, Math.PI * 0.12],
  6: [Math.PI * 0.5, Math.PI * 0.82, Math.PI * 1.08, -Math.PI * 0.72, -Math.PI * 0.28, Math.PI * 0.18],
  7: [Math.PI * 0.5, Math.PI * 0.78, Math.PI * 1.0, -Math.PI * 0.76, -Math.PI * 0.24, 0.0, Math.PI * 0.22],
  8: [Math.PI * 0.5, Math.PI * 0.74, Math.PI * 0.94, -Math.PI * 0.86, -Math.PI * 0.66, -Math.PI * 0.34, -Math.PI * 0.14, Math.PI * 0.26],
  9: [Math.PI * 0.5, Math.PI * 0.74, Math.PI * 0.96, -Math.PI * 0.86, -Math.PI * 0.67,
    -Math.PI * 0.33, -Math.PI * 0.14, Math.PI * 0.04, Math.PI * 0.26]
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
const BOARD_SPACING = 1.19;
const BOARD_CARD_WIDTH = 1.02;
const BOARD_CARD_DEPTH = 1.44;
const BOARD_HALF_WIDTH = 2 * BOARD_SPACING + BOARD_CARD_WIDTH / 2;
const BOARD_Y = TABLE_TOP_Y + 0.022 + Math.sin(BOARD_TILT_RAD) * (BOARD_CARD_DEPTH * 0.5);
const DEALER_POT_POS = new THREE.Vector3(0, TABLE_TOP_Y, -TABLE_RZ * 0.59);
const DEALER_POS = new THREE.Vector3(0, 0, -(TABLE_OUTER_RZ + 1.02));
const DEALER_ANGLE = -Math.PI / 2;
const DEAL_DURATION = 0.24;
const FOLD_DURATION = 0.42;
const DEAL_STAGGER = 0.14;
const DEAL_WINDUP = 0.12;
const TAU = Math.PI * 2;
const BET_CHIP_SCALE = 0.69;
const STACK_CHIP_SCALE = 0.68;
const POT_PAYOUT_DURATION = 1.65;
const POT_PAYOUT_STAGGER = 0.55;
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
function paintFelt(ctx, width, height) {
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

  ctx.fillStyle = 'rgba(255, 240, 200, 0.24)';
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

function createCardFaceTexture(cardCode, maxAnisotropy) {
  const code = typeof cardCode === 'string' ? cardCode : '?s';
  const rawRank = code.slice(0, -1).toUpperCase() || '?';
  const suitKey = code.slice(-1).toLowerCase();
  const rank = rawRank === 'T' ? '10' : rawRank;
  const meta = SUIT_META[suitKey] || SUIT_META.s;

  const tex = paintedTexture(768, 1080, (ctx) => {
    const width = 512;
    const height = 720;
    ctx.scale(1.5, 1.5);
    const paper = ctx.createLinearGradient(0, 0, width, height);
    paper.addColorStop(0, '#ffffff');
    paper.addColorStop(1, '#f6f2e8');
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);

    const frame = ctx.createLinearGradient(0, 0, width, height);
    frame.addColorStop(0, '#e2d8c6');
    frame.addColorStop(1, '#d5cabb');
    ctx.strokeStyle = frame;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(20, 20, width - 40, height - 40, 29);
    ctx.stroke();

    const suitFont = '"Segoe UI Symbol", Arial, sans-serif';
    ctx.fillStyle = meta.color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '700 146px "Segoe UI", Arial, sans-serif';
    ctx.fillText(rank, 49, 167);
    ctx.font = `700 79px ${suitFont}`;
    ctx.fillText(meta.symbol, 52, 245);

    ctx.textAlign = 'center';
    ctx.font = `700 332px ${suitFont}`;
    const suit = ctx.measureText(meta.symbol);
    const centerX = (suit.actualBoundingBoxLeft - suit.actualBoundingBoxRight) / 2;
    const centerY = (suit.actualBoundingBoxAscent - suit.actualBoundingBoxDescent) / 2;
    ctx.fillText(meta.symbol, width / 2 + centerX, height * 0.61 + centerY);
  });
  tex.anisotropy = Math.max(1, Math.min(16, maxAnisotropy));
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function traceRoundedRect(shape, x, y, r) {
  shape.moveTo(-x + r, -y);
  shape.lineTo(x - r, -y).quadraticCurveTo(x, -y, x, -y + r);
  shape.lineTo(x, y - r).quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y).quadraticCurveTo(-x, y, -x, y - r);
  shape.lineTo(-x, -y + r).quadraticCurveTo(-x, -y, -x + r, -y);
  return shape;
}

function createCardGeometry(width, thickness, depth) {
  const shape = traceRoundedRect(new THREE.Shape(), width / 2, depth / 2, width * 0.09);

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness, bevelEnabled: false, curveSegments: 8
  });
  // ExtrudeGeometry emits the back cap, face cap, and side walls in that order.
  const [caps, walls] = geometry.groups;
  const capSize = caps.count / 2;
  geometry.clearGroups();
  geometry.addGroup(caps.start, capSize, 0);
  geometry.addGroup(caps.start + capSize, capSize, 1);
  geometry.addGroup(walls.start, walls.count, 2);

  const { position, uv } = geometry.attributes;
  for (let i = 0; i < caps.count; i++) {
    const v = position.getY(i) / depth;
    uv.setXY(i, position.getX(i) / width + 0.5, 0.5 + (i < capSize ? -v : v));
  }
  geometry.translate(0, 0, -thickness / 2);
  geometry.rotateX(-Math.PI / 2);
  geometry.computeBoundingBox();
  return geometry;
}

function createShowdownHaloTexture() {
  return paintedTexture(256, 352, (ctx, width, height) => {
    const margin = 21;
    ctx.shadowColor = '#fff';
    ctx.shadowBlur = 13;
    ctx.strokeStyle = '#ffffff80';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(margin, margin, width - 2 * margin, height - 2 * margin, 22);
    ctx.stroke();
  });
}

function createBoardShadowTexture() {
  return paintedTexture(128, 176, (ctx, width, height) => {
    ctx.shadowColor = 'rgba(14, 13, 16, 0.65)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = 'rgba(14, 13, 16, 0.35)';
    ctx.beginPath();
    ctx.roundRect(14, 15, width - 28, height - 30, 16);
    ctx.fill();
  });
}

const DEALER_MAKEUP = {
  miku: { skin: '#ffe4d8', shadow: '#63546f', lip: '#b74e63', eye: 0.85, lift: 0.11 },
  sakura: { skin: '#f8d3c5', shadow: '#9b5f73', lip: '#a83d5c', eye: 0.90, lift: 0.09 },
  yuki: { skin: '#f5e0db', shadow: '#61617b', lip: '#9b5b78', eye: 0.79, lift: 0.14 }
};

function createDealerFaceTexture(palette, openness, look) {
  return paintedTexture(512, 512, (ctx, width, height) => {
    const oval = (x, y, rx, ry, color, angle = 0) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, angle, 0, TAU);
      ctx.fill();
    };
    ctx.fillStyle = look.skin;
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
      oval(cheekX - side * 11, 288, 23, 5, '#fff0e775', -side * 0.21);

      ctx.save();
      ctx.translate(256 + side * 79, 255);
      ctx.scale(side * 1.24, 1.13);
      ctx.lineCap = 'round';
      ctx.strokeStyle = palette.brow;
      ctx.beginPath();
      ctx.moveTo(-30, -45);
      ctx.quadraticCurveTo(-4, -60, 26, -46);
      ctx.quadraticCurveTo(6, -52, -22, -45);
      ctx.closePath();
      ctx.fillStyle = palette.brow;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#fff4e667';
      ctx.beginPath();
      ctx.moveTo(-29, -48);
      ctx.quadraticCurveTo(-4, -61, 25, -48);
      ctx.stroke();

      // Compress the painted iris and highlights into a closed lash line.
      ctx.scale(1, openness * look.eye);
      ctx.rotate(-look.lift);
      const eyeshadow = ctx.createRadialGradient(10, -24, 4, 10, -24, 36);
      eyeshadow.addColorStop(0, `${look.shadow}a0`);
      eyeshadow.addColorStop(1, `${look.shadow}00`);
      oval(9, -25, 36, 17, eyeshadow, -0.1);
      const outline = new Path2D();
      outline.moveTo(-34, 1);
      outline.bezierCurveTo(-27, -31, 14, -39, 36, -8);
      outline.bezierCurveTo(31, 21, -12, 36, -34, 1);
      const whites = ctx.createLinearGradient(0, -31, 0, 29);
      whites.addColorStop(0, '#c6bad4');
      whites.addColorStop(0.54, '#fff9f4');
      whites.addColorStop(1, '#edd9eb');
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
      for (let spoke = 0; spoke < 9; spoke++) {
        const a = 0.22 + spoke * 0.33;
        oval(-3 + Math.cos(a) * 16, -2 + Math.sin(a) * 22, 0.85, 3.2, '#ffdbe879', a - 1.57);
      }
      oval(-4, -7, 10, 17, '#32253d');
      oval(6, 17, 4, 2, '#fff2dfac', -0.18);
      for (const x of [-16, -10, 5, 12]) oval(x, 15, 1.5, 4, '#fff1cf9c', x * 0.031);
      oval(-11, -13, 5.4, 6.1, '#fffaf3', -0.4);
      oval(9, 7, 3.3, 3.3, '#ffffff');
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
      ctx.strokeStyle = '#382339';
      ctx.lineWidth = 2.5;
      for (const [x, py, tipX, tipY] of [[26, -18, 34, -34], [31, -14, 41, -29], [35, -9, 46, -18]]) {
        ctx.beginPath();
        ctx.moveTo(x, py);
        ctx.quadraticCurveTo(tipX - 3, tipY + 5, tipX, tipY);
        ctx.stroke();
      }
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

    oval(255, 285, 3, 9, '#fff6ea9b', -0.31);
    oval(258, 296, 7, 2.8, '#c47d7260', -0.21);
    oval(252, 293, 4.7, 2, '#fff7edf0', -0.31);
    oval(256, 337, 13, 3, '#efa79170');
    ctx.fillStyle = `${look.lip}b8`;
    ctx.beginPath();
    ctx.moveTo(232, 317);
    ctx.quadraticCurveTo(244, 318, 250, 314);
    ctx.quadraticCurveTo(254, 313, 256, 316);
    ctx.quadraticCurveTo(263, 312, 267, 316);
    ctx.quadraticCurveTo(274, 318, 280, 315);
    ctx.bezierCurveTo(272, 326, 257, 333, 243, 323);
    ctx.closePath();
    ctx.fill();
    oval(259, 324, 9.5, 1.5, '#ffe6dcab', -0.11);
    ctx.strokeStyle = look.lip;
    ctx.lineWidth = 1.9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(233, 317);
    ctx.bezierCurveTo(246, 320, 263, 325, 279, 315);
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
  const texture = paintedTexture(1024, 512, (ctx, w, h) => {
    ctx.scale(2, 2);
    w /= 2;
    h /= 2;
    const base = ctx.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#3d3434');
    base.addColorStop(0.48, '#171b27');
    base.addColorStop(1, '#251a21');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    for (const [x, y, radius, color] of [[125, 53, 83, '#ffdab1'], [330, 83, 44, '#ffd5a1'],
      [402, 119, 60, '#7191b9'], [512, 115, 54, '#879cba'], [0, 115, 54, '#879cba'],
      [114, 51, 10, '#fff2d6'], [135, 51, 10, '#fff2d6'], [329, 75, 14, '#ffe9cc'],
      [382, 115, 21, '#93bce6'], [425, 115, 21, '#93bce6']]) {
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

// Join the meshes just below the photographed quay. The photo spans a shorter
// arc than the window to keep the towers close to their source proportions.
const BUND_VIEW = {
  radius: 35, centerZ: 8, angleLimit: 1.20, photoAngle: 0.47,
  waterY: -1.55, photoHeight: 8.65, shoreV: 1 - 609 / 756
};

const EXTERIOR_VERTEX = `
  varying vec2 surface;
  varying vec3 localPosition;
  varying vec3 viewRay;
  void main() {
    surface = uv;
    localPosition = position;
    viewRay = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const BUND_PHOTO_GLSL = `
  uniform sampler2D photo;
  uniform float photoReady;
  uniform float time;
  uniform float shoreV;

  vec3 nightColor(float v) {
    return mix(vec3(0.006, 0.011, 0.022), vec3(0.002, 0.005, 0.013),
      smoothstep(0.15, 1.0, v));
  }

  vec3 bundPhoto(vec2 uv) {
    // Ease the river banks into the side panes without duplicating the skyline.
    float side = uv.x - 0.5;
    float margin = max(abs(side) - 0.34, 0.0);
    float edge = 1.0 - smoothstep(0.08, 0.34, margin);
    uv.x = 0.5 + sign(side) * (min(abs(side), 0.34) + 0.16 * (1.0 - exp(-margin / 0.16)));
    vec3 photoColor = texture2D(photo, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
    return mix(nightColor(uv.y), photoColor, edge * photoReady);
  }`;

function bundPoint(angle, y, radius = BUND_VIEW.radius) {
  return [radius * Math.sin(angle), y, BUND_VIEW.centerZ - radius * Math.cos(angle)];
}

// Both meshes use these same sampled shoreline points, including at the ends of the arc.
function createBundSurface(river) {
  const { angleLimit, photoAngle, waterY, photoHeight } = BUND_VIEW;
  const positions = [];
  const uvs = [];
  const indices = [];
  const segments = 128;
  for (let i = 0; i <= segments; i++) {
    const angle = (2 * i / segments - 1) * angleLimit;
    const u = 0.5 + angle / (2 * photoAngle);
    positions.push(...bundPoint(angle, waterY));
    if (river) {
      positions.push(...bundPoint(angle, waterY, 0.5));
    } else {
      positions.push(...bundPoint(angle, waterY + photoHeight));
    }
    uvs.push(u, 0, u, 1);
    if (i === segments) continue;
    const j = 2 * i;
    indices.push(j, j + 2, j + 1, j + 1, j + 2, j + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

function createHuangpuWater(city, uniforms) {
  const { radius, centerZ, photoAngle, photoHeight } = BUND_VIEW;
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: EXTERIOR_VERTEX,
    fragmentShader: `
      ${BUND_PHOTO_GLSL}
      varying vec2 surface;
      varying vec3 localPosition;
      varying vec3 viewRay;

      void main() {
        vec2 p = localPosition.xz - vec2(0.0, ${centerZ.toFixed(1)});
        float depth = surface.y;
        float fade = smoothstep(0.0, 0.17, depth);
        float swell = sin(dot(p, vec2(0.71, 3.3)) + time * 1.26);
        float chop = sin(dot(p, vec2(-1.62, 7.9)) - time * 1.94 + swell * 0.55);
        float fine = sin(dot(p, vec2(2.36, 19.2)) + time * 2.83);
        float detail = 1.0 - smoothstep(0.8, 3.0, fwidth(dot(p, vec2(2.36, 19.2))));
        vec3 normal = normalize(vec3(0.015 * chop + 0.008 * swell, 1.0,
          0.034 * swell + 0.019 * chop + 0.008 * fine * detail));
        vec3 incident = normalize(viewRay);
        vec3 reflected = reflect(incident, normal);

        // Intersect the reflected sightline with the same cylinder as the photo.
        // The upward reflected ray reads higher rows as the surface approaches the viewer.
        vec2 horizontal = reflected.xz / max(length(reflected.xz), 0.001);
        float b = dot(p, horizontal);
        float distanceToCity = -b + sqrt(max(0.0, b * b + ${(radius * radius).toFixed(1)} - dot(p, p)));
        vec2 hit = p + horizontal * distanceToCity;
        vec2 reflectedUV = vec2(
          0.5 + atan(hit.x, -hit.y) / ${(2 * photoAngle).toFixed(3)},
          shoreV + reflected.y * distanceToCity / max(length(reflected.xz), 0.001)
            * ${((1 - BUND_VIEW.shoreV) / photoHeight).toFixed(6)}
        );

        float streak = 0.72 + 0.13 * swell + 0.11 * chop + 0.05 * fine * detail;
        float fresnel = 0.035 + 0.965 * pow(1.0 - max(0.0, dot(-incident, normal)), 4.0);
        vec2 waterUV = vec2(surface.x + fade * (0.002 * swell + 0.0015 * chop),
          max(0.004, shoreV - depth * 0.69));
        vec3 photographedWater = bundPhoto(waterUV);
        vec3 reflection = bundPhoto(reflectedUV);
        vec3 water = vec3(0.003, 0.008, 0.018) + photographedWater * (0.42 + 0.42 * streak);
        water += reflection * streak * (0.13 + 0.60 * fresnel);
        vec3 quay = bundPhoto(vec2(waterUV.x, shoreV + 0.04));
        float warmth = max(0.0, quay.r - quay.b * 0.52);
        water += vec3(0.16, 0.073, 0.025) * warmth * pow(streak, 3.0) * exp(-9.0 * depth);
        vec3 river = mix(bundPhoto(vec2(surface.x, shoreV)), water, fade);
        // Fade the near bank into the night before the water reaches the building.
        if (depth >= 0.62) discard;
        gl_FragColor = vec4(mix(river, vec3(0.003, 0.0052, 0.0123), smoothstep(0.42, 0.62, depth)), 1.0);
        #include <colorspace_fragment>
      }`
  });
  placeMesh(city, createBundSurface(true), material, 0, 0, 0);
}

function createBundMist(city, time) {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { time },
    vertexShader: EXTERIOR_VERTEX,
    fragmentShader: `
      uniform float time;
      varying vec2 surface;

      float mistNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        vec4 h = fract(sin(vec4(0.0, 127.1, 311.7, 438.8) + dot(i, vec2(127.1, 311.7))) * 43758.5453);
        return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
      }

      void main() {
        vec2 wind = surface * vec2(4.0, 2.5) - vec2(time * 0.029, 0.0);
        float density = mistNoise(wind) * 0.65 + mistNoise(wind * 2.19) * 0.35;
        vec2 p = (surface - 0.5) * 2.0;
        float feather = 1.0 - smoothstep(0.0, 1.0, dot(p, p));
        gl_FragColor = vec4(0.15, 0.19, 0.27, feather * smoothstep(0.26, 0.88, density) * 0.10);
        #include <colorspace_fragment>
      }`
  });
  return [
    [-11, 1.2, -24, 26, 1.75],
    [11, -0.45, -21, 29, 1.28],
    [-3, -3.85, -19, 25, 0.71]
  ].map(([x, y, z, width, height]) => ({
    x, mesh: placeMesh(city, new THREE.PlaneGeometry(width, height), material, x, y, z)
  }));
}

function createSkyline(room, anisotropy, addGlow) {
  const city = new THREE.Group();
  // Move the shoreline into the distance while preserving its angular size at the window.
  // Keeping the river below the occupied floor also clears the exposed tower facade.
  const distanceScale = 3.8;
  city.scale.setScalar(distanceScale);
  city.position.set(0, 2.55 * (1 - distanceScale), -6 * (1 - distanceScale));
  room.add(city);
  const { shoreV, photoAngle, photoHeight, radius, waterY } = BUND_VIEW;
  const time = { value: 0 };
  const photoReady = { value: 0 };
  const photo = new THREE.TextureLoader().load(new URL('./assets/bund-elevated-3d.jpg', import.meta.url).href, () => {
    photoReady.value = 1;
  });
  photo.colorSpace = THREE.SRGBColorSpace;
  photo.anisotropy = anisotropy;
  const uniforms = { time, photoReady, photo: { value: photo }, shoreV: { value: shoreV } };

  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: EXTERIOR_VERTEX,
    fragmentShader: `
      ${BUND_PHOTO_GLSL}
      varying vec2 surface;
      void main() {
        vec2 uv = vec2(surface.x, mix(shoreV, 1.0, surface.y));
        vec3 color = bundPhoto(uv);
        float brightness = max(color.r, max(color.g, color.b));
        float saturation = brightness - min(color.r, min(color.g, color.b));
        vec2 cell = floor(uv * vec2(610.0, 350.0));
        float seed = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
        float twinkle = pow(max(0.0, sin(time * (0.78 + seed * 1.1) + seed * 78.0)), 12.0);
        float windows = smoothstep(0.20, 0.67, brightness) * step(0.82, seed) * twinkle;
        float neon = smoothstep(0.26, 0.69, saturation) * smoothstep(0.34, 0.85, brightness);
        float breathing = 0.5 + 0.5 * sin(time * 0.34 + uv.x * 12.0);
        float aboveRiver = smoothstep(0.02, 0.12, surface.y);
        color *= 1.0 + aboveRiver * (0.23 * windows + 0.09 * neon * breathing);
        color += vec3(0.014, 0.006, 0.002) * exp(-18.0 * surface.y) * photoReady;
        color = mix(color, nightColor(surface.y), smoothstep(0.88, 1.0, surface.y));
        // Let the lowest band settle into the same sampled color as the water's outer edge.
        color = mix(bundPhoto(vec2(uv.x, shoreV)), color, smoothstep(0.0, 0.024, surface.y));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`
  });
  placeMesh(city, createBundSurface(false), material, 0, 0, 0);
  createHuangpuWater(city, uniforms);

  // Register the light sprites against tower coordinates in the source image.
  const beacons = [
    [474, 61, 0xff3937, 0xffbc71, 0.50],
    [855, 226, 0xffeaf0, 0x55ceff, 0.67],
    [959, 117, 0xff4549, 0xb8a6ff, 1.12],
    [834, 274, 0xff524b, 0xffce88, 0.49]
  ].map(([px, py, beaconColor, haloColor, haloSize]) => {
    const angle = (px / 1344 - 0.5) * 2 * photoAngle;
    const y = waterY + photoHeight * (1 - py / 609);
    const point = bundPoint(angle, y, radius - 0.27);
    const halo = addGlow(city, ...point, haloSize, haloColor, 0);
    const lamp = addGlow(city, ...point, 0.092, beaconColor, 0);
    return { halo, lamp };
  });
  const mist = createBundMist(city, time);
  let classicView = false;
  return (elapsed, classic) => {
    if (classic !== classicView) {
      classicView = classic;
      city.scale.setScalar(classic ? 1 : distanceScale);
      city.position.y = classic ? -8.25 - waterY : 2.55 * (1 - distanceScale);
      city.position.z = classic ? 0 : -6 * (1 - distanceScale);
    }
    time.value = elapsed;
    beacons.forEach(({ halo, lamp }, i) => {
      const flash = Math.max(0, Math.cos(elapsed * (2.1 + i * 0.2) + i * 1.8)) ** 20;
      lamp.material.opacity = photoReady.value * (0.17 + 0.77 * flash);
      halo.material.opacity = photoReady.value * (0.13 + 0.067 * flash);
    });
    mist.forEach(({ x, mesh }, i) => {
      mesh.position.x = x + (1.3 + i * 0.75) * Math.sin(elapsed * 0.047 + i * 1.3);
    });
  };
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

const WINDOW_WALL = { arcLimit: 1.02, span: 24, centerZ: -1.30, depth: 5.55, sill: 0.12, ceiling: 6.25 };

function windowPoint(angle, y, inset = 0) {
  return new THREE.Vector3(
    (WINDOW_WALL.span - inset) * Math.sin(angle), y,
    WINDOW_WALL.centerZ - (WINDOW_WALL.depth - inset) * Math.cos(angle)
  );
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

function createClassicPenthouse() {
  const room = new THREE.Group();
  const addGlow = createPenthouseGlow();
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

  const { arcLimit, span, depth, sill, ceiling: CEILING_Y } = WINDOW_WALL;
  const arcSamples = 96;
  const SOFFIT_TOP_Y = 6.62;
  const edge = (i, y, inset = 0) => windowPoint(arcLimit * (2 * i / arcSamples - 1), y, inset);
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
  buildArcRibbon(0.0, 0.035, sill, 0.035, walnutWall);
  buildArcRibbon(sill, 0.035, sill, 0.34, stone);
  buildArcRibbon(0.0, 0.34, sill, 0.34, walnutWall);
  for (const [y, inset, radius, material] of [
    [0.035, 0.345, 0.024, gold],
    [sill + 0.005, 0.335, 0.028, gold],
    [sill + 0.005, 0.04, 0.022, gold],
    [0.012, 0.44, 0.018, warm],
    // Ceiling cornice rails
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
  buildArcRibbon(sill, 0.035, CEILING_Y, 0.035, glass, 2);

  // Curved indoor dark-walnut ceiling bulkhead & recessed cove soffit
  buildArcRibbon(CEILING_Y, 0.02, CEILING_Y + 0.85, 0.02, ceilingWalnut);
  buildArcRibbon(CEILING_Y, 0.02, SOFFIT_TOP_Y, 2.28, ceilingWalnut);
  buildArcRibbon(SOFFIT_TOP_Y - 0.14, 2.28, SOFFIT_TOP_Y + 0.38, 2.28, walnutWall);

  // High enclosing indoor ceiling cap above maximum camera height (never intersects frustum)
  const highCeiling = placeMesh(room, new THREE.ShapeGeometry(outline), ceilingWalnut, 0, 11.4, 0);
  highCeiling.rotation.x = Math.PI / 2;

  // Enclosed side wing walls at both ends of the curved glass curtain wall
  for (const side of [-1, 1]) {
    const endPt = windowPoint(side * arcLimit, 0, 0.035);
    box(room, walnutWall, endPt.x + side * 0.45, CEILING_Y / 2, endPt.z + 7.5, 0.9, CEILING_Y + 0.9, 15.2);
    box(room, gold, endPt.x + side * 0.01, 0.14, endPt.z + 7.5, 0.06, 0.28, 15.0);
    box(room, coveWarm, endPt.x + side * 0.02, CEILING_Y - 0.06, endPt.z + 7.5, 0.05, 0.06, 14.8);
  }

  // Sleek champagne-gold vertical curtain-wall mullions (symmetric, wide center bay clear of dealer)
  const mullionAngles = [-arcLimit, -0.84, -0.66, -0.47, -0.23, 0.23, 0.47, 0.66, 0.84, arcLimit];
  for (const angle of mullionAngles) {
    const post = windowPoint(angle, (sill + CEILING_Y) / 2, 0.045);
    const upright = box(room, gold, post.x, post.y, post.z, 0.047, CEILING_Y - sill, 0.087);
    upright.rotation.y = -Math.atan2(depth * Math.sin(angle), span * Math.cos(angle));
  }

  // Subtle recessed floor uplights & upper cove glow sprites along the curved window perimeter
  const lampBezel = new THREE.CylinderGeometry(0.11, 0.11, 0.018, 16);
  const lampLens = new THREE.CylinderGeometry(0.075, 0.075, 0.014, 16);
  for (let i = 0; i <= 18; i++) {
    const angle = arcLimit * (2 * i / 18 - 1);
    const lamp = windowPoint(angle, 0.014, 0.68);
    placeMesh(room, lampBezel, gold, lamp.x, 0.001, lamp.z);
    placeMesh(room, lampLens, warm, lamp.x, lamp.y, lamp.z);
    addGlow(room, lamp.x, 0.04, lamp.z, 0.34, 0xffb970, 0.22);
    if (i % 2 === 0) {
      const covePt = windowPoint(angle, SOFFIT_TOP_Y - 0.08, 1.92);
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
    const { x, z } = windowPoint(side * 0.58, 0, 0.90);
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
    const farPt = windowPoint(side * 0.86, 0, 0.82);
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
  const overheadWarm = new THREE.PointLight(0xffdbad, 54, 24, 1.7);
  overheadWarm.position.set(0, 7.6, -1.2);
  room.add(overheadWarm);
  for (const side of [-1, 1]) {
    const wingLight = new THREE.PointLight(0xffd2a1, 29, 18, 1.8);
    wingLight.position.set(side * 8.2, 5.1, -3.2);
    room.add(wingLight);
  }

  for (const [x, color] of [[-5.6, 0x83b5ed], [5.6, 0xba87d8]]) {
    const cityBounce = new THREE.PointLight(color, 7, 8.5, 2);
    cityBounce.position.set(x, 3.05, -7.45);
    room.add(cityBounce);
  }
  return room;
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
  const wellPositions = SEAT_ANGLE_TEMPLATES[9].map(a => new THREE.Vector2(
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

function createCasinoChair(assets) {
  const root = new THREE.Group();
  const leather = characterMat(0x512b3c, 0.53, { clearcoat: 0.28, clearcoatRoughness: 0.5 });
  const backLeather = characterMat(0x713847, 0.55, { clearcoat: 0.20, clearcoatRoughness: 0.55 });
  const stitching = makeMat(0xad7465, 0.64, 0.05);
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
  placeMesh(root, backGeo, leather, 0, 0, -0.86);
  sculptOval(root, assets.orb, backLeather, 0, 1.263, -0.715, 0.512, 0.627, 0.106);
  const piping = new THREE.CatmullRomCurve3([
    [-0.44, 0.65, -0.675], [-0.548, 1.16, -0.66], [-0.526, 1.68, -0.713],
    [-0.352, 1.912, -0.776], [0, 1.971, -0.804], [0.352, 1.912, -0.776],
    [0.526, 1.68, -0.713], [0.548, 1.16, -0.66], [0.44, 0.65, -0.675]
  ].map(point => new THREE.Vector3(...point)));
  placeMesh(root, new THREE.TubeGeometry(piping, 54, 0.016, 7), stitching, 0, 0, 0);
  const shadow = placeMesh(root, assets.contactGeo, assets.contactMat, 0, 0.025, 0);
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(1.82, 1.64, 1);

  for (const side of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const point = piping.getPoint(0.05 + i * 0.055);
      sculptOval(root, assets.detail, metal, side * Math.abs(point.x), point.y, point.z + 0.014,
        0.023, 0.023, 0.013);
    }
    for (const [x, y, z] of [[0.19, 1.5, -0.628], [0.23, 1.15, -0.627]]) {
      sculptOval(root, assets.detail, leather, side * x, y, z, 0.029, 0.029, 0.017);
    }
    const x = side * 0.69;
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
    node.castShadow = node.geometry !== assets.detail && node !== shadow;
    node.receiveShadow = node !== shadow;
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
const ANIMAL_STYLE = {
  bear:   { fur: 0xbd8055, cream: 0xf8dfb7, inner: 0xc4847d, dark: 0x4b2a28, silk: 0xb52e52, iris: '#8d4e36' },
  shark:  { fur: 0x609fcc, cream: 0xe4f4fc, inner: 0x7caddb, dark: 0x294967, silk: 0x178c89, iris: '#337d9e' },
  lion:   { fur: 0xf1b654, cream: 0xffe4b4, inner: 0xe59871, dark: 0x9a492d, silk: 0x6e4aab, iris: '#ae6230' },
  shiba:  { fur: 0xe39e56, cream: 0xffecd0, inner: 0xeea095, dark: 0x633d32, silk: 0xc83646, iris: '#704840' },
  fox:    { fur: 0xe97c41, cream: 0xffebd3, inner: 0xd18581, dark: 0x613449, silk: 0x2c8b75, iris: '#5b8371' },
  rabbit: { fur: 0xefe4f6, cream: 0xfff4f9, inner: 0xee9ebd, dark: 0xa55e82, silk: 0x7656ae, iris: '#82549e' }
};

function characterMat(color, roughness, options = {}) {
  const material = new THREE.MeshPhysicalMaterial({ color, roughness, ...options });
  // A broad portrait key and a soft view-space rim affect only character materials.
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', [
      'float portraitKey = smoothstep(-0.28, 0.84, dot(normal, vec3(-0.42, 0.56, 0.71)));',
      'float portraitRim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.8);',
      'outgoingLight += diffuseColor.rgb * (vec3(0.10, 0.075, 0.055) * portraitKey',
      '  + vec3(0.08, 0.12, 0.18) * portraitRim);',
      '#include <opaque_fragment>'
    ].join('\n'));
  };
  return material;
}

function sculptOval(parent, geometry, material, x, y, z, sx, sy, sz) {
  const mesh = placeMesh(parent, geometry, material, x, y, z);
  mesh.scale.set(sx, sy, sz);
  return mesh;
}

// Front-project the artwork across the curved surface. The rear samples its plain top edge.
function animalFaceGeometry(geometry) {
  const face = geometry.clone();
  const { position, uv } = face.attributes;
  for (let i = 0; i < position.count; i++) {
    const front = THREE.MathUtils.smoothstep(position.getZ(i), -0.32, 0.25);
    uv.setXY(i, 0.5 + position.getX(i) * 0.5,
      THREE.MathUtils.lerp(1, 0.5 + position.getY(i) * 0.5, front));
  }
  return face;
}

function paintAnimalFace(type, style, blinking) {
  return paintedTexture(256, 256, (ctx, width, height) => {
    const oval = (x, y, rx, ry, paint, tilt = 0) => {
      ctx.fillStyle = paint;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, tilt, 0, TAU);
      ctx.fill();
    };
    const base = '#' + style.fur.toString(16).padStart(6, '0');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, width, height);
    const forehead = ctx.createRadialGradient(121, 72, 8, 121, 72, 105);
    forehead.addColorStop(0, '#fff5dc36');
    forehead.addColorStop(1, '#fff5dc00');
    ctx.fillStyle = forehead;
    ctx.fillRect(12, 8, 232, 215);

    for (const side of [-1, 1]) {
      const x = 128 + side * (type === 'shark' ? 54 : 49);
      const y = 112;
      const cheekX = 128 + side * 69;
      const blush = ctx.createRadialGradient(cheekX, 150, 0, cheekX, 150, 22);
      blush.addColorStop(0, '#f4638f9c');
      blush.addColorStop(1, '#f4638f00');
      oval(cheekX, 150, 22, 13, blush, -side * 0.16);
      for (const offset of [-5, 1, 7]) oval(cheekX + offset, 149, 1.5, 2.8, '#fff0dc95', 0.35);

      ctx.lineCap = 'round';
      ctx.lineWidth = type === 'shiba' ? 7 : 3.5;
      ctx.strokeStyle = type === 'shiba' ? '#ffeac9' : '#50303baf';
      ctx.beginPath();
      ctx.moveTo(x - 11, y - 31);
      ctx.quadraticCurveTo(x, y - 37 + side * 2, x + 10, y - 31);
      ctx.stroke();

      if (blinking) {
        ctx.strokeStyle = '#342538';
        ctx.lineWidth = 4.8;
        ctx.beginPath();
        ctx.moveTo(x - 15, y + 1);
        ctx.quadraticCurveTo(x, y + 13, x + 15, y);
        ctx.stroke();
        continue;
      }
      const iris = ctx.createLinearGradient(x, y - 22, x, y + 23);
      iris.addColorStop(0, '#242234');
      iris.addColorStop(0.5, '#3d2b42');
      iris.addColorStop(1, style.iris);
      const tilt = -side * 0.12;
      oval(x, y, 19, 24, '#352733', tilt);
      oval(x, y + 1, 16, 21, '#fff2e9', tilt);
      oval(x - 1, y + 1, 13.7, 19, iris, tilt);
      oval(x - 1, y - 1, 8.8, 13, '#252032', tilt);
      oval(x - 6, y - 9, 5.4, 6.8, '#fffaf5', -0.44);
      oval(x + 5, y + 8, 3.2, 3.6, '#fff0e1');
      oval(x - 1, y + 15, 3.2, 1.7, '#ffd9b997');
    }
  });
}

function paintAnimalMuzzle(type, style) {
  return paintedTexture(256, 128, (ctx, width, height) => {
    ctx.fillStyle = '#' + style.cream.toString(16).padStart(6, '0');
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#593241';
    ctx.fillStyle = '#593241';
    ctx.lineWidth = 4;
    if (type === 'shark') {
      ctx.beginPath();
      ctx.moveTo(69, 60);
      ctx.bezierCurveTo(95, 70, 161, 70, 187, 60);
      ctx.bezierCurveTo(165, 93, 91, 93, 69, 60);
      ctx.fill();
      for (const x of [103, 128, 153]) {
        ctx.fillStyle = '#fff9ec';
        ctx.beginPath();
        ctx.moveTo(x - 6, 65);
        ctx.quadraticCurveTo(x, 68, x + 6, 65);
        ctx.quadraticCurveTo(x, 87, x - 6, 65);
        ctx.fill();
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(128, 49);
      ctx.lineTo(128, 69);
      ctx.moveTo(96, 70);
      ctx.quadraticCurveTo(108, 87, 128, 69);
      ctx.quadraticCurveTo(148, 87, 160, 70);
      ctx.stroke();
      if (type === 'rabbit') {
        ctx.fillStyle = '#fffefa';
        ctx.beginPath();
        ctx.roundRect(119, 74, 18, 13, 3);
        ctx.fill();
        ctx.stroke();
      }
      if (type === 'bear' || type === 'fox' || type === 'lion') {
        ctx.fillStyle = '#9d637680';
        for (const side of [-1, 1]) {
          for (const [dx, y] of [[25, 57], [39, 63], [30, 67]]) {
            ctx.beginPath();
            ctx.arc(128 + side * dx, y, 2.1, 0, TAU);
            ctx.fill();
          }
        }
      }
    }
  });
}

const ANIMAL_SUITS = {
  bear: [0x273144, 0x17202f, 0xfff4e5, 'bow'],
  shark: [0x35526a, 0x233a52, 0xe3f4ff, 'tie'],
  lion: [0x38283f, 0x564064, 0xfff1da, 'cravat'],
  shiba: [0x584037, 0x362732, 0xffecd2, 'tie'],
  fox: [0x244441, 0x173132, 0xf4eee1, 'cravat'],
  rabbit: [0x695581, 0x443557, 0xf5ecfb, 'bow']
};

function dressAnimal(chest, jacketColor, lapelColor, shirt, silk, gold, neckwear, oval) {
  const satin = characterMat(lapelColor, 0.49, { sheen: 0.35 });
  const waistcoat = characterMat(new THREE.Color(jacketColor).lerp(shirt.color, 0.17), 0.74);
  const panel = (material, points, offset) => {
    // Subdivide the pattern before draping it over the curved torso.
    const vertices = [];
    const normals = [];
    const outline = points.map(([x, y]) => new THREE.Vector2(x, y));
    const divisions = 7;
    for (const indices of THREE.ShapeUtils.triangulateShape(outline, [])) {
      const [a, b, c] = indices.map(index => outline[index]);
      const vertex = (u, v) => {
        const x = a.x + (b.x - a.x) * u / divisions + (c.x - a.x) * v / divisions;
        const y = a.y + (b.y - a.y) * u / divisions + (c.y - a.y) * v / divisions;
        const width = 0.423 - 0.75 * (y - 0.42) ** 2;
        const front = Math.sqrt(Math.max(0.008, width ** 2 - x ** 2));
        const normalLength = Math.hypot(0.94 * x, 1.41 * width * (y - 0.42), front);
        vertices.push(x, y, 0.94 * front + offset);
        normals.push(0.94 * x / normalLength, 1.41 * width * (y - 0.42) / normalLength, front / normalLength);
      };
      for (let u = 0; u < divisions; u++) {
        for (let v = 0; v < divisions - u; v++) {
          vertex(u, v);
          vertex(u + 1, v);
          vertex(u, v + 1);
          if (u + v < divisions - 1) {
            vertex(u + 1, v);
            vertex(u + 1, v + 1);
            vertex(u, v + 1);
          }
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    placeMesh(chest, geometry, material, 0, 0, 0);
  };
  panel(shirt, [[-0.16, 0.86], [0.16, 0.86], [0.19, 0.71], [0.09, 0.43], [-0.09, 0.43], [-0.19, 0.71]], 0.014);
  panel(waistcoat, [[0, 0.54], [0.13, 0.66], [0.19, 0.47], [0.14, 0.26], [-0.14, 0.26], [-0.19, 0.47], [-0.13, 0.66]], 0.018);
  for (const side of [-1, 1]) {
    const mirror = points => points.map(([x, y]) => [x * side, y]);
    panel(satin, mirror([[0.18, 0.83], [0.263, 0.75], [0.215, 0.68], [0.286, 0.635], [0.071, 0.43], [0.133, 0.69]]), 0.026);
    panel(shirt, mirror([[0.025, 0.81], [0.14, 0.866], [0.17, 0.799], [0.092, 0.724]]), 0.038);
    if (neckwear === 'bow') {
      panel(silk, mirror([[0, 0.751], [0.11, 0.788], [0.135, 0.763], [0.12, 0.714], [0.017, 0.731]]), 0.049);
    }
  }
  panel(silk, [[0.23, 0.628], [0.265, 0.665], [0.302, 0.648], [0.311, 0.616]], 0.038);
  panel(satin, [[0.215, 0.627], [0.318, 0.625], [0.313, 0.603], [0.218, 0.605]], 0.041);
  if (neckwear === 'bow') {
    oval(chest, silk, 0, 0.747, 0.38, 0.037, 0.033, 0.025);
  } else {
    const cravat = neckwear === 'cravat';
    const width = cravat ? 0.071 : 0.052;
    const hem = cravat ? 0.56 : 0.46;
    panel(silk, [[-0.027, 0.752], [0.027, 0.752], [width, hem + 0.04], [0, hem], [-width, hem + 0.04]], 0.045);
    panel(silk, [[-0.04, 0.784], [0.04, 0.784], [0.031, 0.737], [-0.031, 0.737]], 0.054);
    if (cravat) oval(chest, gold, 0, 0.697, 0.397, 0.023, 0.026, 0.015);
  }
  for (const y of [0.435, 0.345, 0.27]) oval(chest, gold, 0.021, y, y > 0.3 ? 0.421 : 0.404, 0.018, 0.018, 0.011);
  oval(chest, gold, -0.213, 0.681, 0.331, 0.017, 0.029, 0.013).rotation.z = -0.44;
}

function createAnimalModel(type, assets) {
  const style = ANIMAL_STYLE[type];
  const { detail, faceGeo, gold } = assets;
  const [jacketColor, lapelColor, shirtColor, neckwear] = ANIMAL_SUITS[type];
  const jacket = characterMat(jacketColor, 0.63, { sheen: 0.24 });
  const shirt = characterMat(shirtColor, 0.67);
  const fur = characterMat(style.fur, 0.59, { sheen: 0.16, sheenColor: 0xffdfc7 });
  const cream = characterMat(style.cream, 0.66);
  const inner = characterMat(style.inner, 0.68);
  const dark = characterMat(style.dark, 0.48);
  const silk = characterMat(style.silk, 0.38, { clearcoat: 0.24, clearcoatRoughness: 0.52 });
  const faces = [false, true].map(blink => characterMat(0xffffff, 0.64, {
    map: paintAnimalFace(type, style, blink), emissive: style.fur, emissiveIntensity: 0.045
  }));
  const muzzle = characterMat(0xffffff, 0.69, { map: paintAnimalMuzzle(type, style) });

  const body = new THREE.Group();
  const chest = new THREE.Group();
  chest.name = 'chest';
  body.add(chest);
  placeMesh(chest, assets.torsoGeo, jacket, 0, 0, 0).castShadow = true;
  const oval = (parent, material, x, y, z, sx, sy, sz) =>
    sculptOval(parent, detail, material, x, y, z, sx, sy, sz);
  dressAnimal(chest, jacketColor, lapelColor, shirt, silk, gold, neckwear, oval);

  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 1.07, 0.065);
  body.add(head);
  const face = sculptOval(head, faceGeo, faces[0], 0, 0, 0,
    type === 'shark' ? 0.493 : 0.452, 0.414, 0.422);
  face.name = 'face';
  face.castShadow = true;
  sculptOval(head, faceGeo, muzzle, 0, type === 'shark' ? -0.168 : -0.173,
    type === 'shark' ? 0.327 : 0.359, type === 'shark' ? 0.375 : 0.245, 0.14, 0.158);
  if (type !== 'shark') {
    oval(head, dark, 0, -0.116, 0.511, 0.061, 0.038, 0.031);
    oval(head, inner, -0.015, -0.104, 0.538, 0.018, 0.007, 0.004);
  }

  const tail = new THREE.Group();
  tail.name = 'tail';
  tail.position.set(0.27, 0.27, -0.245);
  body.add(tail);

  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.name = 'arm';
    arm.position.set(side * 0.33, 0.664, 0.017);
    arm.rotation.z = side * 0.25;
    body.add(arm);
    oval(arm, jacket, 0, -0.135, 0.048, 0.138, 0.197, 0.139);
    oval(arm, shirt, 0, -0.257, 0.095, 0.121, 0.063, 0.119);
    oval(arm, gold, side * 0.065, -0.255, 0.192, 0.017, 0.016, 0.011);
    oval(arm, type === 'fox' ? dark : fur, 0, -0.307, 0.112, 0.137, 0.097, 0.128);
    const paw = new THREE.Group();
    paw.name = 'seatedPaw';
    body.add(paw);
    oval(paw, jacket, side * 0.213, 0.117, 0.171, 0.176, 0.117, 0.206).castShadow = true;
    oval(paw, type === 'fox' ? dark : cream, side * 0.213, 0.122, 0.344, 0.124, 0.072, 0.104);
    if (type === 'shark') continue;

    const ear = new THREE.Group();
    ear.name = 'ear';
    ear.position.set(side * (type === 'rabbit' ? 0.18 : 0.30), 0.321, -0.022);
    ear.rotation.z = -side * (type === 'rabbit' ? 0.22 : 0.32);
    head.add(ear);
    if (type === 'fox' || type === 'shiba') {
      const length = type === 'fox' ? 0.286 : 0.211;
      const outer = sculptOval(ear, assets.taperGeo, fur, 0, -0.055, 0, 0.16, length, 0.112);
      outer.castShadow = true;
      sculptOval(ear, assets.taperGeo, inner, 0, -0.018, 0.074, 0.093, length * 0.79, 0.049);
      for (let i = 0; i < 2; i++) {
        oval(head, cream, side * (0.27 + i * 0.067), -0.153 - i * 0.041, 0.285 - i * 0.048,
          0.153, 0.079 - i * 0.014, 0.103).rotation.z = side * 0.4;
      }
    } else {
      const long = type === 'rabbit';
      oval(ear, fur, 0, long ? 0.204 : 0.045, 0, long ? 0.108 : 0.135,
        long ? 0.309 : 0.142, 0.094).castShadow = true;
      oval(ear, inner, 0, long ? 0.225 : 0.056, 0.072, long ? 0.063 : 0.088,
        long ? 0.232 : 0.088, 0.036);
    }
  }

  if (type === 'shark') {
    sculptOval(head, assets.taperGeo, fur, 0, 0.31, -0.108, 0.087, 0.252, 0.165).rotation.x = -0.43;
    tail.position.set(0.283, 0.29, -0.207);
    oval(tail, fur, 0.143, 0.071, -0.025, 0.208, 0.089, 0.078).rotation.z = 0.34;
    for (const side of [-1, 1]) {
      oval(tail, fur, 0.292, 0.107 + side * 0.086, -0.043, 0.075, 0.14, 0.051).rotation.z = -side * 0.54;
      for (let i = 0; i < 3; i++) {
        oval(head, inner, side * (0.399 + i * 0.012), -0.077 - i * 0.027, 0.216 - i * 0.018,
          0.018, 0.008, 0.017).rotation.z = side * 0.36;
      }
    }
  } else if (type === 'lion') {
    const mane = characterMat(0xc36636, 0.62);
    oval(head, dark, 0, -0.013, -0.122, 0.51, 0.512, 0.277);
    for (let i = 0; i < 13; i++) {
      const a = i * TAU / 13;
      oval(head, i % 3 ? mane : dark, Math.sin(a) * 0.41, Math.cos(a) * 0.405, -0.079,
        0.149, 0.182, 0.231).rotation.z = -a + 0.25;
    }
    oval(tail, fur, 0.13, 0.074, -0.02, 0.066, 0.173, 0.065).rotation.z = -0.88;
    oval(tail, mane, 0.245, 0.18, -0.025, 0.095, 0.116, 0.075).rotation.z = -0.58;
  } else if (type === 'shiba') {
    const curl = placeMesh(tail, assets.curlGeo, fur, 0.16, 0.15, 0);
    curl.rotation.z = -0.8;
    oval(tail, cream, 0.20, 0.108, 0.022, 0.064, 0.068, 0.062);
  } else if (type === 'fox') {
    oval(tail, fur, 0.128, 0.183, -0.016, 0.155, 0.24, 0.136).rotation.z = -0.60;
    oval(tail, cream, 0.22, 0.331, -0.016, 0.124, 0.157, 0.105).rotation.z = -0.64;
  } else {
    tail.position.set(0, 0.26, -0.365);
    oval(tail, fur, 0, 0, 0, 0.109, 0.10, 0.095);
    if (type === 'rabbit') {
      for (const side of [-1, 1]) oval(tail, cream, side * 0.054, 0.05, -0.013, 0.071, 0.072, 0.069);
    }
  }

  collectObjectResources(body, true, assets.resources);
  for (const material of faces) assets.resources.add(material).add(material.map);
  return { body, faces, jacket, dark, gold };
}

function createCharacterAssets() {
  const assets = {
    resources: new Set(),
    animals: new Map(),
    orb: new THREE.SphereGeometry(1, 28, 18),
    detail: new THREE.SphereGeometry(1, 16, 12),
    gold: characterMat(0xe9b871, 0.32, { metalness: 0.38 }),
    torsoGeo: sculptLathe([
      [0, 0.025], [0.25, 0.041], [0.367, 0.133], [0.414, 0.367],
      [0.391, 0.583], [0.332, 0.754], [0.246, 0.883], [0, 0.935]
    ], 0.93, 32, 27),
    taperGeo: sculptLathe([[0, 0], [0.76, 0.11], [0.98, 0.37], [0.80, 0.62],
      [0.40, 0.88], [0, 1]], 1, 20, 20),
    curlGeo: new THREE.TorusGeometry(0.117, 0.058, 9, 24, TAU * 0.83),
    haloGeo: new THREE.RingGeometry(0.58, 0.78, 36)
  };
  assets.faceGeo = animalFaceGeometry(assets.orb);
  for (const resource of Object.values(assets)) {
    if (resource.isBufferGeometry || resource.isMaterial) assets.resources.add(resource);
  }

  const contactMap = paintedTexture(64, 64, (ctx, w, h) => {
    const shadow = ctx.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, w / 2);
    shadow.addColorStop(0, '#170e21bb');
    shadow.addColorStop(0.45, '#170e2177');
    shadow.addColorStop(1, '#170e2100');
    ctx.fillStyle = shadow;
    ctx.fillRect(0, 0, w, h);
  });
  assets.contactGeo = new THREE.PlaneGeometry(1, 1);
  assets.contactMat = unlit(0xffffff, { map: contactMap, transparent: true, depthWrite: false, polygonOffset: true,
    polygonOffsetFactor: -1 });
  assets.resources.add(assets.contactGeo).add(assets.contactMat).add(contactMap);
  assets.chair = createCasinoChair(assets);
  assets.chairCenter = new THREE.Box3().setFromObject(assets.chair).getCenter(new THREE.Vector3());
  collectObjectResources(assets.chair, true, assets.resources);
  return assets;
}

function createAnimalAvatar(type, assets) {
  if (!assets.animals.has(type)) assets.animals.set(type, createAnimalModel(type, assets));
  const model = assets.animals.get(type);
  const root = new THREE.Group();
  root.scale.setScalar(AVATAR_SCALE);
  // Gift motion layers over the body and head's existing pose animation.
  const reactionPivot = new THREE.Group();
  root.add(reactionPivot);
  const bodyPivot = model.body.clone();
  reactionPivot.add(bodyPivot);
  const headGroup = bodyPivot.getObjectByName('head');
  const headMeshes = [];
  headGroup.traverse(node => {
    if (node.isMesh) headMeshes.push(node);
  });
  const ears = headGroup.children.filter(node => node.name === 'ear');
  const arms = bodyPivot.children.filter(node => node.name === 'arm');
  const haloMat = unlit(0xffd479, { transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const halo = placeMesh(root, assets.haloGeo, haloMat, 0,
    (0.019 - SEAT_CUSHION_TOP_Y) / AVATAR_SCALE, -0.18 / AVATAR_SCALE);
  halo.rotation.x = -Math.PI / 2;
  halo.visible = false;
  const avatar = {
    type, root, reactionPivot, bodyPivot, headGroup, headMeshes, ears, arms, faces: model.faces,
    face: headGroup.getObjectByName('face'), chest: bodyPivot.getObjectByName('chest'),
    tail: bodyPivot.getObjectByName('tail'), halo, haloMat
  };
  // Retain the live pivots: the cue stance and bat may already be attached.
  const pivots = [avatar.chest, headGroup, avatar.tail, ...arms];
  const original = pivots.map(pivot => [...pivot.children]);
  loadAvatarModel(type).then(rig => {
    if (!rig || !root.parent) return;
    // A late avatar load replaces the meshes underneath the live cue stance.
    if (avatar.poolSight) { avatar.poolSight.close(); avatar.poolSight = null; }
    const replacements = [rig.chest, rig.head, rig.tail, ...rig.arms];
    if (avatar.legs) {
      pivots.push(...avatar.legs);
      original.push(...avatar.legs.map(leg => [...leg.children]));
      replacements.push(...rig.legs);
    }
    for (const child of [...bodyPivot.children]) {
      if (child.name === 'seatedPaw') child.removeFromParent();
    }
    if (!avatar.legs) {
      for (const part of [...rig.body.children]) if (part.name.startsWith('seatedPaw_')) bodyPivot.add(part);
    }
    replacements.forEach((node, i) => {
      for (const old of original[i]) old.removeFromParent();
      node.position.set(0, 0, 0);
      pivots[i].add(node);
    });
    avatar.ears = rig.ears;
    avatar.eyes = rig.eyes;
    avatar.faces = null;
    avatar.face = rig.face;
    headMeshes.length = 0;
    headGroup.traverse(node => { if (node.isMesh) headMeshes.push(node); });
    root.name = rig.body.name;
  });
  return avatar;
}

function createWalkAvatar(type, assets, isSelf) {
  const avatar = createAnimalAvatar(type, assets);
  const { root, bodyPivot } = avatar;
  const { jacket, dark, gold } = assets.animals.get(type);
  avatar.halo.position.set(0, 0.026, 0);
  avatar.halo.visible = false;
  avatar.haloMat.color.setHex(0x6ae5df);
  for (const part of [...bodyPivot.children]) {
    if (part.name === 'seatedPaw') bodyPivot.remove(part);
  }
  const legs = [-1, 1].map(side => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.177, 0.18, -0.012);
    bodyPivot.add(leg);
    sculptOval(leg, assets.detail, jacket, 0, -0.24, 0, 0.143, 0.37, 0.132).castShadow = true;
    sculptOval(leg, assets.detail, dark, 0, -0.56, 0.077, 0.153, 0.103, 0.223).castShadow = true;
    sculptOval(leg, assets.detail, gold, 0, -0.50, 0.166, 0.078, 0.017, 0.055);
    return leg;
  });
  const shadow = placeMesh(root, assets.contactGeo, assets.contactMat, 0, 0.022, 0);
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(1.62, 1.30, 1);
  const label = createWalkLabel(root, type === 'rabbit' ? 2.78 : 2.48);
  label.sprite.scale.set(1.55, 0.37, 1);
  return Object.assign(avatar, { legs, label, shadow, isSelf, stride: 0, pace: 0, airborneBlend: 0, walkPose: null, batMesh: null });
}

function createWalkLabel(root, y) {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 92;
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false });
  const sprite = new THREE.Sprite(material);
  sprite.position.set(0, y, 0);
  sprite.scale.set(2.0, 0.48, 1);
  root.add(sprite);
  return { sprite, material, ctx: canvas.getContext('2d') };
}

const RUN_WIND_STREAKS = 8;

function createRunWind() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RUN_WIND_STREAKS * 12), 3)
    .setUsage(THREE.DynamicDrawUsage));
  const uvs = [], indices = [];
  for (let i = 0; i < RUN_WIND_STREAKS; i++) {
    const first = i * 4;
    uvs.push(0, 0, 0, 1, 1, 0, 1, 1);
    indices.push(first, first + 2, first + 1, first + 1, first + 2, first + 3);
  }
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { strength: { value: 0 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float strength;
      varying vec2 vUv;
      void main() {
        float alpha = smoothstep(0.0, 0.22, vUv.x) * (1.0 - vUv.x);
        alpha *= 1.0 - abs(2.0 * vUv.y - 1.0);
        gl_FragColor = vec4(0.72, 0.90, 1.0, strength * alpha);
      }
    `
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Sprint wind';
  mesh.frustumCulled = false;
  mesh.visible = false;
  return { mesh, direction: new THREE.Vector3(), strength: 0, phase: 0 };
}

export function projectAbsoluteClubSeats(view){
  const taken=new Set(), poses=[];
  for(let index=0;index<4;index++){
    const seat=view?.seats?.[index];
    if(!seat||seat.away||!(seat.uid||seat.bot)||taken.has(seat.uid))continue;
    if(seat.uid)taken.add(seat.uid);
    poses.push({index,uid:seat.uid??null,bot:Boolean(seat.bot),
      avatar:AVATAR_TYPES.includes(seat.avatar)?seat.avatar:AVATAR_TYPES[index],
      name:seat.name,wind:seat.wind,points:seat.points});
  }
  return {poses,taken};
}

export function formatClubSeatName(seat,speaking=false,{showPoints=true,showWind=true}={}) {
  if(!seat)return '';
  const actual=String(seat.name??'').trim();
  const name=!showWind&&seat.bot&&/^AI\s*·\s*[东南西北]$/.test(actual)?'AI':actual;
  const wind=showWind?'东南西北'[seat.wind]:'';
  const points=showPoints&&Number.isFinite(seat.points)?seat.points.toLocaleString('zh-CN'):'';
  const text=[name,wind,points].filter(Boolean).join(' · ');
  return speaking&&text?'◖ '+text:text;
}

// Bounds and obstacles are in canvas CSS pixels; the selected pill may shrink in a packed cabin.
export function placeClubNameplate(anchor,size,bounds,obstacles=[]) {
  const {left,right,top,bottom}=bounds;
  if(right<=left||bottom<=top)return null;
  const ax=Number.isFinite(anchor?.x)?anchor.x:(left+right)/2;
  const ay=Number.isFinite(anchor?.y)?anchor.y:(top+bottom)/2;
  const collides=r=>obstacles.some(o=>r.x<o.x+o.width+4&&r.x+r.width>o.x-4&&r.y<o.y+o.height+4&&r.y+r.height>o.y-4);
  if(!(size.width>0&&size.height>0))return null;
  for(const scale of [1,.85,.7]){
    const fit=Math.min(scale,(right-left)/size.width,(bottom-top)/size.height);
    const width=Math.min(right-left,size.width*fit), height=Math.min(bottom-top,size.height*fit);
    const midX=(left+right)/2, midY=(top+bottom)/2;
    const xs=[ax,ax-width*.8,ax+width*.8,left+width/2,right-width/2,midX];
    const ys=[ay,ay-height*1.35,ay+height*1.35,top+height/2,bottom-height/2,midY];
    let best=null, distance=Infinity;
    for(const cx of xs)for(const cy of ys){
      const x=Math.min(right-width,Math.max(left,cx-width/2));
      const y=Math.min(bottom-height,Math.max(top,cy-height/2));
      const r={x,y,width,height};
      const cost=(x+width/2-ax)**2+(y+height/2-ay)**2;
      if(cost<distance&&!collides(r)){best=r;distance=cost;}
    }
    if(best)return best;
  }
  return null;
}

const headProject=new THREE.Vector3(), headToCamera=new THREE.Matrix4();
export function projectClubHead(headMeshes,camera,width,height){
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for(const mesh of headMeshes){
    const geometry=mesh.geometry;
    if(!geometry.boundingBox)geometry.computeBoundingBox();
    const {min,max}=geometry.boundingBox;
    mesh.updateWorldMatrix(true,false);
    headToCamera.multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld);
    let visible=false, meshLeft=Infinity, meshRight=-Infinity, meshTop=Infinity, meshBottom=-Infinity;
    for(const x of [min.x,max.x])for(const y of [min.y,max.y])for(const z of [min.z,max.z]){
      headProject.set(x,y,z).applyMatrix4(headToCamera);
      visible ||= headProject.z<=-camera.near;
      // A box crossing the near plane can extend past the canvas.
      headProject.z=Math.min(headProject.z,-camera.near);
      headProject.applyMatrix4(camera.projectionMatrix);
      const u=(headProject.x+1)*width/2,v=(1-headProject.y)*height/2;
      meshLeft=Math.min(meshLeft,u);meshRight=Math.max(meshRight,u);
      meshTop=Math.min(meshTop,v);meshBottom=Math.max(meshBottom,v);
    }
    if(!visible)continue;
    left=Math.min(left,meshLeft);right=Math.max(right,meshRight);
    top=Math.min(top,meshTop);bottom=Math.max(bottom,meshBottom);
  }
  if(left>=width||right<=0||top>=height||bottom<=0)return null;
  return {x:left,y:top,width:right-left,height:bottom-top};
}

export function placeClubLiftNameplate(anchor,size,bounds,obstacles,head){
  if(!head)return placeClubNameplate(anchor,size,bounds,obstacles);
  const gap=6;
  const above={...bounds,bottom:Math.min(bounds.bottom,head.y-gap)};
  const target={x:head.x+head.width/2,y:above.bottom-size.height/2};
  const place=(region,point)=>{
    const rect=placeClubNameplate(point,size,region,obstacles);
    return rect&&rect.height>=size.height*.7?rect:null;
  };
  const over=place(above,target);
  if(over)return over;
  const left=place({...bounds,right:Math.min(bounds.right,head.x-gap)},target);
  const right=place({...bounds,left:Math.max(bounds.left,head.x+head.width+gap)},target);
  if(!left||!right)return left??right;
  return left.width>=right.width?left:right;
}

const keyProject=new THREE.Vector3(), keyBounds=new THREE.Box3();
export function ownClubNameSize(width,height,aspect){
  const size=Math.min(THREE.MathUtils.clamp(height*.058,38,54),width*.54/aspect);
  return {width:size*aspect,height:size};
}
export function clubNameOpacity(rect,keys=[]){
  if(!rect)return 0;
  return keys.some(k=>rect.x<k.x+k.width&&rect.x+rect.width>k.x&&rect.y<k.y+k.height&&rect.y+rect.height>k.y) ? .28 : 1;
}
export function projectClubLiftKeys(keys,camera,width,height,atCall=false){
  const projected=[];
  for(const {id,cap} of keys){
    if(!cap.visible||id==null||(atCall?id!=='call':id==='call')||(atCall&&!cap.userData.active))continue;
    cap.updateWorldMatrix(true,false);
    keyBounds.setFromObject(cap);
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    for(const x of [keyBounds.min.x,keyBounds.max.x])for(const y of [keyBounds.min.y,keyBounds.max.y])for(const z of [keyBounds.min.z,keyBounds.max.z]){
      keyProject.set(x,y,z).project(camera);
      if(keyProject.z<-1||keyProject.z>1)continue;
      const u=(keyProject.x+1)*width/2,v=(1-keyProject.y)*height/2;
      left=Math.min(left,u);right=Math.max(right,u);top=Math.min(top,v);bottom=Math.max(bottom,v);
    }
    if(Number.isFinite(left)&&right>=0&&left<=width&&bottom>=0&&top<=height)projected.push({id,x:left,y:top,width:right-left,height:bottom-top});
  }
  return projected;
}

function setWalkLabel(label, text, accent) {
  if (label.text === text && label.accent === accent) return;
  drawWalkLabel(label, text, accent);
  label.text = text;
  label.accent = accent;
}

const NAME_FONT='600 44px "Segoe UI", "Microsoft YaHei", sans-serif';
export function measureNameplate(ctx,name) {
  ctx.font=NAME_FONT;
  const metrics=ctx.measureText(name);
  const ink=Math.max(metrics.width,(metrics.actualBoundingBoxLeft||0)+(metrics.actualBoundingBoxRight||0));
  return {width:Math.max(76,Math.ceil(Number.isFinite(ink)?ink+42:42)),height:76};
}

function drawWalkLabel({ ctx, material, sprite }, name, accent) {
  const {canvas}=ctx, {width,height}=measureNameplate(ctx,name);
  if(canvas.width!==width||canvas.height!==height){
    canvas.width=width;canvas.height=height;
    // Three textures have fixed GPU dimensions after upload; replace rather than resize in place.
    material.map.dispose();
    material.map=new THREE.CanvasTexture(canvas);
    material.map.colorSpace=THREE.SRGBColorSpace;
  }
  const rootNameHeight=sprite.scale.y;
  sprite.scale.set(rootNameHeight*width/height,rootNameHeight,1);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#111722ee';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(4,4,width-8,height-8,24);
  ctx.fill();
  ctx.stroke();
  ctx.font=NAME_FONT; // A canvas size change resets all context styles.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff4df';
  ctx.fillText(name,width/2,height/2);
  material.map.needsUpdate = true;
}

function createGiftProjectile(tomato) {
  const group = new THREE.Group();
  const orb = new THREE.SphereGeometry(1, 24, 16);
  const green = new THREE.MeshStandardMaterial({ color: 0x398b32, roughness: 0.57 });
  if (tomato) {
    const skin = new THREE.MeshPhysicalMaterial({
      color: 0xf02620, roughness: 0.29, clearcoat: 0.5, emissive: 0x690400, emissiveIntensity: 0.38
    });
    sculptOval(group, orb, skin, 0, 0, 0, 0.245, 0.198, 0.234);
    const calyx = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const angle = i * TAU / 10;
      const radius = i % 2 === 0 ? 0.152 : 0.051;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      if (i === 0) calyx.moveTo(x, y);
      else calyx.lineTo(x, y);
    }
    calyx.closePath();
    placeMesh(group, new THREE.ShapeGeometry(calyx), green, 0, 0.191, 0).rotation.x = -Math.PI / 2;
    beam(group, green, new THREE.Vector3(0, 0.185, 0), new THREE.Vector3(0.024, 0.252, 0.012), 0.022);
    return group;
  }

  beam(group, green, new THREE.Vector3(0.045, -0.42, 0), new THREE.Vector3(0, 0.105, 0), 0.021);
  for (const side of [-1, 1]) {
    const leaf = sculptOval(group, orb, green, side * 0.09, side * 0.095 - 0.16, 0, 0.117, 0.043, 0.021);
    leaf.rotation.set(0.3 * side, 0, 0.57 * side);
  }
  sculptOval(group, orb, green, 0, 0.088, 0, 0.122, 0.058, 0.122);
  const layers = [
    { color: 0xa81030, count: 6, radius: 0.13, height: 0.15, width: 0.115, tilt: 0.64 },
    { color: 0xe73a54, count: 5, radius: 0.09, height: 0.211, width: 0.086, tilt: 0.4 },
    { color: 0xf75e72, count: 3, radius: 0.042, height: 0.266, width: 0.058, tilt: 0.24 }
  ];
  for (const { color, count, radius, height, width, tilt } of layers) {
    const material = new THREE.MeshStandardMaterial({
      color, roughness: 0.46, emissive: color, emissiveIntensity: 0.19
    });
    for (let i = 0; i < count; i++) {
      const angle = (i + 0.35 / count) * TAU / count;
      const petal = sculptOval(group, orb, material, Math.sin(angle) * radius, height,
        Math.cos(angle) * radius, width, width * 1.21, width * 0.40);
      petal.rotation.set(tilt, angle, 0.18, 'YXZ');
    }
  }
  return group;
}

function createTomatoStain() {
  const outline = new THREE.Shape();
  const points = [0.98, 0.66, 0.86, 0.56, 1.31, 0.62, 0.83, 1.12, 0.63, 1.2, 0.64, 0.89, 1.16, 0.64]
    .map((radius, i, radii) => {
      const angle = i * TAU / radii.length;
      return new THREE.Vector2(Math.cos(angle) * radius * 0.228, Math.sin(angle) * radius * 0.146);
    });
  const midpoint = (a, b) => a.clone().lerp(b, 0.5);
  const start = midpoint(points.at(-1), points[0]);
  outline.moveTo(start.x, start.y);
  points.forEach((point, i) => {
    const end = midpoint(point, points[(i + 1) % points.length]);
    outline.quadraticCurveTo(point.x, point.y, end.x, end.y);
  });
  outline.closePath();
  return new THREE.Mesh(new THREE.ShapeGeometry(outline), unlit(0xd91924, {
    transparent: true, opacity: 0.82, depthWrite: false, side: THREE.DoubleSide
  }));
}

function createGiftGlowTexture() {
  return paintedTexture(64, 64, (ctx, width, height) => {
    const gradient = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, width / 2);
    gradient.addColorStop(0, '#ffffffff');
    gradient.addColorStop(0.46, '#ffffffa0');
    gradient.addColorStop(1, '#ffffff00');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  });
}

function createRoseCheeks(headGroup) {
  const group = new THREE.Group();
  const material = unlit(0xff79a7, {
    map: createGiftGlowTexture(), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide
  });
  const patch = new THREE.PlaneGeometry(0.27, 0.17);
  for (const side of [-1, 1]) {
    const cheek = placeMesh(group, patch, material, side * 0.327, -0.092, 0.342);
    cheek.rotation.y = side * 0.77;
  }
  headGroup.add(group);
  return { group, material };
}


// Smooth profiles for the porcelain head, fitted vest and neck.
function sculptLathe(profile, depth, rings = 40, sides = 48) {
  const spline = new THREE.CatmullRomCurve3(profile.map(([radius, y]) => new THREE.Vector3(radius, y, 0)));
  const points = spline.getPoints(rings).map(({ x, y }) => new THREE.Vector2(Math.max(0, x), y));
  return new THREE.LatheGeometry(points, sides).scale(1, 1, depth);
}

// Sweep elliptical cross-sections along a curve with individually tapered widths.
function dealerStrand(parent, material, sections, depth = 0.6, front = new THREE.Vector3(0, 0, 1)) {
  const curve = new THREE.CatmullRomCurve3(sections.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const stepsPerSection = 8;
  const lengthSteps = (sections.length - 1) * stepsPerSection;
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
    const section = Math.min(sections.length - 2, Math.floor(i / stepsPerSection));
    const fraction = THREE.MathUtils.smoothstep(i / stepsPerSection - section, 0, 1);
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
  return shoe;
}

function createAnimeDealer(type, faceTextures) {
  const palette = DEALER_PALETTES[type];
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const skin = characterMat(DEALER_MAKEUP[type].skin, 0.65);
  const hairFinish = { clearcoat: 0.37, clearcoatRoughness: 0.37 };
  const hair = characterMat(palette.hair, 0.34, hairFinish);
  const hairShadow = characterMat(palette.shadow, 0.43, hairFinish);
  const hairLight = characterMat(palette.highlight, 0.36, hairFinish);
  const hairGlint = characterMat(new THREE.Color(palette.hair).lerp(new THREE.Color(palette.highlight), 0.5),
    0.31, hairFinish);
  const vest = characterMat(palette.vest, 0.59, { sheen: 0.29, sheenColor: palette.silk });
  const folds = characterMat(new THREE.Color(palette.vest).lerp(new THREE.Color(palette.silk), 0.25), 0.65);
  const white = characterMat(0xfff6ee, 0.72);
  const cuffMat = characterMat(0xfff4ee, 0.59, { sheen: 0.15, sheenColor: 0xffffff });
  const gloveSeam = characterMat(0xe1c9c0, 0.68);
  const silk = characterMat(palette.silk, 0.34, { clearcoat: 0.27 });
  const gold = characterMat(0xd7ad69, 0.34, { metalness: 0.52 });
  const pearl = characterMat(0xf9e5dc, 0.38, { clearcoat: 0.36 });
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

  const jacket = placeMesh(bodyGroup, sculptLathe([
    [0, 0.03], [0.49, 0.05], [0.57, 0.12], [0.54, 0.48],
    [0.48, 0.84], [0.47, 1.11], [0.46, 1.19], [0, 1.2]
  ], 0.62), vest, 0, 0, 0);
  const waistcoat = placeMesh(bodyGroup, sculptLathe([
    [0, 0.91], [0.49, 0.94], [0.49, 1.04], [0.40, 1.29], [0.41, 1.5],
    [0.51, 1.79], [0.51, 1.93], [0.43, 2.03], [0.24, 2.1], [0, 2.11]
  ], 0.65), vest, 0, 0, 0.02);
  jacket.castShadow = waistcoat.castShadow = true;

  placeMesh(bodyGroup, sculptLathe([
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
  placeMesh(bodyGroup, bib, white, 0, 0, 0.031);
  for (const side of [-1, 1]) {
    curveLine(bodyGroup, gold, [
      [side * 0.19, 1.91, 0.369], [side * 0.097, 1.73, 0.38], [0, 1.58, 0.362]
    ], 0.009);
    const collar = dealerFabric(bodyGroup, cuffMat, side * 0.022, 2.01, 0.296, shape => {
      shape.moveTo(0, 0.057).lineTo(0.124, 0.099).lineTo(0.169, -0.005).lineTo(0.081, -0.095).closePath();
    });
    collar.scale.x = side;
    collar.rotation.x = -0.68;
    const bow = dealerFabric(bodyGroup, silk, 0, 1.959, 0.406, shape => {
      shape.moveTo(0, 0.009).bezierCurveTo(0.044, 0.035, 0.135, 0.09, 0.153, 0.055);
      shape.quadraticCurveTo(0.175, 0.01, 0.151, -0.052);
      shape.bezierCurveTo(0.135, -0.077, 0.043, -0.034, 0, -0.013).closePath();
    }, 0.014);
    bow.scale.x = side;
    bow.rotation.y = side * 0.14;
    if (type !== 'miku') bow.scale.set(side * 0.71, 0.65, 0.74);
    const lapel = dealerFabric(bodyGroup, folds, side * 0.107, 1.85, 0.35, shape => {
      shape.moveTo(0.13, 0.17).lineTo(0.25, 0.09).lineTo(0.169, 0.024).lineTo(0.20, -0.006)
        .quadraticCurveTo(0.128, -0.13, 0.009, -0.27).quadraticCurveTo(0.077, -0.112, 0.098, 0.071).closePath();
    }, 0.011);
    lapel.scale.x = side;
    lapel.rotation.set(0.15, side * 0.44, 0);
    curveLine(bodyGroup, gold, [
      [side * 0.24, 1.34, 0.244], [side * 0.31, 1.36, 0.205], [side * 0.35, 1.38, 0.154]
    ], 0.008);
    for (const [y, z] of [[1.22, 0.273], [1.13, 0.3]]) {
      curveLine(bodyGroup, folds, [
        [side * 0.123, y - 0.013, z + 0.017], [side * 0.239, y, z - 0.019],
        [side * 0.35, y + 0.048, z - 0.105]
      ], 0.007);
    }
    curveLine(bodyGroup, gold, [
      [side * 0.015, 0.991, 0.342], [side * 0.22, 1.029, 0.313], [side * 0.418, 1.125, 0.18]
    ], 0.009);
  }
  oval(bodyGroup, silk, 0, 1.959, 0.43, 0.039, 0.041, 0.027);
  if (type === 'sakura') {
    const brooch = oval(bodyGroup, gold, 0, 1.921, 0.441, 0.033, 0.043, 0.015);
    brooch.rotation.z = -0.22;
    oval(bodyGroup, pearl, 0, 1.923, 0.454, 0.018, 0.029, 0.009);
  } else if (type === 'yuki') {
    for (const side of [-1, 1]) {
      const ribbon = dealerFabric(bodyGroup, silk, side * 0.026, 1.94, 0.421, shape => {
        shape.moveTo(0, 0).lineTo(0.042, -0.012).lineTo(0.091, -0.22).lineTo(0.056, -0.193)
          .lineTo(0.04, -0.226).closePath();
      }, 0.006);
      ribbon.scale.x = side;
      ribbon.rotation.x = 0.06;
    }
  }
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
    glove.name = 'wrist';
    glove.position.set(-side * 0.062, -0.46, 0.52);
    glove.rotation.y = -side * 0.25;
    arm.add(glove);
    const cuff = placeMesh(glove, new THREE.CylinderGeometry(0.078, 0.083, 0.076, 24),
      cuffMat, 0, 0, -0.01);
    cuff.rotation.x = Math.PI / 2;
    const band = placeMesh(glove, new THREE.TorusGeometry(0.079, 0.006, 6, 22), gold, 0, 0, 0.025);
    band.scale.y = 0.95;
    oval(glove, gold, side * 0.039, 0.069, -0.017, 0.018, 0.01, 0.018);
    oval(glove, cuffMat, 0, 0, 0.061, 0.073, 0.043, 0.087);
    for (let i = 0; i < 4; i++) {
      const x = side * (i - 1.5) * 0.034;
      const length = [0.074, 0.081, 0.073, 0.055][i];
      oval(glove, cuffMat, x, -0.009, 0.113 + length * 0.27, 0.021, 0.023, length).rotation.x = i * -0.063;
      if (i < 3) oval(glove, gloveSeam, x * 0.65, 0.039, 0.059, 0.0032, 0.005, 0.029);
    }
    oval(glove, cuffMat, -side * 0.058, -0.013, 0.065, 0.028, 0.029, 0.056).rotation.y = -side * 0.48;
    return arm;
  };
  const leftArm = makeArm(-1);
  const rightArm = makeArm(1);
  const shoe = createDealerShoe(root, gold, vest);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 2.586, 0.034);
  bodyGroup.add(headGroup);
  const jaw = type === 'sakura' ? 1.035 : type === 'yuki' ? 0.92 : 0.97;
  const headGeometry = sculptLathe([
    [0, -0.433], [0.118 * jaw, -0.416], [0.244 * jaw, -0.356], [0.321 * jaw, -0.272],
    [0.389 * jaw, -0.156], [0.431, -0.022], [0.433, 0.118], [0.402, 0.267],
    [0.315, 0.385], [0.17, 0.45], [0, 0.471]
  ], 0.86, 56, 64);
  const faceUV = headGeometry.attributes.uv;
  const vertices = headGeometry.attributes.position;
  for (let i = 0; i < faceUV.count; i++) {
    const x = vertices.getX(i);
    const y = vertices.getY(i);
    const z = vertices.getZ(i);
    const u = 0.5 + x / 1.02;
    faceUV.setXY(i, z >= 0 ? u : THREE.MathUtils.lerp(u, x < 0 ? 0 : 1, Math.min(1, -z * 7)),
      0.5 + y / 1.02);
    if (z > 0) {
      const nose = 0.038 * Math.exp(-((x / 0.061) ** 2 + ((y + 0.068) / 0.078) ** 2));
      const lips = 0.016 * Math.exp(-((x / 0.095) ** 2 + ((y + 0.13) / 0.022) ** 2));
      vertices.setZ(i, z + (nose + lips) * Math.min(1, z * 6));
    }
  }
  headGeometry.computeVertexNormals();
  const faceMaterial = characterMat(0xfaf2eb, 0.65, { map: faceTextures[0], envMapIntensity: 0.22 });
  const head = placeMesh(headGroup, headGeometry, faceMaterial, 0, 0, 0);
  head.castShadow = true;
  for (const side of [-1, 1]) {
    oval(headGroup, skin, side * 0.43, -0.096, 0.019, 0.061, 0.104, 0.064);
    oval(headGroup, gold, side * 0.437, -0.163, 0.068, 0.023, 0.028, 0.016);
    curveLine(headGroup, gold, [[side * 0.439, -0.174, 0.073], [side * 0.450, -0.206, 0.072],
      [side * 0.438, -0.231, 0.079]], 0.005);
    oval(headGroup, type === 'miku' ? silk : pearl, side * 0.438, -0.237, 0.079, 0.014, 0.025, 0.015);
  }

  const cap = new THREE.PlaneGeometry(1, 1, 48, 20);
  const capPositions = cap.attributes.position;
  const capUV = cap.attributes.uv;
  for (let i = 0; i < capPositions.count; i++) {
    const angle = (capUV.getX(i) - 0.5) * TAU;
    const front = (1 + Math.cos(angle)) / 2;
    const frontHem = type === 'sakura' ? 1.33 : type === 'yuki' ? 1.12 : 1.25;
    const hem = THREE.MathUtils.lerp(2.25, frontHem, front ** 1.7);
    const latitude = (1 - capUV.getY(i)) * hem;
    capPositions.setXYZ(i, 0.488 * Math.sin(angle) * Math.sin(latitude),
      0.034 + 0.488 * Math.cos(latitude), -0.018 + 0.439 * Math.cos(angle) * Math.sin(latitude));
  }
  cap.computeVertexNormals();
  placeMesh(headGroup, cap, hair, 0, 0, 0).castShadow = true;

  const part = type === 'sakura' ? -1 : 1;
  for (const [material, sections] of [
    [hair, [[0.135, 0.462, 0.16, 0.005], [0.04, 0.402, 0.305, 0.113], [-0.096, 0.292, 0.4, 0.126], [-0.26, 0.153, 0.35, 0.005]]],
    [hairGlint, [[0.146, 0.455, 0.187, 0.002], [0.046, 0.384, 0.345, 0.046], [-0.086, 0.283, 0.443, 0.039], [-0.23, 0.182, 0.389, 0.003]]],
    [hair, [[0.145, 0.452, 0.17, 0.007], [0.223, 0.351, 0.287, 0.071], [0.296, 0.234, 0.325, 0.075], [0.337, 0.108, 0.271, 0.003]]],
    [hairShadow, [[-0.062, 0.461, 0.13, 0.004], [-0.204, 0.352, 0.289, 0.064], [-0.318, 0.226, 0.303, 0.067], [-0.389, 0.102, 0.228, 0.004]]]
  ]) {
    dealerStrand(headGroup, material, sections.map(([x, y, z, width]) => [x * part, y, z, width]), 0.27);
  }

  const swayParts = [];
  for (const side of [-1, 1]) {
    dealerStrand(headGroup, hair, [
      [side * 0.266, 0.383, 0.17, 0.012], [side * 0.405, 0.213, 0.245, 0.107],
      [side * 0.441, -0.064, 0.21, 0.084], [side * 0.397, -0.33, 0.238, 0.052],
      [side * 0.342, type === 'miku' ? -0.43 : -0.56, 0.282, 0.003]
    ]);
    const glint = dealerStrand(headGroup, hairGlint, [
      [side * 0.301, 0.352, 0.205, 0.002], [side * 0.399, 0.215, 0.302, 0.024],
      [side * 0.427, -0.058, 0.259, 0.027], [side * 0.394, -0.296, 0.269, 0.017],
      [side * 0.36, -0.409, 0.293, 0.002]
    ], 0.48);
    glint.castShadow = false;
  }

  if (type === 'miku') {
    const ribbon = characterMat(0x21464d, 0.35, { sheen: 0.25, sheenColor: palette.highlight });
    for (const side of [-1, 1]) {
      const tail = new THREE.Group();
      tail.position.set(side * 0.405, 0.233, -0.16);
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
      for (const [offset, width, material] of [[0, 0.066, ribbon], [0.035, 0.01, gold]]) {
        const tie = placeMesh(tail, new THREE.CylinderGeometry(0.125, 0.125, width, 8),
          material, side * 0.046, -0.013 + offset, -0.005);
        tie.rotation.z = side * 1.03;
      }
      if (side > 0) {
        curveLine(headGroup, gold, [[0.452, 0.174, 0.286], [0.425, 0.205, 0.326], [0.394, 0.245, 0.337]], 0.009);
        oval(headGroup, pearl, 0.416, 0.217, 0.337, 0.017, 0.018, 0.016);
      }
    }
  } else {
    const locks = new THREE.Group();
    headGroup.add(locks);
    swayParts.push({ node: locks, side: 1 });
    for (let i = -3; i <= 3; i++) {
      const x = i * 0.122;
      dealerStrand(locks, i % 3 === 0 ? hairLight : i % 3 === 1 ? hairShadow : hair, [
        [x * 0.74, 0.288, -0.285, 0.035], [x, 0.055, -0.283, 0.168],
        [x * 1.36, -0.34, -0.253, 0.16], [x * 1.64 + 0.035, type === 'sakura' ? -0.58 : -0.73, -0.223, 0.109],
        [x * 1.68 - 0.10, (type === 'sakura' ? -0.77 : -1.08) + Math.abs(x) * 0.22, -0.173, 0.004]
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

      curveLine(headGroup, gold, [
        [0.28, 0.382, 0.291], [0.342, 0.337, 0.304], [0.393, 0.28, 0.277], [0.426, 0.209, 0.245]
      ], 0.01);
      for (let i = 0; i < 5; i++) {
        const size = 0.025 - i * 0.0024;
        oval(headGroup, pearl, 0.294 + i * 0.031, 0.379 - i * 0.036,
          0.311 - i * 0.012, size, size, size * 0.82);
      }
    }
  }

  return {
    root, shoe, bodyGroup, headGroup, leftArm, rightArm, swayParts, faceMaterial, faceTextures,
    rightWrist: rightArm.getObjectByName('wrist')
  };
}

function collectObjectResources(root, textures, resources) {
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
}

function disposeObjects(root, textures = false, resources = new Set(), shared) {
  collectObjectResources(root, textures, resources);
  for (const resource of resources) {
    if (!shared?.has(resource)) resource.dispose();
  }
}

function seatAngleToPos(angle) {
  return new THREE.Vector3(
    Math.cos(angle) * (TABLE_OUTER_RX + CHAIR_CLEARANCE),
    0,
    Math.sin(angle) * (TABLE_OUTER_RZ + CHAIR_CLEARANCE)
  );
}

// Keep the oval fixed and rotate the occupied slots, including the dealer.
// Both seated games use the same room bearing and keep logical seat IDs intact.
export function ovalSeatLayout(angles,viewerSeat){
  if(!Number.isInteger(viewerSeat)||viewerSeat<0||viewerSeat>=angles.length)
    return {seats:angles,dealer:DEALER_ANGLE,roomYaw:0};
  const order=angle=>(angle+1.5*Math.PI)%TAU;
  const slots=[...angles,DEALER_ANGLE].sort((a,b)=>order(a)-order(b));
  const first=slots.indexOf(angles[viewerSeat]);
  const destination=angle=>slots[(slots.indexOf(angle)+slots.length-first)%slots.length];
  const original=seatAngleToPos(angles[viewerSeat]);
  return {seats:angles.map(destination),dealer:destination(DEALER_ANGLE),roomYaw:-Math.atan2(original.x,original.z)};
}

function fitCamera(camera, aspect, classic = false) {
  // Use the extra width for the room instead of moving closer to the table.
  const wide = THREE.MathUtils.smoothstep(aspect, 1.5, 2.02);
  camera.fov = THREE.MathUtils.lerp(54, 48.5, wide);
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(37, 41, wide));
  const sin = Math.sin(pitch);
  const cos = Math.cos(pitch);
  const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const upperSlope = 0.84 * halfFov;
  const lowerSlope = 0.94 * halfFov;
  let distance = THREE.MathUtils.lerp(11.4, 13.5, wide);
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
          if (!classic && angle !== Math.PI / 2) include(edgeX, 3.65, edgeZ);
        }
      }
    }
  }
  const headY = 3.26;
  const headZ = DEALER_POS.z - 0.5;
  for (const side of [-1, 1]) {
    include(side * 1.25, headY, headZ);
    include(side * 1.25, 0, DEALER_POS.z + 0.7);
  }
  distance = Math.max(distance, (upperExtent - lowerExtent) / (upperSlope + lowerSlope));

  const up = cos * headY - sin * headZ;
  const depth = sin * headY + cos * headZ;
  const dealerFraming = THREE.MathUtils.lerp(0.52, 0.43, wide);
  const shift = THREE.MathUtils.clamp(up - dealerFraming * halfFov * (distance - depth),
    upperExtent - upperSlope * distance, lowerExtent + lowerSlope * distance);
  camera.aspect = aspect;
  const horizontal = cos * distance - sin * shift;
  camera.up.set(0, 1, 0);
  camera.position.set(0, sin * distance + cos * shift, horizontal);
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
  let keyLight = null;
  let drawingBufferLimit = 4096;
  let drawingBufferSize = null;
  let camera = null;
  let rafId = null;
  let resizeObserver = null;
  let onWindowResize = null;
  let rendererInfo = '';
  let clock = null;

  // Shared resources & caches
  let feltTex = null;
  let cardBackTex = null;
  let starTex = null;
  let dealerBtnTex = null;
  const cardFaceCache = new Map();
  let dealerFaceTextures = null;
  let characterAssets = null;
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
  let roomArt = null;
  let roomGroup = null;
  let clubTheme = null, clubLighting = null;
  let clubFloor=1, clubFloorNumber=1, clubGame=null, clubWalk=null, liftControls={}, clubTable=null, clubAnimals=null, pokerTable=null;
  const seatedClubUids = new Set();
  const mahjongCameraTarget=new THREE.PerspectiveCamera();
  const cameraFrom=new THREE.Vector3(), quaternionFrom=new THREE.Quaternion();
  let clubView=null, clubSeated=false, clubSelfSeat=-1, clubSelfUid=null, nearReturnSeat=null, renderedRevision=null;
  let fogActors=null,fogSelfSeat=-1,fogSeatPrompt=null,clearFogPointer=null;
  let poolAiming=false, cameraTransition=0, poolController=null, poolReturn=false, localNameLabel=null, ownNameRect=null, mahjongSeatPrompt=null;
  let remoteCue=null,remotePaths=null,poolOpponent=null;
  let railPreview=null, heldWhite=null, heldBy=null;
  let speakingUids=new Set();
  let tableRug = null;
  let classicRoom = null;
  let skylineGroup = null;
  let dealerFill = null;
  let deckGroup = null;
  let dealerAngle = DEALER_ANGLE;
  let classicView = false;
  const roomCamera = { position: new THREE.Vector3() };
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
  const seatChairs = new Map();
  const walkers = new Map();
  const seatHitEnds = new Map();
  let availableBats;
  let activeWalker = null;
  let followWalkCamera = false;
  let walkYaw = null;
  let walkingView = false;
  const windSide = new THREE.Vector3();
  const windEye = new THREE.Vector3();
  const dealerSpeech = new THREE.Vector3(0, 3.65, DEALER_POS.z);
  let nearbyChair = null;
  const vacancyLabels = new Map();
  const seatRecords = new Map();
  let potLabel = null;
  let peekCards = null;
  const seatAngles = new Map();
  const giftFlights = new Set();
  const giftReactions = new Map();
  const boardCardMeshes = [];
  function orientBoardCard(group) {
    group.rotation.set(BOARD_TILT_RAD, 0, 0, 'YXZ');
  }
  const flyingCards = [];
  const foldingCards = [];
  const flyingChips = [];
  const retiringBets = new Set();
  const showdownMarks = new Map();
  const unobstructedCardMaterials = new Map();
  let showdownFrameGeo = null;
  let showdownShadeGeo = null;
  let showdownFrameMat = null;
  let showdownShadeMat = null;
  let showdownHaloMat = null;
  const particles = []; // { sprite, vel, life, maxLife, baseScale }
  const actionRipples = [];

  // Previous state for diffing animations
  let prevSnapshot = null;

  // ---------------------------------------------------------------- helpers
  function getCardFaceMat(code) {
    if (!cardFaceCache.has(code)) {
      const map = createCardFaceTexture(code, renderer.capabilities.getMaxAnisotropy());
      cardFaceCache.set(code, unlit(0xffffff, { map, toneMapped: false }));
    }
    return cardFaceCache.get(code);
  }

  function createCardMesh(code, faceUp, geometry = cardGeo) {
    const faceMat = code ? getCardFaceMat(code) : cardBackMat;
    const mats = [cardBackMat, faceMat, cardEdgeMat];
    const mesh = new THREE.Mesh(geometry, mats);
    mesh.rotation.z = faceUp ? 0 : Math.PI;
    return mesh;
  }

  function setCardVisibilityLayer(mesh, alwaysVisible) {
    const base = mesh.userData.tableCardMaterials ??= mesh.material;
    mesh.material = alwaysVisible ? base.map(material => {
      if (!unobstructedCardMaterials.has(material)) {
        const visible = material.clone();
        // Draw the seated cards after the table's effects, at full texture color.
        visible.transparent = true;
        visible.blending = THREE.NoBlending;
        visible.depthTest = false;
        visible.depthWrite = false;
        unobstructedCardMaterials.set(material, visible);
      }
      return unobstructedCardMaterials.get(material);
    }) : base;
    mesh.renderOrder = alwaysVisible ? 4 : 0;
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
    if (action === 'check') window.HoldLabAudio?.playCheck?.();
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

  function removeFoldingCard(card) {
    fxGroup.remove(card.mesh);
    for (const material of card.mesh.material) material.dispose();
  }

  function clearFoldEffects() {
    foldingCards.forEach(removeFoldingCard);
    foldingCards.length = 0;
  }

  function dealerMuckPosition(slot, target) {
    // The discard pile is on the felt just in front of the dealer's card shoe.
    target.set(slot === 0 ? -0.19 : 0.19, 0.025, 0.48);
    return deckGroup.localToWorld(target);
  }

  function triggerFoldEffect(seatIndex) {
    if (!initialized) return;
    const rec = seatRecords.get(seatIndex);
    if (!rec || rec.latestSeat?.folded !== false) return;
    window.HoldLabAudio?.playFold?.();

    const sources = new Map(rec.holeCardsGroup.children.map((mesh, slot) => [slot, mesh]));
    for (let i = flyingCards.length - 1; i >= 0; i--) {
      const flight = flyingCards[i];
      if (flight.rec !== rec) continue;
      if (flight.mesh.visible) sources.set(flight.slot, flight.mesh);
      if (activeToss === flight.toss) activeToss = null;
      flyingCards.splice(i, 1);
      fxGroup.remove(flight.mesh);
    }
    const cardSlots = rec.latestSeat.hasCards ? [0, 1] : [...sources.keys()];
    for (const index of cardSlots) {
      const source = sources.get(index) ?? createCardMesh(null, true);
      const materials = source.material.map(material => {
        const copy = material.clone();
        copy.transparent = true;
        copy.blending = THREE.NormalBlending;
        copy.depthTest = walkingView;
        copy.depthWrite = false;
        return copy;
      });
      const mesh = new THREE.Mesh(source.geometry, materials);
      mesh.renderOrder = 5;
      if (sources.has(index)) {
        source.updateWorldMatrix(true, false);
        source.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
      } else {
        // A fast fold may reach the host before the second card's deal animation starts.
        rec.holeCardsGroup.localToWorld(cardSlot(index, mesh.position));
        mesh.rotation.y = rec.holeCardsGroup.rotation.y + (index === 0 ? 0.13 : -0.13);
        mesh.scale.setScalar(0.76);
      }
      fxGroup.add(mesh);
      foldingCards.push({
        mesh,
        origin: mesh.position.clone(),
        rotation: mesh.rotation.clone(),
        slot: index,
        target: dealerMuckPosition(index, new THREE.Vector3()),
        spin: index === 0 ? 1 : -1,
        startedAt: clock.elapsedTime
      });
    }
  }

  function animateFoldEffects(time) {
    for (let i = foldingCards.length - 1; i >= 0; i--) {
      const card = foldingCards[i];
      const progress = clamp01((time - card.startedAt) / FOLD_DURATION);
      if (progress >= 1) {
        removeFoldingCard(card);
        foldingCards.splice(i, 1);
        continue;
      }
      const travel = easeOutCubic(progress);
      dealerMuckPosition(card.slot, card.target);
      card.mesh.position.copy(card.origin).lerp(card.target, travel);
      const lift = Math.sin(Math.PI * progress);
      card.mesh.position.y += 0.32 * lift;
      card.mesh.rotation.set(
        card.rotation.x + 0.32 * lift,
        card.rotation.y + card.spin * 0.9 * travel,
        card.rotation.z + card.spin * 0.24 * travel
      );
      const opacity = 1 - clamp01((progress - 0.68) / 0.32);
      for (const material of card.mesh.material) {
        material.opacity = opacity;
        material.depthTest = walkingView;
      }
    }
  }

  function queueDeal(eligible) {
    const start = clock.elapsedTime + DEAL_WINDUP;
    for (let slot = 0; slot < 2; slot++) {
      eligible.forEach((seat, index) => {
        const rec = seatRecords.get(seat.seatIndex);
        const mesh = createCardMesh(null, true);
        mesh.visible = false;
        mesh.scale.setScalar(0.76);
        fxGroup.add(mesh);
        flyingCards.push({
          mesh, rec, seatIndex: seat.seatIndex, slot,
          playsSound: slot === 0 && index === 0,
          launchesAt: start + DEAL_STAGGER * (slot * eligible.length + index),
          end: new THREE.Vector3(), origin: new THREE.Vector3()
        });
      });
    }
  }

  function animateDeal(time) {
    let remaining = 0;
    for (const flight of flyingCards) {
      const { mesh, seatIndex, rec, slot, launchesAt, end, origin } = flight;
      if (seatRecords.get(seatIndex) !== rec) {
        fxGroup.remove(mesh);
        continue;
      }
      const elapsed = time - launchesAt;
      if (elapsed >= -DEAL_WINDUP && !flight.toss) {
        rec.holeCardsGroup.localToWorld(cardSlot(slot, end));
        const local = dealerObj.root.worldToLocal(end.clone());
        flight.toss = { time: launchesAt, yaw: Math.atan2(local.x, Math.max(0.55, local.z - 1.22)) };
        activeToss = flight.toss;
      }
      if (elapsed >= 0) {
        if (Boolean(mesh.renderOrder) !== !walkingView) setCardVisibilityLayer(mesh, !walkingView);
        if (!mesh.visible) {
          if (dealerObj.isGlb) origin.set(0.095, -0.164545, 0.018);
          else origin.set(0, 0.04, 0.207);
          dealerObj.rightWrist.localToWorld(origin);
          mesh.visible = true;
          if (flight.playsSound) window.HoldLabAudio?.playDeal?.();
        }
        rec.holeCardsGroup.localToWorld(cardSlot(slot, end));
        const u = clamp01(elapsed / DEAL_DURATION);
        const yaw = rec.holeCardsGroup.rotation.y + (slot === 0 ? 0.13 : -0.13);
        mesh.rotation.set(0.32 * Math.sin(u * Math.PI), yaw + 0.85 * (1 - u), 0);
        mesh.position.copy(origin).lerp(end, u);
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
    const seatPos = boardGroup.worldToLocal((kind === 'payout' ? endPos : startPos).clone());
    const boardHalfDepth = BOARD_CARD_DEPTH / 2;
    const tray = boardGroup.worldToLocal(potGroup.position.clone());
    const traySide = tray.z < BOARD_Z ? -1 : 1;
    const aroundBoard = sliding && (seatPos.z - BOARD_Z) * traySide < boardHalfDepth + 0.33;
    const duration = kind === 'payout' ? POT_PAYOUT_DURATION : (aroundBoard ? 0.82 : sliding ? 0.58 : 0.44);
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
      if (kind === 'payout') origin.y += i * 0.046 * scale;
      origin.y = Math.max(origin.y, TABLE_TOP_Y + 0.024 * scale);
      target.y = Math.max(target.y, TABLE_TOP_Y + 0.024 * scale);
      const mid = origin.clone().lerp(target, 0.5);
      mid.y += sliding ? 0.08 : 0.82;

      let path = null;
      if (aroundBoard) {
        // Keep sweeps and passing payouts clear of the community cards.
        const side = Math.sign(Math.abs(tray.x) > BOARD_HALF_WIDTH ? tray.x : seatPos.x) || 1;
        const outside = side * (BOARD_HALF_WIDTH + 0.48 + (i % 3) * 0.06);
        const near = BOARD_Z + traySide * (boardHalfDepth + 0.41);
        const far = BOARD_Z - traySide * (boardHalfDepth + 0.40);
        const waypoints = [new THREE.Vector3(outside, TABLE_TOP_Y + 0.08, near)];
        if ((far - seatPos.z) * traySide > -0.18) {
          waypoints.push(new THREE.Vector3(outside, TABLE_TOP_Y + 0.08, far));
        }
        for (const point of waypoints) boardGroup.localToWorld(point);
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
    const origin = rec.stackChipsGroup.getWorldPosition(new THREE.Vector3());
    const top = rec.stackChipsGroup.children.reduce((height, chip) => Math.max(height, chip.position.y), 0);
    origin.y += top;
    pile.incoming += amount;
    rec.leanTimer = 0.65;
    launchChipArc(origin, pile.betChipsGroup.position, movingDenominations(amount, 6), {
      tag: pile,
      onLaunch: () => window.HoldLabAudio?.playBet?.(),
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
      launchChipSweep(pile.betChipsGroup.position, potGroup.position, movingDenominations(pile.amount, 6), {
        delay: delay + index * 0.025,
        onLaunch: () => {
          if (index === 0) window.HoldLabAudio?.playChipCollect?.();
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

  function animatePotToWinners(winners, pot = potTarget) {
    const handId = prevSnapshot?.handId;
    const payouts = winners instanceof Map
      ? Array.from(winners, ([seatIndex, amount]) => ({ seatIndex, amount }))
      : (winners ?? []).map((winner, index, list) => typeof winner === 'object' && winner
        ? { ...winner, amount: winner.amount ?? winner.payout ?? splitPotShare(pot, list.length, index) }
        : { seatIndex: winner, amount: splitPotShare(pot, list.length, index) });
    const batches = new Map();
    for (const { seatIndex, amount, potType, potLabel } of payouts) {
      const rec = seatRecords.get(Number(seatIndex));
      const value = Math.floor(Number(amount));
      if (!rec || !Number.isFinite(value) || value <= 0) continue;
      const key = JSON.stringify([potType ?? 'main', potLabel ?? '']);
      if (!batches.has(key)) batches.set(key, { potType, recipients: [] });
      batches.get(key).recipients.push({ rec, amount: value });
    }
    if (!batches.size) {
      potTarget = 0;
      refreshPotChips();
      return;
    }
    dealerCheerTimer = DEALER_CHEER_DURATION;
    dealerWaveTimer = 0;
    let celebrated = false;
    const ordered = [...batches.values()].sort((a, b) =>
      Number(b.potType === 'main') - Number(a.potType === 'main'));
    ordered.forEach(({ recipients }, batchIndex) => {
      recipients.forEach(({ rec, amount }, index) => {
        const target = rec.stackChipsGroup.getWorldPosition(new THREE.Vector3());
        const origin = potGroup.position.clone();
        origin.x += (index - (recipients.length - 1) / 2) * 0.17;
        origin.y += 0.12;
        launchChipArc(origin, target, movingDenominations(amount, 6), {
          kind: 'payout',
          scale: STACK_CHIP_SCALE,
          delay: batchIndex * POT_PAYOUT_STAGGER,
          onLaunch: index === 0 ? () => {
            if (batchIndex === 0 && prevSnapshot?.handId === handId) {
              potTarget = 0;
              refreshPotChips();
            }
            window.HoldLabAudio?.playChipCollect?.();
          } : null,
          onLand: () => {
            if (prevSnapshot?.handId !== handId || seatRecords.get(rec.latestSeat.seatIndex) !== rec) return;
            rec.payoutPending = Math.max(0, rec.payoutPending - amount);
            rec.celebrateTimer = 3;
            refreshPersonalStack(rec);
            spawnSparkles(target.clone().add(new THREE.Vector3(0, 0.22, 0)), 18, 0xffdf78, 1.35);
            if (!celebrated) {
              celebrated = true;
              window.HoldLabAudio?.playWin?.();
            }
          }
        });
      });
    });
  }

  function resetChipAnimations(keepPayouts) {
    for (let i = flyingChips.length - 1; i >= 0; i--) {
      const chip = flyingChips[i];
      if (keepPayouts && chip.kind === 'payout') continue;
      fxGroup.remove(chip.mesh);
      flyingChips.splice(i, 1);
    }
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
    // Collected chips retain their size when the sweep lands, even beside the viewer.
    rebuildChipStacks(potGroup, potAmount, BET_CHIP_SCALE);
    potAmountShown = potAmount;
  }

  function seatAngleToCardPos(angle) {
    const pos = seatAngleToPos(angle);
    // Keep the card corners inside the felt even on the shorter axis of the oval.
    pos.multiplyScalar(0.71 / Math.hypot(pos.x / TABLE_RX, pos.z / TABLE_RZ));
    pos.y = TABLE_TOP_Y + 0.021;
    return pos;
  }

  function seatAngleToBetPos(angle) {
    const pos = seatAngleToCardPos(angle);
    pos.multiplyScalar(1 - 0.65 / Math.hypot(pos.x, pos.z));
    pos.y = TABLE_TOP_Y;
    return pos;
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
    // Leave space at both ends of the community row for the larger hole cards.
    boardGroup.worldToLocal(pos);
    if (Math.abs(pos.z - BOARD_Z) < BOARD_CARD_DEPTH && Math.abs(pos.x) > BOARD_SPACING * 2) {
      pos.x = Math.sign(pos.x) * Math.max(BOARD_HALF_WIDTH + 0.86, Math.abs(pos.x));
    }
    return boardGroup.localToWorld(pos);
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

  function splitPotShare(amount, count, index) {
    const chips = Math.max(0, Math.floor(Number(amount) || 0));
    return Math.floor(chips / count) + (index < chips % count ? 1 : 0);
  }

  function settlementPayouts(settlement, winnerSeatSet, pot) {
    const payouts = (settlement.pots ?? []).flatMap(({ amount, winners }, index) =>
      (winners ?? []).map((seatIndex, order) => ({
        seatIndex: Number(seatIndex),
        amount: splitPotShare(amount, winners.length, order),
        potType: index === 0 ? 'main' : 'side',
        potLabel: String(index)
      })).filter(payout => payout.amount > 0));
    if (payouts.length) return payouts;
    return [...winnerSeatSet].map((seatIndex, index) => ({
      seatIndex,
      amount: Number(settlement.payouts?.[seatIndex]) || splitPotShare(pot, winnerSeatSet.size, index)
    }));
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
    const bounds = mesh.geometry.boundingBox;
    const { x: width, z: depth } = bounds.getSize(new THREE.Vector3());
    const overlay = placeMesh(mesh, winner ? showdownFrameGeo : showdownShadeGeo,
      winner ? showdownFrameMat : showdownShadeMat, 0, bounds.max.y + 0.004, 0);
    overlay.rotation.x = -Math.PI / 2;
    overlay.renderOrder = 5;
    overlay.scale.set(width, depth, 1);
    if (winner && boardCard) {
      // The halo follows the tilted card but sits behind its face.
      const halo = placeMesh(overlay, showdownShadeGeo, showdownHaloMat, 0, 0, -0.009);
      halo.scale.set(1.22, 1.16, 1);
    }
    overlay.visible = false;
    showdownMarks.set(mesh, { overlay, anchor, baseY: anchor.position.y, winner, boardCard });
  }

  function animateShowdownMarks(time) {
    const pulse = Math.sin(time * 3.4);
    showdownFrameMat.opacity = 0.91 + 0.09 * pulse;
    showdownHaloMat.opacity = 0.68 + 0.18 * pulse;
    for (const [mesh, mark] of showdownMarks) {
      if (mark.boardCard && mark.boardCard.flipProgress < 1) continue;
      if (mark.winner) {
        mark.anchor.position.y = mark.baseY + 0.13 + 0.023 * Math.sin(time * 3.4 + mark.anchor.position.x);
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
    const count = rec.revealedCards?.length || (!seat.folded && seat.hasCards ? rec.landedCards : 0);
    const cards = Array.from({ length: count }, (_, slot) => rec.revealedCards?.[slot] ?? null);
    const key = cards.join('|') + ':' + count + ':' + (rec.revealedCards ? rec.angle : 'normal') + ':' + walkingView;
    if (key === rec.cardKey) return;
    rec.cardKey = key;
    clearSeatHoleCards(rec);
    cards.forEach((code, slot) => {
      const mesh = createCardMesh(code, true);
      setCardVisibilityLayer(mesh, !walkingView);
      mesh.userData.cardCode = code;
      if (rec.revealedCards) {
        const yaw = rec.holeCardsGroup.rotation.y;
        const offset = slot === 0 ? -0.40 : 0.40;
        const tiltClearance = Math.sin(BOARD_TILT_RAD) * 0.48 * 1.06;
        mesh.position.set(offset * Math.cos(yaw), tiltClearance + 0.012, offset * Math.sin(yaw));
        mesh.rotation.set(BOARD_TILT_RAD, -yaw, 0, 'YXZ');
        mesh.scale.setScalar(1.06);
      } else {
        mesh.scale.setScalar(0.76);
        cardSlot(slot, mesh.position);
        mesh.rotation.y = slot === 0 ? 0.13 : -0.13;
      }
      rec.holeCardsGroup.add(mesh);
    });
  }

  function positionSeatHoleCards(rec, revealed) {
    rec.revealedCards = revealed?.length ? revealed : null;
    if (rec.revealedCards) rec.landedCards = 2;
    const pos = seatAngleToPos(rec.angle);
    rec.holeCardsGroup.position.copy(rec.revealedCards
      ? seatAngleToShowdownPos(rec.angle) : seatAngleToCardPos(rec.angle));
    rec.holeCardsGroup.rotation.y = Math.atan2(pos.x, pos.z);
    updateSeatHoleCards(rec);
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
      const bestFive = winnerSeatSet.has(seatIndex) ? showdownBySeat.get(seatIndex)?.bestFive : null;
      for (const mesh of rec.holeCardsGroup.children) {
        markShowdownCard(mesh, bestFive?.includes(mesh.userData.cardCode) ?? false);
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
      if (boardCardMeshes[i]?.code === code) {
        const mesh = boardCardMeshes[i].mesh;
        if (Boolean(mesh.renderOrder) !== !walkingView) setCardVisibilityLayer(mesh, !walkingView);
        continue;
      }
      if (boardCardMeshes[i]) removeBoardCard(boardCardMeshes[i]);

      const group = new THREE.Group();
      const x = (i - 2) * BOARD_SPACING;
      group.position.set(x, BOARD_Y, BOARD_Z);
      orientBoardCard(group);
      const mesh = createCardMesh(code, false, boardCardGeo);
      setCardVisibilityLayer(mesh, !walkingView);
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
        group, mesh, shadowPlane, ring, ringMat, code, flipProgress: 0,
        playsSound: newCards === 0, flipDelay: newCards++ * 0.19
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

  function removeGiftMesh(mesh) {
    if (!mesh) return;
    mesh.removeFromParent();
    disposeObjects(mesh, true);
  }

  function giftTarget(avatar, tomato) {
    const surface = tomato ? avatar.headGroup : avatar.chest;
    const offset = tomato
      ? new THREE.Vector3(0, -0.165, avatar.type === 'shark' ? 0.495 : 0.535)
      : new THREE.Vector3(0, 0.73, 0.65);
    return { surface, offset };
  }

  function playGiftAnimation(fromSeat, toSeat, giftType) {
    const from = seatRecords.get(fromSeat)?.avatarObj;
    const to = seatRecords.get(toSeat)?.avatarObj;
    if (!initialized || !from || !to || from === to || (giftType !== 'tomato' && giftType !== 'rose')) return false;

    const tomato = giftType === 'tomato';
    const start = from.headGroup.getWorldPosition(new THREE.Vector3());
    const { surface, offset } = giftTarget(to, tomato);
    const end = surface.localToWorld(offset.clone());
    const arc = THREE.MathUtils.clamp(start.distanceTo(end) * 0.22, 0.65, 2.05);
    const mesh = createGiftProjectile(tomato);
    mesh.position.copy(start);
    fxGroup.add(mesh);
    giftFlights.add({
      fromSeat, toSeat, from, to, start, surface, offset, end, arc, mesh, tomato,
      startedAt: clock.elapsedTime, duration: tomato ? 0.62 : 0.70
    });
    return true;
  }

  function clearGiftReaction(avatar) {
    const reaction = giftReactions.get(avatar);
    if (!reaction) return;
    removeGiftMesh(reaction.squash);
    removeGiftMesh(reaction.decal);
    removeGiftMesh(reaction.group);
    avatar.reactionPivot.position.set(0, 0, 0);
    avatar.reactionPivot.rotation.set(0, 0, 0);
    giftReactions.delete(avatar);
  }

  function startGiftReaction(flight, t) {
    const { to: avatar, tomato, mesh, surface, offset, end } = flight;
    const previousPosition = avatar.reactionPivot.position.clone();
    const previousRotation = avatar.reactionPivot.rotation.clone();
    clearGiftReaction(avatar);

    let squash = null;
    let decal;
    let decalMaterial;
    if (tomato) {
      squash = mesh;
      surface.add(squash);
      squash.position.copy(offset);
      squash.position.z += 0.09;
      squash.rotation.set(0, 0, -0.36);
      decal = createTomatoStain();
      decal.position.copy(offset);
      decal.rotation.z = -0.27;
      decalMaterial = decal.material;
      surface.add(decal);
    } else {
      removeGiftMesh(mesh);
      ({ group: decal, material: decalMaterial } = createRoseCheeks(avatar.headGroup));
    }

    const group = new THREE.Group();
    group.position.copy(end);
    fxGroup.add(group);
    const orb = new THREE.SphereGeometry(1, 12, 8);
    const material = new THREE.MeshStandardMaterial({
      color: tomato ? 0xff271f : 0xff6f9d, emissive: tomato ? 0x9e1009 : 0xdc3d77,
      emissiveIntensity: 0.52, roughness: 0.4, transparent: true, depthWrite: false
    });
    const count = tomato ? 15 : 10;
    const particles = [];
    const phase = Math.random() * TAU;
    for (let i = 0; i < count; i++) {
      const angle = phase + (i + Math.random() * 0.65) * TAU / count;
      if (tomato) {
        const size = 0.032 + Math.random() * 0.047;
        const speed = 0.65 + Math.random() * 1.3;
        const velocity = new THREE.Vector3(Math.cos(angle) * speed, 0.9 + Math.random() * 1.3, Math.sin(angle) * speed);
        const drop = sculptOval(group, orb, material, 0, 0, 0, size, size * 1.38, size);
        drop.quaternion.setFromUnitVectors(drop.up, velocity.clone().normalize());
        particles.push({ mesh: drop, velocity, size });
      } else {
        const radius = 0.27 + Math.random() * 0.53;
        const size = 0.044 + Math.random() * 0.050;
        const petal = sculptOval(group, orb, material, 0, 0, 0, size * 0.75, size * 1.32, size * 0.32);
        particles.push({ mesh: petal, angle, radius, size, rise: 0.69 + Math.random() * 0.59 });
      }
    }
    let glowMaterial = null;
    if (!tomato) {
      glowMaterial = unlit(0xffc6de, {
        map: createGiftGlowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
      });
      const glowPlane = new THREE.PlaneGeometry(1, 1);
      for (let i = 0; i < 4; i++) {
        const glow = placeMesh(group, glowPlane, glowMaterial, 0, 0, 0);
        particles.push({ mesh: glow, angle: phase + i * TAU / 4, radius: 0.46, size: 0.22, rise: 0.92, glow: true });
      }
    }
    giftReactions.set(avatar, {
      tomato, startedAt: t, previousPosition, previousRotation,
      squash, decal, decalMaterial, group, material, glowMaterial, particles
    });
  }

  function animateGifts(t) {
    for (const flight of giftFlights) {
      const { fromSeat, toSeat, from, to, start, surface, offset, end, arc, mesh, tomato } = flight;
      if (seatRecords.get(fromSeat)?.avatarObj !== from || seatRecords.get(toSeat)?.avatarObj !== to) {
        removeGiftMesh(mesh);
        giftFlights.delete(flight);
        continue;
      }
      const progress = clamp01((t - flight.startedAt) / flight.duration);
      surface.localToWorld(end.copy(offset));
      mesh.position.copy(start).lerp(end, progress);
      mesh.position.y += 4 * arc * progress * (1 - progress);
      if (progress < 1) {
        if (tomato) mesh.rotation.set(-TAU * 1.65 * progress, TAU * progress, 0.42);
        else mesh.rotation.set(0.18 * Math.sin(TAU * progress), 0.8 * progress, -0.42 + progress * 0.68);
        continue;
      }
      giftFlights.delete(flight);
      startGiftReaction(flight, t);
    }

    for (const [avatar, reaction] of giftReactions) {
      const { tomato, group, particles, material, glowMaterial, decalMaterial, previousPosition, previousRotation } = reaction;
      const age = t - reaction.startedAt;
      if (age >= (tomato ? 0.90 : 1.50)) {
        clearGiftReaction(avatar);
        continue;
      }

      const pivot = avatar.reactionPivot;
      const poseEnd = tomato ? 0.90 : 1.40;
      const blend = THREE.MathUtils.smoothstep(age, 0, tomato ? 0.045 : 0.16);
      const remaining = 1 - THREE.MathUtils.smoothstep(age, tomato ? 0.06 : 0.24, poseEnd);
      const mix = (previous, next) => THREE.MathUtils.lerp(previous, next * remaining, blend);
      if (tomato) {
        const shake = Math.sin(TAU * 9.5 * age);
        const recoil = Math.exp(-age * 5);
        pivot.position.set(mix(previousPosition.x, shake * 0.073), mix(previousPosition.y, 0),
          mix(previousPosition.z, -0.13 * recoil));
        pivot.rotation.set(mix(previousRotation.x, -0.27 * recoil), mix(previousRotation.y, shake * 0.09),
          mix(previousRotation.z, -shake * 0.09));
      } else {
        const sway = Math.sin(TAU * 1.65 * age);
        const hop = Math.sin(TAU * 1.45 * age) ** 2;
        pivot.position.set(mix(previousPosition.x, 0.042 * sway), mix(previousPosition.y, 0.105 * hop),
          mix(previousPosition.z, 0));
        pivot.rotation.set(mix(previousRotation.x, 0.15 * hop), mix(previousRotation.y, 0.21 * sway),
          mix(previousRotation.z, -0.12 * sway));
      }

      if (reaction.squash) {
        if (age < 0.095) {
          const crush = age / 0.095;
          reaction.squash.scale.set(1 + 0.35 * crush, 1 + 0.17 * crush, 0.76 - 0.69 * crush);
        } else {
          removeGiftMesh(reaction.squash);
          reaction.squash = null;
        }
      }

      const decalFade = 1 - THREE.MathUtils.smoothstep(age, tomato ? 0.26 : 0.56, poseEnd);
      if (tomato) decalMaterial.opacity = 0.82 * decalFade;
      else decalMaterial.opacity = 0.94 * blend * decalFade;
      const particleLife = tomato ? 0.75 : 1.50;
      if (!group) continue;
      if (age >= particleLife) {
        removeGiftMesh(group);
        reaction.group = null;
        continue;
      }
      const progress = age / particleLife;
      const fade = 1 - THREE.MathUtils.smoothstep(progress, 0.27, 1);
      material.opacity = fade;
      if (glowMaterial) glowMaterial.opacity = 0.85 * fade;
      for (const particle of particles) {
        const { mesh: fleck, size, velocity, angle, radius, rise, glow } = particle;
        if (tomato) {
          fleck.position.copy(velocity).multiplyScalar(age);
          fleck.position.y -= 2.8 * age * age;
          const shrinking = size * (1 - 0.89 * progress);
          fleck.scale.set(shrinking, shrinking * 1.38, shrinking);
        } else {
          const spin = angle + age * 2.7;
          const orbit = radius * (0.52 + 0.70 * progress);
          fleck.position.set(Math.cos(spin) * orbit, rise * age, Math.sin(spin) * orbit);
          if (glow) {
            fleck.quaternion.copy(camera.quaternion);
            fleck.scale.setScalar(size * (0.8 + 0.20 * Math.sin(spin * 2)));
          } else {
            fleck.rotation.set(spin * 1.4, spin * 0.55, spin);
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- animation loop
  function disposeWalkLabel({ material }) {
    material.map.dispose();
    material.dispose();
  }

  function updateFloatingLabel(label, text, accent) {
    setWalkLabel(label, text, accent);
  }

  function createAmountLabel(isPot = false) {
    const label = createWalkLabel(scene, 0);
    const height = isPot ? 0.40 : 0.36;
    label.sprite.scale.set(height * label.ctx.canvas.width / label.ctx.canvas.height, height, 1);
    label.sprite.center.y = 0;
    label.sprite.visible = false;
    // Use the seated HUD palette for the same amounts in world space.
    const pot = document.getElementById('pot-display');
    const style = pot && getComputedStyle(pot);
    return {
      ...label,
      fill: style?.backgroundColor || 'rgba(14, 18, 28, 0.72)',
      stroke: style?.borderTopColor || 'rgba(244, 211, 128, 0.58)',
      ink: style?.color || '#fff6dc'
    };
  }

  function updateAmountLabel(label, amount, chips) {
    const { sprite, ctx, material } = label;
    if (label.amount !== amount) {
      const { width, height } = ctx.canvas;
      const text = String(amount);
      const fontSize = 54;
      const fontFamily = '"Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.font = `700 ${fontSize}px ${fontFamily}`;
      const measured = ctx.measureText(text).width;
      const maxTextWidth = width - 56;
      if (measured > maxTextWidth) {
        ctx.font = `700 ${Math.floor(fontSize * maxTextWidth / measured)}px ${fontFamily}`;
      }
      const pillWidth = Math.max(96, Math.min(width - 12, ctx.measureText(text).width + 44));
      const pillHeight = height - 14;
      label.widthRatio = pillWidth / width;
      ctx.clearRect(0, 0, width, height);
      ctx.beginPath();
      ctx.roundRect((width - pillWidth) / 2, 7, pillWidth, pillHeight, pillHeight / 2);
      ctx.fillStyle = label.fill;
      ctx.strokeStyle = label.stroke;
      ctx.lineWidth = 2.5;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = label.ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, width / 2, height / 2);
      material.map.needsUpdate = true;
      label.amount = amount;
    }
    const top = chips.children.reduce((max, chip) => Math.max(max, chip.position.y), 0);
    sprite.position.copy(chips.position);
    sprite.position.y += top + 0.10;
  }

  function createPeekTexture(card) {
    const face = getCardFaceMat(card).map.image;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 352;
    const ctx = canvas.getContext('2d');
    // Feather the card silhouette while keeping all rank and suit marks sharp.
    ctx.filter = 'blur(7px)';
    ctx.beginPath();
    ctx.roundRect(26, 29, 204, 294, 28);
    ctx.fill();
    ctx.filter = 'none';
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(face, 14, 17, 228, 318);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.save();
    ctx.translate(128, 176);
    ctx.scale(1, 1.35);
    const fog = ctx.createRadialGradient(0, 0, 36, 0, 0, 126);
    fog.addColorStop(0, 'rgba(219, 236, 254, 0.45)');
    fog.addColorStop(0.78, 'rgba(190, 220, 251, 0.24)');
    fog.addColorStop(1, 'rgba(190, 220, 251, 0)');
    ctx.fillStyle = fog;
    ctx.fillRect(-128, -132, 256, 264);
    ctx.restore();
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  }

  function setPeekCards(seatIndex, cards) {
    if (peekCards) {
      scene.remove(peekCards.group);
      for (const child of peekCards.group.children) {
        child.material.map.dispose();
        child.material.dispose();
      }
      peekCards = null;
    }
    if (!walkingView || !seatRecords.has(seatIndex) || cards?.length !== 2) return;
    const group = new THREE.Group();
    cards.forEach(card => {
      const map = createPeekTexture(card);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map, depthWrite: false, toneMapped: false, transparent: true, opacity: 0
      }));
      sprite.scale.set(0.82, 1.13, 1);
      group.add(sprite);
    });
    scene.add(group);
    peekCards = { group, seatIndex, right: new THREE.Vector3(), startedAt: clock.elapsedTime };
  }

  function updateTableLabels(time) {
    const walkPoker = walkingView && clubGame === 'poker';
    const showNames = walkPoker && !container?.closest('.show-walk-seats');
    for (const rec of seatRecords.values()) {
      const occupied = !rec.latestSeat.leftTable;
      rec.nameLabel.sprite.visible = showNames && occupied && rec.chair.visible && Boolean(rec.nameLabel.text);
      rec.betLabel.sprite.visible = walkPoker && occupied && rec.betPile.shown > 0;
      if (rec.betLabel.sprite.visible) {
        updateAmountLabel(rec.betLabel, rec.betPile.shown, rec.betPile.betChipsGroup);
      }
    }
    potLabel.sprite.visible = walkPoker && potAmountShown > 0;
    if (potLabel.sprite.visible) {
      updateAmountLabel(potLabel, potAmountShown, potGroup);
    }
    if (walkPoker) separateWalkingAmounts();
    if (peekCards) {
      const rec = seatRecords.get(peekCards.seatIndex);
      if (!walkPoker || !rec || rec.latestSeat.leftTable) {
        setPeekCards(null, null);
      } else {
        peekCards.group.position.copy(rec.chair.position);
        const appear = easeOutCubic(clamp01((time - peekCards.startedAt) / 0.45));
        peekCards.group.position.y += 3.44 + 0.36 * appear + 0.08 * Math.sin(time * 3);
        // Put each card in camera space so both faces remain readable as the viewer turns.
        const right = peekCards.right.setFromMatrixColumn(camera.matrixWorld, 0);
        peekCards.group.children.forEach((card, index) => {
          card.position.copy(right).multiplyScalar((index === 0 ? -0.40 : 0.40) * appear);
          card.material.opacity = appear * 0.94;
        });
      }
    }
  }

  function removeWalker(uid, rec) {
    rec.poolSight?.close();
    scene.remove(rec.root);
    if (rec.wind) {
      scene.remove(rec.wind.mesh);
      disposeObjects(rec.wind.mesh);
    }
    if (rec.batMesh) disposeObjects(rec.batMesh, true, new Set(), characterAssets.resources);
    rec.cueRig?.close();
    disposeWalkLabel(rec.label);
    rec.haloMat.dispose();
    walkers.delete(uid);
  }

  function removePoolOpponent(){
    if(!poolOpponent)return;
    const rec=poolOpponent;
    poolOpponent=null;
    rec.cueRig.close();
    rec.root.removeFromParent();
    disposeWalkLabel(rec.label);
    rec.haloMat.dispose();
  }

  function syncPoolOpponent(view){
    const seat=poolAISeat(view);
    if(!seat){removePoolOpponent();return;}
    const type=AVATAR_TYPES.includes(seat.avatar)?seat.avatar:'bear';
    if(!poolOpponent||poolOpponent.uid!==seat.uid||poolOpponent.type!==type){
      removePoolOpponent();
      const rec=createWalkAvatar(type,characterAssets,false);
      rec.uid=seat.uid;
      rec.stand=idlePoolAI(activeWalker?.root.position);
      rec.root.position.set(rec.stand.x,0,rec.stand.z);
      rec.root.rotation.y=rec.stand.yaw;
      rec.bodyPivot.position.y=.51;
      rec.arms.forEach((arm,i)=>{arm.rotation.z=i?.25:-.25;});
      scene.add(rec.root);
      rec.cueRig=createCueRig(rec,scene);
      poolOpponent=rec;
    }
    setWalkLabel(poolOpponent.label,seat.name??'AI','#e6c88e');
  }

  function animatePoolOpponent(dt,time,now,obscuresSelf,ownPose){
    const rec=poolOpponent;
    if(!rec)return;
    const pose=remoteCue.poseAI(now);
    if(pose){
      rec.stand=pose.stand;
      rec.root.position.set(pose.stand.x,0,pose.stand.z);
      rec.root.rotation.y=pose.stand.yaw;
    }
    rec.bodyPivot.position.y=.51+Math.sin(time*2.1)*.009;
    updateAvatarBlink(rec,time);
    const ownRig=ownPose?.rig;
    const position=rec.root.position;
    let blocksShot=false;
    if(ownRig){
      const dx=ownRig.x-camera.position.x,dz=ownRig.z-camera.position.z;
      const x=position.x-camera.position.x,z=position.z-camera.position.z;
      const length=dx*dx+dz*dz;
      const t=length>.01?(dx*x+dz*z)/length:0;
      blocksShot=t>0&&t<1.05&&position.y+2.6>THREE.MathUtils.lerp(camera.position.y,ownRig.centerY,t)&&Math.hypot(x-dx*t,z-dz*t)<1.05;
    }
    rec.root.visible=!classicView&&!blocksShot&&!obscuresSelf(position,1.05,2.6);
    rec.label.sprite.visible=rec.root.visible&&Boolean(rec.label.text)&&!pose;
    rec.cueRig.frame(pose,dt,now);
    rec.shooting=!!pose?.stroke;
  }

  function updateWalk(frame, selfUid) {
    if (!initialized) return;
    const now = performance.now();
    if (frame?.floor != null && frame.floor !== clubFloor) return;
    if (!frame&&clubWalk?.insideLift) return;
    if (selfUid) clubSelfUid = selfUid;
    availableBats = frame?.bats ?? availableBats;
    clubWalk = frame;
    poolReturn = frame?.nearPoolReturn === true;
    seatHitEnds.clear();
    for (const { seatIndex, hit } of frame?.seatHits ?? []) {
      if (Number.isInteger(seatIndex) && hit > 0) seatHitEnds.set(seatIndex, now + hit);
    }
    activeWalker = null;
    nearbyChair = Number.isInteger(frame?.nearSeat) ? frame.nearSeat : null;
    const seen = new Set();
    for (const state of frame?.players ?? []) {
      const { clientUid, x, z, yaw } = state;
      if (!clientUid || ![x, z, yaw].every(Number.isFinite)) continue;
      seen.add(clientUid);
      const type = AVATAR_TYPES.includes(state.avatar) ? state.avatar : 'bear';
      const isSelf = clientUid === selfUid;
      let rec = walkers.get(clientUid);
      if (rec && (rec.type !== type || rec.isSelf !== isSelf)) {
        removeWalker(clientUid, rec);
        rec = null;
      }
      if (!rec) {
        rec = createWalkAvatar(type, characterAssets, isSelf);
        rec.root.position.set(x, Number.isFinite(state.y) ? state.y : 0, z);
        rec.root.rotation.y = yaw;
        scene.add(rec.root);
        walkers.set(clientUid, rec);
      }
      const name = state.nickname ?? '';
      rec.speaking=speakingUids.has(clientUid);
      setWalkLabel(rec.label, rec.speaking ? '◖ ' + name : name, rec.speaking ? '#a6ffca' : isSelf ? '#82e8eb' : '#e6c88e');
      if (state.bat && !rec.batMesh) {
        rec.batMesh = createBaseballBat();
        rec.batMesh.position.set(0, -0.34, 0.18);
      }
      if (rec.batMesh) {
        rec.batMesh.visible = Boolean(state.bat && !state.poolCue);
        const arm = rec.arms[0];
        if (rec.batMesh.parent !== arm) arm.add(rec.batMesh);
      }
      if (state.poolCue) rec.cueRig??=createCueRig(rec,scene);
      else if(rec.cueRig){rec.cueRig.close();rec.cueRig=null;}
      rec.attackEnd = now + (state.punch ?? 0);
      const hitEnd = now + (state.hit ?? 0);
      // The same hit can appear in several snapshots. A fresh hit restarts its reaction.
      rec.hitEnd = Number.isInteger(state.hitId) && state.hitId === rec.walkPose?.hitId
        ? Math.min(hitEnd, rec.hitEnd)
        : hitEnd;
      rec.walkPose = state;
      if (isSelf) activeWalker = rec;
    }
    for (const [uid, rec] of walkers) {
      if (seen.has(uid)) continue;
      if(rec.isSelf&&frame?.insideLift&&!activeWalker){activeWalker=rec;continue;}
      removeWalker(uid, rec);
    }
  }

  function updateRunWind(rec, dx, dz, spacing, dt, running) {
    const moving = running === true && spacing > 0.008;
    if (!rec.wind && !moving) return;
    if (!rec.wind) {
      rec.wind = createRunWind();
      scene.add(rec.wind.mesh);
    }
    const wind = rec.wind;
    wind.strength = THREE.MathUtils.lerp(wind.strength, Number(moving), 1 - Math.exp(-dt * 18));
    if (moving) wind.direction.set(dx / spacing, 0, dz / spacing);
    wind.mesh.visible = wind.strength > 0.02 && rec.root.visible;
    if (!wind.mesh.visible) return;

    wind.mesh.position.copy(rec.root.position);
    windEye.subVectors(camera.position, wind.mesh.position);
    windSide.crossVectors(wind.direction, windEye).normalize();
    wind.phase = (wind.phase + dt * 2.6) % 1;
    wind.mesh.material.uniforms.strength.value = wind.strength;
    const corners = wind.mesh.geometry.attributes.position;
    const { x, z } = wind.direction;
    for (let i = 0; i < RUN_WIND_STREAKS; i++) {
      const age = (wind.phase + i / RUN_WIND_STREAKS) % 1;
      const lateral = (i % 2 ? 1 : -1) * (0.45 + 0.095 * (i % 3) + 0.36 * age);
      const height = 0.35 + i % 4 * 0.30 - age * 0.19;
      const distance = 0.32 + age * 1.8;
      const length = 0.86 - age * 0.43;
      const nearX = z * lateral - x * distance;
      const nearZ = -x * lateral - z * distance;
      for (let corner = 0; corner < 4; corner++) {
        const tail = corner >= 2 ? length : 0;
        const ribbonEdge = (corner % 2 ? 1 : -1) * (tail ? 0.009 : 0.048);
        corners.setXYZ(i * 4 + corner, nearX - x * tail + windSide.x * ribbonEdge,
          height + windSide.y * ribbonEdge, nearZ - z * tail + windSide.z * ribbonEdge);
      }
    }
    corners.needsUpdate = true;
  }

  function updateHeldWhite() {
    if (!heldWhite) return;
    const free = clubView?.ballInHand;
    const seat = free?.holding && clubView.seats[free.seat];
    const uid = seat && (seat.uid || (clubView.localDuel && clubView.seats.find(s=>s.uid)?.uid));
    const holder = seat?.isAI ? poolOpponent : walkers.get(uid);
    heldBy = holder ? uid : null;
    heldWhite.visible = !!holder?.root.visible;
    if (!heldWhite.visible) return;
    // The other paw holds the cue. Attach the ball to this paw's current walk pose.
    const arm = holder.arms[1];
    arm.rotation.x = -1.16;
    arm.rotation.z = .66;
    arm.localToWorld(heldWhite.position.set(0,-.46,.14));
  }

  function animateWalk(dt, time, now) {
    for (const rec of walkers.values()) {
      rec.root.visible = !classicView && (walkingView || !rec.isSelf);
      const { x, y, z, yaw, stun, hand, bat: baseball, airborne, running, poolCue } = rec.walkPose;
      const bat=baseball||poolCue;
      const position = rec.root.position;
      const roomYaw = roomGroup.rotation.y;
      const cos = Math.cos(roomYaw);
      const sin = Math.sin(roomYaw);
      const ellipseBlend = 1 - THREE.MathUtils.smoothstep(Math.hypot(x / TABLE_OUTER_RX, z / TABLE_OUTER_RZ), 1.25, 1.85);
      const xStretch = THREE.MathUtils.lerp(1, TABLE_OUTER_RX / TABLE_OUTER_RZ, ellipseBlend);
      const zStretch = THREE.MathUtils.lerp(1, TABLE_OUTER_RZ / TABLE_OUTER_RX, ellipseBlend);
      let targetX = x * cos + z * sin * xStretch;
      let targetZ = z * cos - x * sin * zStretch;
      // The seated projection can squeeze floor-level positions through the rail.
      if (roomYaw !== 0 && (y ?? 0) < 1.05) {
        const distance = Math.hypot(targetX / (TABLE_OUTER_RX + 0.45), targetZ / (TABLE_OUTER_RZ + 0.45));
        if (distance > 0 && distance < 1) {
          targetX /= distance;
          targetZ /= distance;
        }
      }
      const dx = targetX - position.x;
      const dz = targetZ - position.z;
      const spacing = Math.hypot(dx, dz);
      const response = spacing > 3.5 ? 1 : 1 - Math.exp(-dt * 16);
      position.x += dx * response;
      position.z += dz * response;
      position.y = THREE.MathUtils.lerp(position.y, Number.isFinite(y) ? y : 0, 1 - Math.exp(-dt * 26));
      if (rec.isSelf && walkYaw !== null) {
        rec.root.rotation.y = walkYaw;
      } else {
        const vx = Math.sin(yaw);
        const vz = Math.cos(yaw);
        const angleOffset = Math.atan2(vx * cos + vz * sin * xStretch, vz * cos - vx * sin * zStretch) - rec.root.rotation.y;
        rec.root.rotation.y += Math.atan2(Math.sin(angleOffset), Math.cos(angleOffset)) * response;
      }
      rec.pace = THREE.MathUtils.lerp(rec.pace, Math.min(1, spacing * 6), response);
      rec.stride += dt * 12 * rec.pace;
      rec.airborneBlend = THREE.MathUtils.lerp(rec.airborneBlend, Number(!!airborne), 1 - Math.exp(-dt * 19));
      const swing = Math.sin(rec.stride) * rec.pace * (1 - rec.airborneBlend);
      const hit = Math.max(0, rec.hitEnd - now);
      const recoil = clamp01(hit / (rec.walkPose.hitDuration || 220));
      const dazed = stun > 0;
      const flying = airborne && hit > 0 ? recoil : 0;
      const hitYaw = rec.walkPose.hitYaw;
      let hitSide = 0;
      let hitForward = -1;
      if (hit > 0 && Number.isFinite(hitYaw)) {
        const hitX = Math.sin(hitYaw);
        const hitZ = Math.cos(hitYaw);
        const worldX = hitX * cos + hitZ * sin * xStretch;
        const worldZ = hitZ * cos - hitX * sin * zStretch;
        const localHitYaw = Math.atan2(worldX, worldZ) - rec.root.rotation.y;
        hitSide = Math.sin(localHitYaw);
        hitForward = Math.cos(localHitYaw);
      }
      const lean = recoil * 0.40 + flying * 0.76;
      const attackProgress = 1 - clamp01((rec.attackEnd - now) / (bat ? 440 : 200));
      const windup = Math.max(0, 1 - Math.abs(attackProgress - (bat ? 0.22 : 0.14)) / (bat ? 0.22 : 0.14));
      const strike = Math.max(0, 1 - Math.abs(attackProgress - (bat ? 0.55 : 0.36)) / (bat ? 0.45 : 0.34));
      if(rec.cueRig)rec.cueMotion={attackProgress,windup,strike,swing:rec.attackEnd>now,gait:swing,airborne:Boolean(airborne)};
      // Models face +Z. Their own left shoulder is on +X.
      const side = !bat && hand === 'left' ? 1 : -1;
      rec.bodyPivot.position.y = 0.51 + Math.abs(swing) * 0.044 + Math.sin(time * 2.1) * 0.012;
      rec.bodyPivot.rotation.x = hitForward * lean + (rec.pace * 0.10 - strike * 0.24) * (1 - recoil);
      rec.bodyPivot.rotation.y = side * (windup * (bat ? 1.10 : 0.42) - strike * (bat ? 1.25 : 0.80)) * (1 - recoil);
      rec.bodyPivot.rotation.z = -hitSide * lean + (dazed ? Math.sin(time * 8) * 0.16 : swing * 0.05);
      rec.headGroup.rotation.y = dazed ? Math.sin(time * 13) * 0.18 : -swing * 0.083 - hitSide * recoil * 0.18;
      updateAvatarBlink(rec, time, dazed || hit > 0);
      rec.legs.forEach((leg, index) => {
        const legSide = index * 2 - 1;
        leg.rotation.x = -legSide * swing * 0.50 - rec.airborneBlend * 0.24 + hitForward * flying * 0.42;
        leg.rotation.z = -hitSide * flying * 0.38;
      });
      rec.arms.forEach((arm, index) => {
        const armSide = index === 0 ? -1 : 1;
        const attacking = armSide === side;
        const attackPitch = attacking ? windup * (bat ? -2.08 : 0.64) - strike * (bat ? 1.15 : 1.75) : -strike * 0.32;
        const attackYaw = attacking ? side * (windup * (bat ? 1.42 : 0.28) - strike * (bat ? 1.82 : 0.22)) : 0;
        const attackRoll = attacking ? windup * (bat ? 0.91 : 0.45) : strike * 0.19;
        arm.rotation.set(
          (swing * 0.35 * armSide + attackPitch) * (1 - recoil) + hitForward * flying * 0.55,
          attackYaw * (1 - recoil),
          armSide * (0.25 + (recoil + flying) * 0.25 + attackRoll * (1 - recoil)) - hitSide * flying * 0.65,
          'YXZ'
        );
        arm.scale.set(1, 1 + (attacking && !bat ? strike * 0.70 : 0), 1);
      });
      if (rec.batMesh) rec.batMesh.rotation.set(0.46 + strike * 1.30, 0, -side * (0.97 + windup * 0.81));
      rec.shadow.visible = !airborne && Math.abs(position.y - (y || 0)) < 0.12;
      updateRunWind(rec, dx, dz, spacing, dt, running);
    }

    const focus = walkingView ? activeWalker?.root.position : null;
    if (focus) {
      if (!followWalkCamera) {
        followWalkCamera = true;
        camera.fov = 60;
        camera.updateProjectionMatrix();
      }
      // Retract along the same ray at walls. Keeping the horizontal aim along yaw avoids a side jump at corners.
      const yaw = activeWalker.root.rotation.y;
      const dx = Math.sin(yaw), dz = Math.cos(yaw);
      const L=globalThis.HoldLabProtocol?.CLUB_LAYOUT;
      const lift=clubWalk?.nearLift, center=L?.lifts[lift];
      const inside=Number.isFinite(center)&&liftFrameVisual(clubWalk?.lifts?.[lift],clubFloorNumber).here&&focus.z>L.doorZ+.10;
      const through=Number.isFinite(center)&&liftFrameVisual(clubWalk?.lifts?.[lift],clubFloorNumber).open;
      const inVolume=(x,z)=>{
        if(z<L.doorZ-.24)return z>-11.7&&Math.abs(x)<12.72;
        if(Math.abs(z-L.doorZ)<.50)return through&&Math.abs(x-center)<L.doorHalf-.20;
        return z>L.doorZ&&z<L.cabinBack-.24&&Math.abs(x-center)<L.cabinHalf-.23;
      };
      let distance=limitWalkCameraBoom(focus.x,focus.z,-dx,-dz,4.6);
      if(inside||through){
        distance=0;
        for(let t=.12;t<=4.6;t+=.12){if(!inVolume(focus.x-dx*t,focus.z-dz*t))break;distance=t;}
      }
      if(!inside&&distance<1.05)activeWalker.root.visible=false;
      const aimHeight=(inside?2.22:THREE.MathUtils.lerp(2.1,1.35,THREE.MathUtils.smoothstep(distance,.20,3.4)))+(liftControls.pitch??0);
      const eye=inside?THREE.MathUtils.lerp(3.78,2.92,Math.min(1,distance/3)):2.55;
      if(!poolController&&camera.fov!==60){
        const fov=THREE.MathUtils.lerp(camera.fov,60,1-Math.exp(-dt*13));
        camera.fov=Math.abs(fov-60)<.035?60:fov;
        camera.updateProjectionMatrix();
      }
      camera.up.set(0,1,0);
      camera.position.set(focus.x-dx*distance,inside?Math.min(L.cabinHeight-.25,focus.y+eye):focus.y+eye,focus.z-dz*distance);
      const aimLead=inside?THREE.MathUtils.lerp(.58,3.25,Math.min(1,distance/4)):1.7;
      camera.lookAt(focus.x+dx*aimLead,focus.y+aimHeight,focus.z+dz*aimLead);
      camera.updateMatrixWorld();
    } else if (followWalkCamera) {
      followWalkCamera = false;
      if(fogSelfSeat>=0)fitNarratorCamera();
      else if(!clubSeated)fitCamera(camera, camera.aspect, classicView);
      camera.updateMatrixWorld();
    }
    if(clubSeated){
      camera.position.copy(mahjongCameraTarget.position);
      camera.quaternion.copy(mahjongCameraTarget.quaternion);
      camera.fov=mahjongCameraTarget.fov;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    }
    if(cameraTransition>0){
      cameraTransition=Math.max(0,cameraTransition-dt);
      const hold=(cameraTransition/.28)**2;
      camera.position.lerp(cameraFrom,hold);
      camera.quaternion.slerp(quaternionFrom,hold);
      camera.updateMatrixWorld();
    }
    const poolPose=clubGame==='pool'&&poolController?.frame({scene,camera,table:clubTable,actor:activeWalker,dt,now,walk:clubWalk});
    if(remoteCue&&clubView?.balls){
      // Walkers have no local input controller but see the same rolling and sinking balls.
      if(!poolController){
        const age=clubView.moving&&!clubView.paused?THREE.MathUtils.clamp((now-remoteCue.ageStamp)/1000,0,.035):0;
        clubTable.update(poolVisibleState(clubView),true,dt,age);
      }
      railPreview.update(!poolController && clubView.ballInHand?.holding && now-remoteCue.ageStamp<1200 ? clubView.cuePreview : null);
      remotePaths.update(clubView,remoteCue.aim(now),now);
    }
    poolAiming=Boolean(poolPose?.aim||poolPose?.stroke);
    if(poolPose)camera.updateMatrixWorld();
    if(clubSeated&&clubTable?.setCenterViewport?.(camera,container.clientWidth,container.clientHeight))refreshMahjongActors();

    // Hide foreground furniture only when it interrupts the view of the local player.
    function obscuresSelf(pos, radius, height) {
      if (!focus) return false;
      const dx = camera.position.x - focus.x, dz = camera.position.z - focus.z;
      const x = pos.x - focus.x, z = pos.z - focus.z;
      const boomSquared = dx * dx + dz * dz;
      if (boomSquared < 0.01) return false;
      const t = (x * dx + z * dz) / boomSquared;
      return t > 0 && t < 1.15 && pos.y + height > THREE.MathUtils.lerp(focus.y, camera.position.y, t) &&
        Math.hypot(x - t * dx, z - t * dz) < radius;
    }
    if (dealerObj) {
      const narrator=clubGame==='fogbell';
      dealerObj.shoe.visible=!narrator;
      dealerObj.root.visible=(narrator||clubGame==='poker'&&!clubTable)&&!obscuresSelf(dealerObj.root.position,1.05,3.4);
    }
    for (const [id, chair] of seatChairs) {
      chair.visible = clubGame === 'poker' && !obscuresSelf(chair.position, 0.95, seatRecords.has(id) ? 2.65 : 1.7);
    }
    for (const [uid, rec] of walkers) {
      if (!rec.isSelf) rec.root.visible = !classicView && !seatedClubUids.has(uid) && !obscuresSelf(rec.root.position, 0.8, 2.5);
      if (rec.wind && !rec.root.visible) rec.wind.mesh.visible = false;
      rec.label.sprite.visible = !rec.isSelf && rec.root.visible && Boolean(rec.label.text);
      if(rec.cueRig){
        const pose=rec.isSelf?poolPose:remoteCue?.pose(uid,rec.walkPose,now);
        rec.cueRig.frame(pose||null,dt,now,rec.cueMotion);
      }
    }
    animatePoolOpponent(dt,time,now,obscuresSelf,poolPose);
    updateHeldWhite();
    if (activeWalker && poolController) {
      const targets = poolController.occlusionTargets();
      // Keep the sightline clear through the follow-through after the guide disappears.
      if (poolPose?.stroke && !targets.length) {
        const {x,z,centerY,dx,dz} = poolPose.rig;
        targets.push(new THREE.Vector3(x,centerY,z),new THREE.Vector3(x+dx*3,centerY,z+dz*3));
      }
      if (targets?.length) activeWalker.poolSight ??= createPoolSight(activeWalker.bodyPivot);
      activeWalker.poolSight?.update(targets,camera,renderer);
    } else if (activeWalker?.poolSight) {
      activeWalker.poolSight.close(); activeWalker.poolSight = null;
    }
    clubAnimals?.animateHits(seatHitEnds,now);
    if (fogActors) for (const actor of fogActors.records.values()) updateAvatarBlink(actor, now / 1000);
    for (const actor of clubAnimals?.visibleActors() ?? []) {
      actor.label.sprite.visible = Boolean(actor.label.text) && !obscuresSelf(actor.root.position, .8, 2.5) && actor!==clubAnimals.get(clubSelfSeat);
    }
    if (!classicView) {
      roomCamera.position.copy(camera.position);
      roomGroup.worldToLocal(roomCamera.position);
      roomArt.update(roomCamera, availableBats, followWalkCamera, clubFloor, clubWalk?.lifts, clubWalk?.insideLift, clubGame,
        { ...liftControls, floorNumber: clubFloorNumber }, { slots: clubWalk?.poolCues, near: clubWalk?.nearPoolCue, returning:poolReturn });
      updateMahjongSeatPrompt(focus);
      updateFogSeatPrompt(focus);
    }

    for (const [seat, label] of vacancyLabels) {
      label.sprite.visible = !!focus && clubGame==='poker' && !clubWalk?.insideLift && seat===nearbyChair && label.eligible && seatChairs.get(seat)?.visible;
      if (!focus) continue;
      if (label.ready !== (seat === nearbyChair)) {
        label.ready = seat === nearbyChair;
        drawWalkLabel(label, label.ready ? 'E · 入座' : '可入座', label.ready ? '#82e8eb' : '#e6c88e');
      }
      label.sprite.position.y = 1.66 + (label.ready ? 0.07 * Math.sin(time * 5) : 0);
    }
  }

  const labelWorld = new THREE.Vector3(), labelSize = new THREE.Vector3();
  function selfModel(){
    if(clubGame==='fogbell'&&fogSelfSeat>=0)return fogActors?.records.get(fogSelfSeat);
    return clubSeated?clubAnimals?.get(clubSelfSeat):walkingView?activeWalker:null;
  }
  function selfNickname(){return clubGame==='fogbell'&&fogSelfSeat>=0?(clubView?.seats?.[fogSelfSeat]?.name??''):clubSeated?clubView?.seats?.[clubSelfSeat]?.name:(selfModel()?.walkPose?.nickname??'');}
  function nameplateSize(){return {width:container.clientWidth,height:container.clientHeight};}
  function projectedKeys(width,height){
    const index=liftControls.lift??clubWalk?.nearLift;
    return Number.isInteger(index)?projectClubLiftKeys(roomArt.liftKeys(index),camera,width,height,liftControls.atCall):[];
  }
  function localLiftHint(){
    const hint=document.getElementById('lift-hint');
    if(!hint||hint.hidden||!hint.getClientRects().length)return null;
    const r=hint.getBoundingClientRect(), origin=renderer.domElement.getBoundingClientRect();
    return {x:r.x-origin.x,y:r.y-origin.y,width:r.width,height:r.height};
  }
  function layoutSelfName(){
    ownNameRect=null;
    if(localNameLabel)localNameLabel.sprite.visible=false;
    const actor=selfModel(), text=actor?.label?.text;
    if(poolAiming||classicView||clubGame==='fogbell'&&fogSelfSeat>=0||!actor||!text)return;
    const {width:w,height:h}=nameplateSize();
    if(w<40||h<40)return;
    localNameLabel??=createWalkLabel(scene,0);
    const label=localNameLabel;
    setWalkLabel(label,text,actor.label.accent||'#82e8eb');
    label.sprite.renderOrder=90;
    label.material.depthTest=false;
    actor.label.sprite.getWorldPosition(labelWorld).applyMatrix4(camera.matrixWorldInverse);
    const realDepth=-labelWorld.z, depth=THREE.MathUtils.clamp(realDepth,1.65,16);
    const pointed=realDepth>camera.near;
    if(pointed)labelWorld.applyMatrix4(camera.projectionMatrix);
    const x=pointed?(labelWorld.x+1)*w/2:w*.5;
    const y=pointed?(1-labelWorld.y)*h/2:h*.33;
    const aspect=label.ctx.canvas.width/label.ctx.canvas.height;
    const size=ownClubNameSize(w,h,aspect);

    const keys=projectedKeys(w,h);
    const obstacles=[{x:w/2-17,y:h/2-16,width:34,height:32}];
    const prompt=visibleSpriteRect(mahjongSeatPrompt?.sprite??vacancyLabels.get(nearbyChair)?.sprite);
    const liftHint=localLiftHint();
    if(prompt)obstacles.push(prompt);
    if(liftHint)obstacles.push(liftHint);
    const bounds={left:14,right:w-14,top:Math.max(22,h*.065),bottom:h-(clubSeated||fogSelfSeat>=0?h*.17:22)};
    const layout=globalThis.HoldLabProtocol?.CLUB_LAYOUT;
    const liftCenter=layout?.lifts[clubWalk?.nearLift];
    const {x:actorX,z:actorZ}=actor.root.position;
    const atDoor=Number.isFinite(liftCenter)&&actorZ>=layout.doorZ-.35&&Math.abs(actorX-liftCenter)<layout.doorHalf;
    const inLift=walkingView&&actor===activeWalker&&(clubWalk?.insideLift||atDoor);
    const head=inLift&&actor.root.visible?projectClubHead(actor.headMeshes,camera,w,h):null;
    ownNameRect=placeClubLiftNameplate({x,y},size,bounds,obstacles,head);
    if(!ownNameRect)return;
    label.material.opacity=clubNameOpacity(ownNameRect,keys);
    const r=ownNameRect,p=camera.projectionMatrix.elements;
    const nx=(r.x+r.width/2)*2/w-1, ny=1-(r.y+r.height/2)*2/h;
    label.sprite.position.set((nx+p[8])*depth/p[0],(ny+p[9])*depth/p[5],-depth).applyMatrix4(camera.matrixWorld);
    label.sprite.scale.set(r.width*2/w*depth/p[0],r.height*2/h*depth/p[5],1);
    label.sprite.visible=true;
  }
  function visibleSpriteRect(sprite){
    if(!sprite?.visible)return null;
    const {width:w,height:h}=nameplateSize();
    sprite.getWorldPosition(labelWorld).applyMatrix4(camera.matrixWorldInverse);
    const depth=-labelWorld.z;
    if(depth<=camera.near)return null;
    labelWorld.applyMatrix4(camera.projectionMatrix);
    sprite.getWorldScale(labelSize);
    const width=labelSize.x*camera.projectionMatrix.elements[0]*w/(2*depth);
    const height=labelSize.y*camera.projectionMatrix.elements[5]*h/(2*depth);
    return {x:(labelWorld.x+1)*w/2-width/2,y:(1-labelWorld.y)*h/2-height/2,width,height};
  }
  function fullMahjongTableRect(size){
    if(!clubAnimals)return null;
    const half=globalThis.HoldLabProtocol?.CLUB_LAYOUT?.mahjongTable?.halfWidth??3.07;
    const corners=[];
    for(const x of [-half,half])for(const z of [-half,half])corners.push(projectToContainer(new THREE.Vector3(x,1.035,z),size));
    if(!corners.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)))return null;
    const left=Math.min(...corners.map(p=>p.x)), top=Math.min(...corners.map(p=>p.y));
    return {x:left,y:top,width:Math.max(...corners.map(p=>p.x))-left,height:Math.max(...corners.map(p=>p.y))-top};
  }
  function layoutFogSeatCards(obstacles=[]){
    if(!initialized||clubGame!=='fogbell'||fogSelfSeat<0||walkingView||!fogActors)return [];
    const frame=renderer.domElement.getBoundingClientRect(),w=frame.width,h=frame.height;
    const bounds={left:8,right:w-8,top:Math.max(42,h*.075),bottom:h-16};
    const blocks=obstacles.map(r=>({x:r.x-frame.x,y:r.y-frame.y,width:r.width,height:r.height}));
    const anchors=[...fogActors.records].map(([seat,actor])=>{
      const player=clubView?.seats?.[seat];
      const head=projectClubHead(actor.headMeshes,camera,w,h);
      const point=projectToContainer(actor.headGroup.getWorldPosition(new THREE.Vector3()),{width:w,height:h});
      const size={width:w<1200?119:148,height:w<1200?39:44};
      const x=head?head.x+head.width/2:point.x;
      const y=head?head.y-size.height/2-6:point.y-size.height/2-12;
      return {seat,player,head,size,x,y};
    }).sort((a,b)=>a.y-b.y||a.seat-b.seat);
    return anchors.flatMap(({seat,player,head,size,x,y})=>{
      // Prefer above the head, then the closest unobstructed location.
      const point={x,y};
      const above=head?{...bounds,bottom:Math.min(bounds.bottom,head.y-4)}:bounds;
      const rect=(above.bottom-above.top>=size.height?placeClubNameplate(point,size,above,blocks):null)
        ??placeClubNameplate(point,size,bounds,blocks);
      if(!rect)return [];
      blocks.push(rect);
      return [{seat,...rect,x:rect.x+frame.x,y:rect.y+frame.y,speaking:speakingUids.has(player?.uid)}];
    });
  }
  function getClubPresentation(){
    if(!initialized)return null;
    const actor=selfModel(), bounds=renderer.domElement.getBoundingClientRect();
    const windowRect=r=>r?{...r,x:r.x+bounds.x,y:r.y+bounds.y}:null;
    const nameplates=[];
    if(clubAnimals)for(const seat of clubAnimals.visibleIndices()){
      const label=clubAnimals.get(seat)?.label;
      const rect=windowRect(seat===clubSelfSeat?ownNameRect:visibleSpriteRect(label?.sprite));
      if(rect)nameplates.push({seat,text:label.text,rect});
    }
    if(clubGame==='fogbell'&&fogSelfSeat>=0)for(const card of document.querySelectorAll('#fogbell-floor .fogbell-table-card:not([hidden])')){
      const {x,y,width,height}=card.getBoundingClientRect();
      if(width>0&&height>0)nameplates.push({seat:Number(card.dataset.fogSeat),text:card.innerText,rect:{x,y,width,height}});
    }
    for(const rec of walkers.values()){
      const rect=windowRect(rec.isSelf?(!clubSeated&&walkingView?ownNameRect:null):visibleSpriteRect(rec.label.sprite));
      if(rect&&rec.label.text)nameplates.push({seat:null,text:rec.label.text,rect});
    }
    const aiRect=windowRect(visibleSpriteRect(poolOpponent?.label.sprite));
    if(aiRect&&poolOpponent.label.text)nameplates.push({seat:null,text:poolOpponent.label.text,rect:aiRect});
    const opponentSeats=(clubAnimals?.visibleIndices()??[]).filter(i=>i!==clubSelfSeat);
    if(clubSelfSeat>=0)opponentSeats.sort((a,b)=>(a-clubSelfSeat+4)%4-(b-clubSelfSeat+4)%4);
    const tableState=clubGame==='riichi'||clubGame==='shanghai'?clubTable?.presentation?.()??null:null;
    const {width,height}=nameplateSize();
    const liftKeyRects=projectedKeys(width,height).map(windowRect),liftHintRect=windowRect(localLiftHint());
    const tableRect=width>0&&height>0?windowRect(fullMahjongTableRect({width,height})):null;
    return {sceneUuid:scene.uuid,roomUuid:roomGroup.uuid,pokerVisible:pokerVisuals().some(item=>item?.isLight!==true&&item?.visible&&item.parent),tableUuid:(clubTable?.root??(clubGame==='poker'?pokerTable:null))?.uuid??null,
      cameraUuid:camera.uuid,selfActorUuid:actor?.root.uuid??null,selfVisible:actor?.root.visible===true,
      selfHasCue:Boolean(actor?.cueRig),selfName:selfNickname(),
      remotePool:remoteCue?{
        heldBy, sightActive:activeWalker?.poolSight?.active===true,
        cueVisible:clubTable.ballVisible(0),
        placementVisible:railPreview.root.visible || clubTable.root.getObjectByName('Pool cue placement guide')?.visible===true,
        aiming:clubTable.root.getObjectByName('Pool remote aiming guide')?.visible===true,
        trail:clubTable.root.getObjectByName('Pool remote shot trail')?.geometry.drawRange.count??0,
        players:[...walkers.values(),poolOpponent].filter(rec=>rec&&!rec.isSelf&&rec.cueRig?.presentation()?.aimed).map(rec=>{
          const pose=rec.cueRig.presentation();
          return {uid:rec.walkPose?.clientUid??rec.uid,tip:pose.tip.toArray(),arms:rec.arms.every(arm=>arm.visible),visible:pose.visible,
            tableGap:pose.tableGap,eyes:pose.eyes?.toArray(),gaze:pose.gaze?.toArray(),gazeTarget:pose.gazeTarget?.toArray(),headRoll:pose.headRoll};
        }),
        ai:poolOpponent?{uid:poolOpponent.uid,name:poolOpponent.label.text,avatar:poolOpponent.type,uuid:poolOpponent.root.uuid,
          visible:poolOpponent.root.visible,position:poolOpponent.root.position.toArray(),stroke:poolOpponent.shooting===true}:null,
        cueX:clubTable.ballPosition(0).x
      }:null,
      storyteller:clubGame==='fogbell'&&dealerObj?.root.visible&&!dealerObj?.shoe.visible,
      fogSeats:fogActors?[...fogActors.records.keys()]:null,
      selfNameRect:windowRect(ownNameRect),selfNameOpacity:ownNameRect?localNameLabel?.material.opacity??0:0,
      nameplates,opponentSeats,nearSeat:nearbyChair,nearReturnSeat,liftKeyRects,liftHintRect,
      game:clubGame,floor:clubFloor,roomTheme:clubTheme?.id,rugVisible:tableRug?.visible===true,
      seated:clubGame==='fogbell'?fogSelfSeat>=0:clubSeated,renderedRevision,tableRect,tableState,...tableState};
  }

  // Prefer the closer readable name when two people line up in screen space.
  function declutterNames() {
    layoutSelfName();
    if (classicView) return;
    const candidates = [];
    const add = (sprite) => {
      if (!sprite.visible) return;
      sprite.getWorldPosition(labelWorld).applyMatrix4(camera.matrixWorldInverse);
      const depth = -labelWorld.z;
      if (depth <= camera.near) { sprite.visible = false; return; }
      labelWorld.applyMatrix4(camera.projectionMatrix);
      const { x, y } = labelWorld;
      sprite.getWorldScale(labelSize);
      const hw = labelSize.x * camera.projectionMatrix.elements[0] / (2 * depth);
      const hh = labelSize.y * camera.projectionMatrix.elements[5] / (2 * depth);
      if (x - hw < -1 || x + hw > 1 || y - hh < -.94 || y + hh > .93) {
        sprite.visible = false;
        return;
      }
      candidates.push({ sprite, depth, x, y, hw, hh });
    };
    for (const rec of walkers.values()) add(rec.label.sprite);
    if(poolOpponent)add(poolOpponent.label.sprite);
    for (const rec of seatRecords.values()) add(rec.nameLabel.sprite);
    for (const actor of clubAnimals?.visibleActors() ?? []) add(actor.label.sprite);
    candidates.sort((a, b) => a.depth - b.depth);
    const shown = [];
    if(ownNameRect){
      const r=ownNameRect,{width:w,height:h}=nameplateSize();
      shown.push({x:(r.x+r.width/2)*2/w-1,y:1-(r.y+r.height/2)*2/h,hw:r.width/w,hh:r.height/h});
    }
    for (const c of candidates) {
      if (shown.some(r => Math.abs(c.x - r.x) < c.hw + r.hw + .008 && Math.abs(c.y - r.y) < c.hh + r.hh + .012)) {
        c.sprite.visible = false;
      } else shown.push(c);
    }
  }

  let projectingCards = false;
  function animate() {
    if (!initialized) return;
    rafId = window.requestAnimationFrame(animate);

    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    const now = performance.now();
    updateSkyline(t, classicView);
    animateDeal(t);
    animateFoldEffects(t);

    if (dealerObj) {
      const recoil = clamp01(((seatHitEnds.get(-1) ?? now) - now) / 220);
      dealerPopTimer = Math.max(0, dealerPopTimer - dt);
      const pop = easeOutBack(1 - dealerPopTimer / 0.45);
      dealerObj.bodyGroup.scale.setScalar(0.93 + Math.min(1.025, pop) * 0.07);

      const breath = Math.sin(t * 2.2);
      dealerObj.bodyGroup.position.y = breath * 0.012;
      dealerObj.bodyGroup.rotation.x = 0;
      dealerObj.headGroup.rotation.set(-0.2 + breath * 0.018, Math.sin(t * 0.85) * 0.064,
        Math.sin(t * 1.4) * 0.025);
      for (const { node, side } of dealerObj.swayParts) {
        node.rotation.z = Math.sin(t * 1.8 + side) * 0.033;
        node.rotation.x = Math.cos(t * 1.25 + side) * 0.022;
      }

      const blink = clamp01((t % 4.7 - 3.2) / 0.19);
      if (dealerObj.faceMaterial && dealerObj.faceTextures) {
        dealerObj.faceMaterial.map = dealerObj.faceTextures[Math.round(Math.sin(Math.PI * blink) * (dealerObj.faceTextures.length - 1))];
      }

      // The plush rig already has a relaxed outward slope. Move each hand at its own pace.
      const sway = Math.sin(t * 1.05) * 0.05;
      let rightPitch = -0.16 + Math.sin(t * 1.15) * 0.08;
      let leftPitch = -0.16 + Math.sin(t * 0.92 + 1.4) * 0.06;
      let rightYaw = 0;
      let leftYaw = 0;
      let rightRoll = -0.07 + sway;
      let leftRoll = 0.07 - sway;
      const tossAge = activeToss ? t - activeToss.time : Infinity;
      let wristPitch = Math.sin(t * 1.15 - 0.5) * 0.045;
      let extension = 1;
      let applause = null;
      if(clubGame==='fogbell'){
        const elapsed=(now-(clubTable?.announcedAt??0))/1550;
        const gesture=elapsed>=0&&elapsed<1?Math.sin(Math.PI*elapsed):0;
        rightPitch-=gesture*.52;
        leftPitch-=gesture*.24;
        rightRoll+=gesture*.3;
        dealerObj.headGroup.rotation.x+=gesture*.14;
      }else if (tossAge < DEAL_STAGGER) {
        const reach = THREE.MathUtils.smoothstep(tossAge, -DEAL_WINDUP, 0.01) *
          (1 - THREE.MathUtils.smoothstep(tossAge, 0.015, DEAL_STAGGER));
        const release = THREE.MathUtils.smoothstep(tossAge, -0.03, 0.025);
        if (dealerObj.isGlb) {
          rightPitch -= 1.05 * reach;
          rightRoll -= 0.54 * reach;
          rightYaw = (activeToss.yaw * 0.45 - 0.16) * reach;
          leftPitch -= 0.18 * reach;
        } else {
          rightPitch -= 0.49 * reach;
          rightYaw = (activeToss.yaw * 0.45 - 0.24) * reach;
          rightRoll += activeToss.yaw * 0.15 * reach;
          leftPitch -= 0.13 * reach;
        }
        wristPitch = THREE.MathUtils.lerp(-0.26, 0.32, release) * reach;
        extension += 0.32 * reach;
        dealerObj.headGroup.rotation.y += activeToss.yaw * 0.13 * reach;
      } else if (dealerCheerTimer > 0) {
        dealerCheerTimer = Math.max(0, dealerCheerTimer - dt);
        const elapsed = DEALER_CHEER_DURATION - dealerCheerTimer;
        const intensity = Math.sin(Math.PI * elapsed / DEALER_CHEER_DURATION) ** 0.6;
        const pose = applausePose(elapsed);
        if (dealerObj.isGlb) {
          applause = pose;
          applause.lift *= 1 - recoil;
        } else {
          leftPitch -= 0.63 * intensity;
          rightPitch -= 0.63 * intensity;
          leftYaw = (0.14 + pose.close * 0.38) * intensity;
          rightYaw = -leftYaw;
        }
        const bow = Math.sin(Math.PI * clamp01(elapsed / 0.9)) ** 2;
        dealerObj.bodyGroup.rotation.x = bow * 0.075;
        dealerObj.headGroup.rotation.x += bow * 0.16;
        dealerObj.bodyGroup.position.y += pose.close * 0.017 * intensity;
        dealerObj.headGroup.rotation.x += pose.close * 0.036 * intensity;
      } else if (dealerWaveTimer > 0) {
        dealerWaveTimer = Math.max(0, dealerWaveTimer - dt);
        const progress = 1 - dealerWaveTimer / 0.85;
        const intensity = Math.sin(Math.PI * progress);
        rightPitch -= 1.44 * intensity;
        rightRoll += (0.5 + Math.sin(progress * TAU * 2) * 0.25) * intensity;
      }

      dealerObj.bodyGroup.position.y -= recoil * 0.18;
      dealerObj.bodyGroup.rotation.x -= recoil * 0.32;
      dealerObj.bodyGroup.rotation.z = recoil * Math.sin(t * 22) * 0.20;
      dealerObj.headGroup.rotation.x -= recoil * 0.18;
      if (recoil > 0 && dealerObj.faceMaterial && dealerObj.faceTextures) dealerObj.faceMaterial.map = dealerObj.faceTextures.at(-1);
      // Keep the soft fill in sync with blinks and reactions.
      if (dealerObj.faceMaterial?.emissiveMap) dealerObj.faceMaterial.emissiveMap = dealerObj.faceMaterial.map;
      leftPitch -= recoil * 0.78;
      rightPitch -= recoil * 0.78;
      const follow = 1 - Math.exp(-dt * 29);
      const wrist = dealerObj.rightWrist;
      if (dealerObj.isGlb) {
        dealerObj.leftWrist.rotation.set(0, 0, 0);
        wrist.rotation.set(wristPitch, 0, 0);
      } else wrist.rotation.x = THREE.MathUtils.lerp(wrist.rotation.x, wristPitch, follow);
      dealerObj.rightArm.scale.z = THREE.MathUtils.lerp(dealerObj.rightArm.scale.z, extension, follow);
      const armFollow = applause ? 1 : follow;
      for (const [arm, pitch, yaw, roll] of [
        [dealerObj.leftArm, leftPitch, leftYaw, leftRoll],
        [dealerObj.rightArm, rightPitch, rightYaw, rightRoll]
      ]) {
        arm.rotation.set(
          THREE.MathUtils.lerp(arm.rotation.x, pitch, armFollow),
          THREE.MathUtils.lerp(arm.rotation.y, yaw, armFollow),
          THREE.MathUtils.lerp(arm.rotation.z, roll, armFollow),
          'YXZ'
        );
      }
      if (applause) applyApplause(dealerObj, applause);
    }

    for (const [seatIdx, rec] of seatRecords) {
      const { bodyPivot, chest, headGroup, ears, tail, arms, halo, haloMat } = rec.avatarObj;
      const recoil = clamp01(((seatHitEnds.get(seatIdx) ?? now) - now) / 220);
      const phase = seatIdx * 1.15;
      const breath = Math.sin(t * 2.45 + phase);
      const follow = 1 - Math.exp(-dt * 10);
      const fold = rec.folded ? 1 : 0;
      rec.celebrateTimer = Math.max(0, rec.celebrateTimer - dt);
      rec.leanTimer = Math.max(0, rec.leanTimer - dt);
      const cheer = (1 - fold) * Math.sin(Math.PI * rec.celebrateTimer / 3) ** 0.72;
      const bounce = (1 + Math.cos(t * 13 + phase)) * 0.5;
      const acting = rec.isActing ? 1 : 0;

      bodyPivot.position.y = cheer * bounce * 0.14 + recoil * 0.16;
      const betLean = Math.sin(Math.PI * rec.leanTimer / 0.65) * 0.125;
      bodyPivot.rotation.x = THREE.MathUtils.lerp(bodyPivot.rotation.x, betLean + fold * 0.14 - recoil * 0.46, follow);
      bodyPivot.rotation.z = recoil * Math.sin(t * 25 + phase) * 0.25;
      chest.scale.y = 1 + (1 - fold * 0.65) * breath * 0.017;
      headGroup.position.y = THREE.MathUtils.lerp(headGroup.position.y, 1.07 + breath * 0.012 - fold * 0.104, follow);
      headGroup.rotation.x = THREE.MathUtils.lerp(headGroup.rotation.x, fold * 0.31 - acting * 0.08, follow);
      headGroup.rotation.y = Math.sin(t * 0.94 + phase) * (0.071 + cheer * 0.075);
      headGroup.rotation.z = Math.sin(t * 1.50 + phase) * 0.049 + cheer * Math.sin(t * 8) * 0.095;
      updateAvatarBlink(rec.avatarObj, t, (fold && headGroup.rotation.x > 0.22) || recoil > 0);

      tail.rotation.y = Math.sin(t * 2.8 + phase) * (0.095 + cheer * 0.14);
      ears.forEach((ear, index) => {
        ear.rotation.x = Math.sin(t * 2.3 + phase + index) * 0.071 + fold * 0.14;
      });
      arms.forEach((arm, index) => {
        const side = index * 2 - 1;
        arm.rotation.x = THREE.MathUtils.lerp(arm.rotation.x, -cheer * (0.85 + bounce * 0.74) - acting * 0.13 - recoil * 0.65, follow);
        arm.rotation.z = side * (0.25 + cheer * bounce * 0.19 + recoil * 0.50);
      });

      haloMat.color.setHex(recoil > 0 ? 0xff884a : 0xffd479);
      haloMat.opacity = THREE.MathUtils.lerp(haloMat.opacity, Math.max(recoil, acting * (0.56 + Math.sin(t * 5.5) * 0.20)), follow);
      halo.visible = haloMat.opacity > 0.012;
      halo.scale.setScalar(1 + Math.sin(t * 4.5) * 0.066);
    }

    animateGifts(t);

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
      if (!item.mesh.visible) {
        item.mesh.visible = true;
        if (item.playsSound) window.HoldLabAudio?.playDeal?.();
      }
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
        item.shadowPlane.visible = walkingView && window.HoldLabSettings?.graphics?.shadows !== false;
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
          positionSeatHoleCards(rec, revealed);
        }
        syncShowdownMarks(showdownBySeat, winnerSeatSet);
      }
    }
    if (pendingPayout && sweepingAmount === 0 && showdownRevealDelay <= 0) {
      const payouts = pendingPayout;
      pendingPayout = null;
      animatePotToWinners(payouts);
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

    animateWalk(dt, t, now);
    updateTableLabels(t);
    declutterNames();
    if(clubGame==='riichi'||clubGame==='shanghai')clubTable?.frame?.(now);
    renderer.render(scene, camera);
    renderedRevision=clubView?.revision??null;
    const movingCards = !walkingView && (flyingCards.length > 0 || foldingCards.length > 0);
    if (movingCards || projectingCards) window.dispatchEvent(new Event('holdlab-card-motion'));
    projectingCards = movingCards;
  }

  function resizeDrawingBuffer(width, height) {
    const resolution = window.HoldLabSettings?.graphics?.resolution;
    const preferredRatio = [720, 1080, 1440, 2160].includes(Number(resolution))
      ? Number(resolution) / height
      : window.devicePixelRatio || 1;
    // Keep the scene's proportions and cap GPU memory on large or ultrawide displays.
    const ratio = Math.min(preferredRatio, drawingBufferLimit / Math.max(width, height),
      Math.sqrt(12_000_000 / (width * height)));
    const nextWidth = Math.max(1, Math.floor(width * ratio + 1e-8));
    const nextHeight = Math.max(1, Math.floor(height * ratio + 1e-8));
    if (drawingBufferSize?.width === nextWidth && drawingBufferSize?.height === nextHeight) return;
    renderer.setDrawingBufferSize(nextWidth, nextHeight, 1);
    drawingBufferSize = { width: renderer.domElement.width, height: renderer.domElement.height };
    window.dispatchEvent(new CustomEvent('holdlab-resolution-change', { detail: { ...drawingBufferSize } }));
  }

  function applyGraphicsSettings() {
    if (!renderer || !scene) return;
    const { quality, shadows } = window.HoldLabSettings?.graphics ?? {};
    const shadowSize = quality === 'low' ? 1024 : quality === 'high' ? 4096 : 2048;
    const anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(),
      quality === 'low' ? 1 : quality === 'high' ? 16 : 4);
    renderer.shadowMap.enabled = shadows !== false;
    renderer.shadowMap.needsUpdate = true;
    const size = Math.min(shadowSize, renderer.capabilities.maxTextureSize);
    if (keyLight.shadow.mapSize.x !== size) {
      keyLight.shadow.map?.dispose();
      keyLight.shadow.map = null;
      keyLight.shadow.mapSize.set(size, size);
    }
    keyLight.shadow.radius = size / 448;
    const resources = new Set();
    collectObjectResources(scene, true, resources);
    for (const texture of resources) {
      if (texture.isTexture && texture.generateMipmaps && texture.anisotropy !== anisotropy) {
        texture.anisotropy = anisotropy;
        texture.needsUpdate = true;
      }
    }
    resize();
  }

  function readRendererInfo() {
    const gl = renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const name = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    if (!name || /^WebKit WebGL$/i.test(name)) return 'WebGL · 浏览器未公开 GPU 型号';
    const software = /swiftshader|llvmpipe|softpipe|software|basic render|warp/i.test(name);
    return `${software ? '软件渲染' : 'GPU 渲染'} · ${name}`;
  }

  function positionDealer() {
    const atDefault = dealerAngle === DEALER_ANGLE;
    const pos = atDefault ? DEALER_POS : seatAngleToPos(dealerAngle);
    const yaw = Math.atan2(-pos.x, -pos.z);
    dealerObj.root.position.copy(pos);
    dealerObj.root.rotation.y = yaw;
    dealerSpeech.copy(pos).y = 3.65;
    dealerFill.target.position.copy(pos).y = 1.83;
    dealerFill.position.copy(pos).add(new THREE.Vector3(
      1.6 * Math.cos(yaw) + 4.25 * Math.sin(yaw), 3.8,
      4.25 * Math.cos(yaw) - 1.6 * Math.sin(yaw)
    ));
    deckGroup.position.set(Math.cos(dealerAngle) * TABLE_RX * 0.93,
      TABLE_TOP_Y + 0.064, Math.sin(dealerAngle) * TABLE_RZ * 0.93);
    deckGroup.rotation.y = yaw;
    potGroup.position.set(Math.cos(dealerAngle) * TABLE_RX * 0.76, TABLE_TOP_Y,
      Math.sin(dealerAngle) * Math.abs(DEALER_POT_POS.z));
    potGroup.rotation.y = yaw;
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
    rendererInfo = readRendererInfo();
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.98;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.enabled = false;
    const gl = renderer.getContext();
    const viewportLimits = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    drawingBufferLimit = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...viewportLimits);

    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    clearFogPointer=bindFogSeatPointer(renderer.domElement,document,()=>{
      if(clubGame!=='fogbell'||!fogActors||fogSelfSeat<0||walkingView)return null;
      return {token:fogActors.root.uuid+':'+fogSelfSeat,camera,units:fogActors.units,selfSeat:fogSelfSeat};
    },seat=>window.dispatchEvent(new CustomEvent('fog-whisper',{detail:{seat}})));

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a101d);
    scene.environment = createRoomReflections();
    scene.environmentIntensity = 0.55;
    const w = Math.max(container.clientWidth || 960, 1);
    const h = Math.max(container.clientHeight || 540, 1);
    camera = new THREE.PerspectiveCamera(54, w / h, 0.1, 180);
    fitCamera(camera, w / h);

    const hemi = new THREE.HemisphereLight(0xfff0df, 0x57404e, 1.5);
    scene.add(hemi);
    // Soft overhead shadows follow the ceiling lights and stay anchored to the room.
    keyLight = new THREE.DirectionalLight(0xffe5c9, 1.15);
    keyLight.position.set(0, 11.5, -0.85);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    Object.assign(keyLight.shadow.camera, {
      near: 0.5, far: 29, left: -11.5, right: 11.5, top: 10.5, bottom: -10.5
    });
    keyLight.shadow.camera.updateProjectionMatrix();
    keyLight.shadow.normalBias = 0.022;
    keyLight.shadow.intensity = 0.40;
    scene.add(keyLight);

    dealerFill = new THREE.SpotLight(0xffe5cd, 36, 12, 0.56, 0.76, 2);
    dealerFill.position.set(1.6, 3.8, DEALER_POS.z + 4.25);
    dealerFill.target.position.set(0, 1.83, DEALER_POS.z);
    scene.add(dealerFill, dealerFill.target);
    const windowFill = new THREE.DirectionalLight(0xb3c8ff, 0.63);
    windowFill.position.set(0, 3.4, -8);
    scene.add(windowFill);
    clubLighting = { hemisphere: hemi, key: keyLight, windowFill };

    // Procedural shared textures & geometries
    feltTex = paintedTexture(1024, Math.round(1024 * TABLE_RZ / TABLE_RX), paintFelt);
    cardBackTex = createCardBackTexture();
    starTex = createStarParticleTexture();
    dealerBtnTex = createDealerButtonTexture();
    characterAssets = createCharacterAssets();
    dealerFaceTextures = Object.fromEntries(Object.entries(DEALER_PALETTES).map(([type, palette]) => [
      type, [1, 0.65, 0.30, 0.035].map(openness => createDealerFaceTexture(palette, openness, DEALER_MAKEUP[type]))
    ]));

    cardGeo = createCardGeometry(0.68, 0.018, 0.96);
    boardCardGeo = createCardGeometry(BOARD_CARD_WIDTH, 0.022, BOARD_CARD_DEPTH);
    const frame = traceRoundedRect(new THREE.Shape(), 0.524, 0.518, 0.095);
    frame.holes.push(traceRoundedRect(new THREE.Path(), 0.497, 0.497, 0.078));
    showdownFrameGeo = new THREE.ShapeGeometry(frame);
    showdownShadeGeo = new THREE.PlaneGeometry(0.987, 0.987);
    showdownFrameMat = unlit(0xffdc69, { transparent: true, depthWrite: false, toneMapped: false });
    showdownShadeMat = unlit(0x182032, { transparent: true, opacity: 0.10, depthWrite: false });
    showdownHaloMat = unlit(0xffbe42, {
      map: createShowdownHaloTexture(), transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false
    });
    boardShadowGeo = new THREE.PlaneGeometry(BOARD_CARD_WIDTH + 0.26, BOARD_CARD_DEPTH + 0.26);
    boardShadowMat = unlit(0xffffff, {
      map: createBoardShadowTexture(), transparent: true, opacity: 0.20, depthWrite: false
    });
    cardEdgeMat = unlit(0xf7efe2, { toneMapped: false });
    cardBackMat = unlit(0xffffff, { map: cardBackTex, toneMapped: false });
    chipGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.048, 20);
    initChipMaterials();

    // Build table & scene layers
    roomGroup = new THREE.Group();
    skylineGroup = new THREE.Group();
    scene.add(roomGroup, skylineGroup);
    roomArt = createRoomArt(roomGroup);
    // The rug shares the oval table's orientation as the room turns around it.
    tableRug = roomGroup.getObjectByName('Woven table rug');
    scene.attach(tableRug);
    tableRug.visible = false;
    setRoomTheme('poker');
    updateSkyline = createSkyline(skylineGroup, renderer.capabilities.getMaxAnisotropy(), createPenthouseGlow());
    turnArc = createTurnArc();
    turnLight = new THREE.PointLight(0xffb845, 0, 2.4, 2);
    pokerTable=createOvalTable(feltTex);
    scene.add(pokerTable, turnArc, turnLight);

    seatsGroup = new THREE.Group();
    cardsGroup = new THREE.Group();
    boardGroup = new THREE.Group();
    betsGroup = new THREE.Group();
    stacksGroup = new THREE.Group();
    potGroup = new THREE.Group();
    potGroup.position.copy(DEALER_POT_POS);
    potLabel = createAmountLabel(true);
    fxGroup = new THREE.Group();
    scene.add(seatsGroup, cardsGroup, boardGroup, betsGroup, stacksGroup, potGroup, fxGroup);

    deckGroup = new THREE.Group();
    const shoe = makeMat(0x2b2025, 0.44, 0.16);
    box(deckGroup, shoe, 0, -0.038, 0, 0.63, 0.07, 0.83);
    for (const x of [-0.291, 0.291]) box(deckGroup, shoe, x, 0.032, 0, 0.055, 0.12, 0.83);
    const deck = createCardMesh(null, true);
    deck.scale.set(0.74, 4.4, 0.76);
    deck.position.y = 0.04;
    deckGroup.add(deck);
    scene.add(deckGroup);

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
    setPokerVisibility(false);

    // Responsive resize handling
    onWindowResize = () => resize();
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('holdlab-graphics-change', applyGraphicsSettings);
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(container);
    }

    clock = new THREE.Clock();
    initialized = true;
    applyGraphicsSettings();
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
    const placeholder = dealerObj;
    loadDealerModel(nextId).then(rig => {
      if (!rig || dealerObj !== placeholder || !placeholder.root.parent) return;
      const oldBody = placeholder.bodyGroup;
      oldBody.removeFromParent();
      disposeObjects(oldBody);
      placeholder.root.add(rig.bodyGroup);
      placeholder.root.name = rig.root.name;
      dealerObj = { ...rig, root: placeholder.root, shoe: placeholder.shoe };
    });
    dealerObj.root.visible=clubGame==='poker';
    scene.add(dealerObj.root);
    positionDealer();
    dealerPopTimer = 0.45;
    spawnSparkles(dealerObj.root.localToWorld(new THREE.Vector3(0, 1.8, 0.3)), 14, 0xffcbe2, 2.0);
  }

  function pokerVisuals(){
    return [pokerTable,seatsGroup,cardsGroup,boardGroup,betsGroup,stacksGroup,potGroup,deckGroup,fxGroup,
      turnArc,turnLight,dealerButtonMesh,potLabel?.sprite,dealerObj?.root];
  }
  function setPokerVisibility(visible){for(const item of pokerVisuals())if(item)item.visible=visible;}

  function setRoomTheme(game, publicPhase) {
    const next = selectClubTheme(game, publicPhase);
    if (clubTheme === next) return;
    clubTheme = next;
    roomArt.setTheme(next);
    applyClubLighting(next, clubLighting);
  }

  function setClubFloor(floor=1, view=null, game=null, number, {seated=false}={}) {
    if(!initialized||!roomGroup)return;
    const upstairs=game!=='poker', mahjong=game==='riichi'||game==='shanghai';
    const changedFloor=clubFloor!==floor, changedGame=clubGame!==game;
    const previousSeat=clubSelfSeat, wasSeated=clubSeated;
    // The rider stays continuous through a floor packet followed by the destination walk packet.
    if(changedFloor){
      seatHitEnds.clear();
      const cabin=clubWalk?.insideLift ? {nearLift:clubWalk.nearLift,insideLift:true,lifts:clubWalk.lifts} : null;
      for(const [uid,rec] of walkers)if(!rec.isSelf)removeWalker(uid,rec);
      clubWalk=cabin;availableBats=undefined;nearbyChair=null;poolReturn=false;
    }
    if(changedFloor||changedGame){closeClubTable();clubView=null;renderedRevision=null;}
    if(changedFloor||Number.isInteger(number))clubFloorNumber=number??floor;
    clubFloor=floor;clubGame=game;
    const sameTableView=view&&(!view.game||view.game===game)&&(view.floorId==null||view.floorId===floor);
    if(sameTableView)clubView=view;
    setRoomTheme(game, game === 'fogbell' ? clubView?.phase : undefined);
    clubSeated=Boolean(mahjong&&seated&&Number.isInteger(clubView?.selfSeat)&&clubView.selfSeat>=0&&clubView.selfSeat<4);
    clubSelfSeat=clubSeated?clubView.selfSeat:-1;
    if(wasSeated!==clubSeated||previousSeat!==clubSelfSeat){
      cameraFrom.copy(camera.position);quaternionFrom.copy(camera.quaternion);
      cameraTransition=.28;
      if(clubSeated)fitClubMahjongCamera(mahjongCameraTarget,container.clientWidth||1,container.clientHeight||1,clubSelfSeat);
    }
    if(changedFloor||changedGame)setPokerVisibility(!upstairs);
    if((upstairs||!view&&clubWalk)&&(changedFloor||changedGame)){
      classicView=false;walkingView=true;roomGroup.visible=true;
      roomGroup.rotation.y=0;skylineGroup.rotation.y=0;if(classicRoom)classicRoom.visible=false;
    }
    tableRug.visible = game != null && !classicView && Boolean(clubTheme.rug);
    if(!upstairs)return;
    classicView=false;walkingView=!clubSeated;roomGroup.visible=true;
    roomGroup.rotation.y=0;skylineGroup.rotation.y=0;if(classicRoom)classicRoom.visible=false;
    if(game==='pool'){
      if(!clubTable){
        clubTable=createPoolArt();scene.add(clubTable.root);
        remoteCue=createRemoteCue();remotePaths=createRemotePaths(clubTable.root);
        railPreview=createCuePlacementGuide();railPreview.root.name='Pool spectator placement guide';
        clubTable.root.add(railPreview.root);
        heldWhite=new THREE.Mesh(new THREE.SphereGeometry(WORLD_R,24,16),
          new THREE.MeshStandardMaterial({color:0xfffdf5,roughness:.22,emissive:0x33322f}));
        heldWhite.visible=false;scene.add(heldWhite);
      }
      if(sameTableView&&view.balls){
        const now=performance.now();
        remoteCue.receive(view,now);
        syncPoolOpponent(view);
        // Preserve intermediate server samples even if a render frame is slow.
        remotePaths.update(view,remoteCue.aim(now),now);
      }
    }else if(game==='fogbell'){
      refreshFogbellScene(seated);
    }else if(mahjong){
      if(!clubTable){
        clubTable=createMahjongTable();clubAnimals=createSeatedAnimalSet();
        scene.add(clubTable.root,clubAnimals.root);
      }
      if(clubView)clubTable.update(clubView,{privateSeat:clubSeated});
      refreshMahjongActors();
    }
  }
  function fitNarratorCamera(){
    fitCamera(camera,Math.max(1,container.clientWidth)/Math.max(1,container.clientHeight),false);
    camera.updateMatrixWorld();
  }
  function refreshFogbellScene(seated){
    if(!clubTable){
      const cloth=paintedTexture(1536,1024,paintFogBellFelt);
      const table=createOvalTable(cloth);
      // An open book marks the narrator's place, with the shoe and all betting props hidden.
      const leather=makeMat(0x682737,.6),paper=makeMat(0xead1a4,.85),ink=makeMat(0x9c7956,.9);
      const book=new THREE.Group();
      table.add(book);
      for(const side of [-1,1]){
        const page=new THREE.Group();book.add(page);page.rotation.z=side*.09;
        box(page,leather,side*.32,0,0,.64,.036,.87);
        box(page,paper,side*.30,.053,0,.58,.083,.79);
        for(let i=0;i<7;i++)box(page,ink,side*.3,.097,i*.085-.26,i===0?.25:.42,.004,.012);
      }
      box(book,leather,.085,.111,.15,.042,.008,.65);
      table.name='Fogbell oval table';scene.add(table);
      clubTable={root:table,cloth,book,close(){table.removeFromParent();disposeObjects(table,true);}};
    }
    const event=clubView?.paused?'暂停':({night:'夜幕',day:'讨论',vote:'投票',finished:'揭晓'})[clubView?.phase];
    const dial=event?'第 '+clubView.round+' 日  /  '+event:(clubView?.referenceTitle?.slice(0,10)||'血染钟楼');
    if(clubTable.dial!==dial){
      const cloth=clubTable.cloth,canvas=cloth.image;
      paintFogBellFelt(canvas.getContext('2d'),canvas.width,canvas.height,dial,clubView?.phase);
      clubTable.dial=dial;cloth.needsUpdate=true;
    }
    if(clubTable.announcedPhase!==event){
      clubTable.announcedPhase=event;
      clubTable.announcedAt=performance.now();
    }
    fogActors??=createFogbellSeats(scene,{angles:SEAT_ANGLE_TEMPLATES[FOG_SEAT_COUNT],seatPosition:seatAngleToPos,
      chairTemplate:characterAssets.chair,avatars:AVATAR_TYPES,makeActor:type=>createAnimalAvatar(type,characterAssets),
      cushionY:SEAT_CUSHION_TOP_Y,
      dispose:object=>disposeObjects(object,true,new Set(),characterAssets.resources)});
    const seat=clubView?.selfSeat??clubView?.viewerSeat;
    const local=seated&&Number.isInteger(seat)&&seat>=0&&seat<FOG_SEAT_COUNT?seat:-1;
    if(clubTable.localSeat!==local){
      const layout=ovalSeatLayout(SEAT_ANGLE_TEMPLATES[FOG_SEAT_COUNT],local);
      clubTable.localSeat=local;
      clubTable.roomYaw=layout.roomYaw;
      fogActors.chairs.forEach((chair,i)=>{
        chair.position.copy(seatAngleToPos(layout.seats[i]));
        chair.rotation.y=Math.atan2(-chair.position.x,-chair.position.z);
      });
      dealerAngle=layout.dealer;
      positionDealer();
      const {book}=clubTable;
      book.position.set(Math.cos(dealerAngle)*TABLE_RX*.82,TABLE_TOP_Y+.025,Math.sin(dealerAngle)*TABLE_RZ*.82);
      book.rotation.y=dealerObj.root.rotation.y;
      if(local>=0){
        cameraTransition=0;followWalkCamera=false;walkYaw=null;
        fitNarratorCamera();
      }
    }
    roomGroup.rotation.y=skylineGroup.rotation.y=clubTable.roomYaw;
    fogSelfSeat=local;walkingView=local<0;
    seatedClubUids.clear();
    for(const uid of fogActors.update(clubView?.seats))seatedClubUids.add(uid);
  }
  function updateFogSeatPrompt(focus){
    if(fogSeatPrompt)fogSeatPrompt.sprite.visible=false;
    if(!fogActors)return;
    const chair=fogActors.chairs[nearbyChair];
    if(!focus||!chair||clubWalk?.insideLift||fogActors.records.has(nearbyChair))return;
    fogSeatPrompt??=createWalkLabel(scene,1.56);
    fogSeatPrompt.sprite.position.set(chair.position.x,1.56,chair.position.z);
    setWalkLabel(fogSeatPrompt,'E · 可入座','#82e8eb');
    fogSeatPrompt.sprite.visible=true;
  }
  function refreshMahjongActors(){
    if(!clubAnimals)return;
    const {poses,taken}=projectAbsoluteClubSeats(clubView);
    const centerInfo=clubTable?.centerState?.();
    const showPoints=clubGame==='shanghai'||!centerInfo?.centerScoresVisible;
    const showWind=!centerInfo?.centerWinds?.length;
    seatedClubUids.clear();
    for(const uid of taken)seatedClubUids.add(uid);
    for(let i=0;i<4;i++){
      const seat=poses.find(s=>s.index===i);
      const speaking=Boolean(seat&&speakingUids.has(seat.uid));
      clubAnimals.set(i,seat?.avatar,formatClubSeatName(seat,speaking,{showPoints,showWind}),speaking?'#a6ffca':i===clubSelfSeat?'#82e8eb':'#e6c88e');
    }
    if(renderer?.domElement)renderer.domElement.dataset.mahjongBots=String(clubAnimals.visibleIndices().filter(i=>clubView?.seats?.[i]?.bot).length);
  }
  function updateMahjongSeatPrompt(focus){
    if(mahjongSeatPrompt)mahjongSeatPrompt.sprite.visible=false;
    nearReturnSeat=null;
    if(!focus||!clubAnimals||clubWalk?.insideLift||!Number.isInteger(nearbyChair)||nearbyChair<0||nearbyChair>3)return;
    const seat=clubView?.seats?.[nearbyChair];
    const returning=Boolean(clubSelfUid&&seat?.uid===clubSelfUid);
    if(returning)nearReturnSeat=nearbyChair;
    mahjongSeatPrompt??=createWalkLabel(scene,1.56);
    const a=nearbyChair*Math.PI/2, radius=globalThis.HoldLabProtocol?.CLUB_LAYOUT?.chair??3.18;
    mahjongSeatPrompt.sprite.position.set(Math.sin(a)*radius,1.56,Math.cos(a)*radius);
    setWalkLabel(mahjongSeatPrompt,returning?'E · 回座':'E · 可入座','#82e8eb');
    mahjongSeatPrompt.sprite.scale.set(.34*mahjongSeatPrompt.ctx.canvas.width/mahjongSeatPrompt.ctx.canvas.height,.34,1);
    mahjongSeatPrompt.sprite.visible=true;
  }
  function closeClubTable(){
    poolAiming=false;
    removePoolOpponent();
    remotePaths?.close();remotePaths=remoteCue=null;
    railPreview?.close();railPreview=null;
    if(heldWhite){heldWhite.removeFromParent();disposeObjects(heldWhite);heldWhite=heldBy=null;}
    if(activeWalker?.poolSight){activeWalker.poolSight.close();activeWalker.poolSight=null;}
    clubTable?.close();clubTable=null;clubAnimals?.close();clubAnimals=null;
    poolController=null;seatedClubUids.clear();
    if(mahjongSeatPrompt)mahjongSeatPrompt.sprite.visible=false;
    if(fogSeatPrompt)fogSeatPrompt.sprite.visible=false;
    fogActors?.close();fogActors=null;fogSelfSeat=-1;
    if(renderer?.domElement)delete renderer.domElement.dataset.mahjongBots;
  }
  function syncView(view) {
    if (!initialized || !view || typeof view !== 'object') return;
    if(clubGame==null&&Array.isArray(view.seats))setClubFloor(view.floorId??1,null,'poker');
    if(clubGame!=='poker'||clubTable)return;

    if (view.dealerAvatar && view.dealerAvatar !== currentDealerId) {
      setDealer(view.dealerAvatar);
    }

    const count = THREE.MathUtils.clamp(view.config?.maxSeats || view.seats?.length || 2, 2, 9);
    const rawSeats = Array.isArray(view.seats) ? view.seats.filter(seat =>
      Number.isInteger(seat?.seatIndex) && seat.seatIndex >= 0 && seat.seatIndex < count) : [];
    const modeChanged = classicView !== (view.walkEnabled === false);
    classicView = view.walkEnabled === false;
    walkingView = !classicView && view.viewerSeat == null;
    if (!walkingView || (prevSnapshot && prevSnapshot.handId !== view.handId)) setPeekCards(null, null);
    if (!walkingView) walkYaw = null;
    if ((!walkingView && followWalkCamera) || (modeChanged && !followWalkCamera)) {
      followWalkCamera = false;
      fitCamera(camera, camera.aspect, classicView);
      camera.updateMatrixWorld();
    }
    const viewerSeat = Number.isInteger(view.viewerSeat) && view.viewerSeat >= 0 && view.viewerSeat < count
      ? view.viewerSeat : 0;

    const sorted = [...rawSeats].sort((a, b) => a.seatIndex - b.seatIndex);

    const angles = SEAT_ANGLE_TEMPLATES[count];
    seatAngles.clear();
    let nextDealerAngle = DEALER_ANGLE;
    if (classicView) {
      angles.forEach((angle, offset) => seatAngles.set((viewerSeat + offset) % count, angle));
      roomGroup.rotation.y = 0;
      if (!classicRoom) {
        classicRoom = createClassicPenthouse();
        scene.add(classicRoom);
      }
    } else {
      const layout=ovalSeatLayout(angles,viewerSeat);
      layout.seats.forEach((angle,i)=>seatAngles.set(i,angle));
      nextDealerAngle=layout.dealer;
      roomGroup.rotation.y=layout.roomYaw;
    }
    skylineGroup.rotation.y = roomGroup.rotation.y;
    roomGroup.visible = !classicView;
    tableRug.visible = !classicView;
    if (classicRoom) classicRoom.visible = classicView;
    if (nextDealerAngle !== dealerAngle) {
      dealerAngle = nextDealerAngle;
      positionDealer();
    }

    const handChanged = prevSnapshot?.handId !== view.handId;
    const settled = !!view.settlement || view.phase === 'hand_over';
    const showdown = view.settlement?.reason === 'showdown' && view.phase !== 'waiting';
    const ending = settled || view.phase === 'showdown';
    const waiting = view.phase === 'waiting';
    const idle = waiting || ending;
    const wasIdle = prevSnapshot && ['waiting', 'hand_over'].includes(prevSnapshot.phase);
    const startingDeal = view.phase === 'preflop' && (wasIdle || handChanged);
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
      // A new hand can arrive while the previous side pots are still in flight.
      resetChipAnimations(!waiting);
      clearActionRipples();
      clearFoldEffects();
      for (const particle of particles) {
        fxGroup.remove(particle.sprite);
        particle.sprite.material.dispose();
      }
      particles.length = 0;
    }
    if (resetHand || showdown) clearDeal();
    if (resetHand || !showdown) clearShowdownMarks();
    const payoutTotals = new Map();
    if (newSettlement) {
      pendingPayout = settlementPayouts(view.settlement, winnerSeatSet, pot);
      for (const { seatIndex, amount } of pendingPayout) {
        payoutTotals.set(seatIndex, (payoutTotals.get(seatIndex) ?? 0) + amount);
      }
    }

    const activeSeatIds = new Set(sorted.map(seat => seat.seatIndex));
    for (const [seatIndex, rec] of seatRecords) {
      if (activeSeatIds.has(seatIndex)) continue;
      clearGiftReaction(rec.avatarObj);
      rec.chair.remove(rec.avatarObj.root);
      disposeObjects(rec.avatarObj.root, false, new Set(), characterAssets.resources);
      clearSeatHoleCards(rec);
      cardsGroup.remove(rec.holeCardsGroup);
      betsGroup.remove(rec.betPile.betChipsGroup);
      stacksGroup.remove(rec.stackChipsGroup);
      rec.chair.remove(rec.nameLabel.sprite);
      scene.remove(rec.betLabel.sprite);
      disposeWalkLabel(rec.nameLabel);
      disposeWalkLabel(rec.betLabel);
      for (let i = flyingChips.length - 1; i >= 0; i--) {
        if (flyingChips[i].tag !== rec.betPile) continue;
        fxGroup.remove(flyingChips[i].mesh);
        flyingChips.splice(i, 1);
      }
      seatRecords.delete(seatIndex);
    }

    for (const [seatIndex, chair] of seatChairs) {
      if (seatAngles.has(seatIndex)) continue;
      seatsGroup.remove(chair);
      seatChairs.delete(seatIndex);
    }
    for (const [seatIndex, angle] of seatAngles) {
      let chair = seatChairs.get(seatIndex);
      if (!chair) {
        chair = characterAssets.chair.clone();
        seatsGroup.add(chair);
        seatChairs.set(seatIndex, chair);
      }
      chair.position.copy(seatAngleToPos(angle));
      chair.rotation.y = Math.atan2(-chair.position.x, -chair.position.z);
      if (activeSeatIds.has(seatIndex)) continue;
      if (!vacancyLabels.has(seatIndex)) {
        const label = createWalkLabel(scene, 1.66);
        label.sprite.scale.set(1.42, 0.34, 1);
        label.sprite.visible = false;
        vacancyLabels.set(seatIndex, label);
      }
      const label = vacancyLabels.get(seatIndex);
      label.eligible = ((view.joinSeats ?? view.sng?.joinSeats)?.includes(seatIndex) ?? view.sng?.canSit !== false) || view.sng?.moveSeats?.includes(seatIndex);
      label.sprite.position.x = chair.position.x;
      label.sprite.position.z = chair.position.z;
    }
    for (const [seatIndex, label] of vacancyLabels) {
      if (seatAngles.has(seatIndex) && !activeSeatIds.has(seatIndex)) continue;
      scene.remove(label.sprite);
      disposeWalkLabel(label);
      vacancyLabels.delete(seatIndex);
    }

    dealerButtonMesh.visible = false;
    actingRecord = null;
    const pilesToSweep = [];

    const deferReveal = !!(newSettlement && showdown && sweepBets);
    if (deferReveal) {
      showdownRevealDelay = 0.48;
      deferredShowdown = { showdownBySeat, winnerSeatSet };
    }

    sorted.forEach((seat) => {
      const angle = seatAngles.get(seat.seatIndex);
      const avatarType = AVATAR_TYPES.includes(seat.avatar)
        ? seat.avatar : AVATAR_TYPES[seat.seatIndex % AVATAR_TYPES.length];
      let rec = seatRecords.get(seat.seatIndex);
      if (!rec) {
        const chair = seatChairs.get(seat.seatIndex);
        const holeCardsGroup = new THREE.Group();
        const stackChipsGroup = new THREE.Group();
        cardsGroup.add(holeCardsGroup);
        stacksGroup.add(stackChipsGroup);
        const nameLabel = createWalkLabel(chair, 2.96);
        const betLabel = createAmountLabel();
        nameLabel.sprite.scale.set(1.48, 0.36, 1);
        rec = {
          chair, holeCardsGroup, stackChipsGroup, nameLabel, betLabel, betPile: createBetPile(),
          stackAmount: 0, payoutPending: 0, leanTimer: 0, celebrateTimer: 0, landedCards: 2
        };
        seatRecords.set(seat.seatIndex, rec);
      }
      if (rec.avatarObj?.type !== avatarType) {
        if (rec.avatarObj) {
          clearGiftReaction(rec.avatarObj);
          rec.chair.remove(rec.avatarObj.root);
          rec.avatarObj.haloMat.dispose();
        }
        rec.avatarObj = createAnimalAvatar(avatarType, characterAssets);
        rec.avatarObj.root.position.set(0, SEAT_CUSHION_TOP_Y, 0.18);

        rec.chair.add(rec.avatarObj.root);

      }
      rec.avatarObj.root.visible = !seat.leftTable;
      if (resetHand) {
        rec.landedCards = dealSeats.has(seat.seatIndex) ? 0 : 2;
        rec.leanTimer = 0;
        rec.celebrateTimer = 0;
        rec.payoutPending = 0;
        rec.betPile.incoming = 0;
      }

      rec.angle = angle;
      rec.latestSeat = seat;
      updateFloatingLabel(rec.nameLabel, seat.nickname ?? '', '#e6c88e');
      // Private faces belong to the personal HUD until publicly revealed.
      const showAtShowdown = showdown && !seat.folded && showdownRevealDelay <= 0;
      const showAllIn = view.allInRunout && seat.inHand && !seat.folded && !ending;
      const revealed = showAtShowdown
        ? showdownBySeat.get(seat.seatIndex)?.holeCards ?? seat.holeCards
        : (showAllIn || ((ending || view.allInRunout) && seat.shownCards)) ? seat.holeCards : null;
      if (newSettlement) rec.payoutPending = payoutTotals.get(seat.seatIndex) ?? 0;
      positionSeatHoleCards(rec, revealed);
      const betPos = seatAngleToBetPos(angle);
      rec.stackChipsGroup.position.copy(seatAngleToStackPos(angle));
      rec.isActing = !idle && !seat.folded && view.actingSeat === seat.seatIndex;
      if (rec.isActing) actingRecord = rec;

      rec.folded = !!seat.folded;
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
    for (const s of sorted) {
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
    if(fogSelfSeat>=0)fitNarratorCamera();
    else if (clubSeated || followWalkCamera) {
      if(clubSeated)fitClubMahjongCamera(mahjongCameraTarget,w,h,clubSelfSeat);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    } else {
      fitCamera(camera, w / h, classicView);
    }
    resizeDrawingBuffer(w, h);
  }

  function projectionSize() {
    if (!initialized || !camera || !container) return null;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return null;
    camera.updateMatrixWorld();
    return { width, height };
  }

  function projectToContainer(worldVec3, { width, height }) {
    const v = worldVec3.clone().project(camera);
    const x = (v.x + 1) * width / 2;
    const y = (1 - v.y) * height / 2;
    return {
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      visible: v.z >= -1 && v.z <= 1 && x >= -40 && x <= width + 40 && y >= -40 && y <= height + 40
    };
  }

  function getSeatStackScreenPos(seatIndex) {
    const stack = seatRecords.get(seatIndex)?.stackChipsGroup;
    const size = projectionSize();
    if (!stack || !size) return null;
    const { x, y } = projectToContainer(stack.getWorldPosition(new THREE.Vector3()), size);
    return { x, y };
  }

  function getSeatCharacterScreenPos(seatIndex) {
    const head = clubGame==='fogbell' ? fogActors?.records.get(seatIndex)?.headGroup : seatRecords.get(seatIndex)?.avatarObj?.headGroup;
    const size = projectionSize();
    if (!head || !size) return null;
    const { x, y } = projectToContainer(head.getWorldPosition(new THREE.Vector3()), size);
    return { x, y };
  }

  function getCardRects(size) {
    const rects = [];
    const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const matrix = new THREE.Matrix4();
    const point = new THREE.Vector3();
    const add = (mesh) => {
      if (!mesh.visible) return;
      mesh.geometry.boundingBox ?? mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox;
      mesh.updateWorldMatrix(true, false);
      matrix.multiplyMatrices(viewProjection, mesh.matrixWorld);
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
        point.set(x, y, z).applyMatrix4(matrix);
        if (point.z < -1 || point.z > 1) continue;
        const px = (point.x + 1) * size.width / 2;
        const py = (1 - point.y) * size.height / 2;
        left = Math.min(left, px);
        right = Math.max(right, px);
        top = Math.min(top, py);
        bottom = Math.max(bottom, py);
      }
      if (left < size.width && right > 0 && top < size.height && bottom > 0) {
        rects.push({ left, top, right, bottom });
      }
    };
    for (const { mesh } of boardCardMeshes) add(mesh);
    for (const { holeCardsGroup } of seatRecords.values()) {
      if (holeCardsGroup.visible) for (const mesh of holeCardsGroup.children) add(mesh);
    }
    for (const { mesh } of flyingCards) add(mesh);
    for (const { mesh } of foldingCards) add(mesh);
    return rects;
  }

  function separateWalkingAmounts() {
    const size = projectionSize();
    if (!size) return;
    const labels = [potLabel, ...Array.from(seatRecords.values(), rec => rec.betLabel)]
      .filter(label => label.sprite.visible);
    if (!labels.length) return;
    const rects = getCardRects(size);
    if (!rects.length) return;
    const point = new THREE.Vector3();
    const original = new THREE.Vector3();
    for (const { sprite, widthRatio } of labels) {
      original.copy(sprite.position);
      for (const shift of [0, 0.16, 0.30, 0.45]) {
        sprite.position.y = original.y + shift;
        point.copy(sprite.position).applyMatrix4(camera.matrixWorldInverse);
        const depth = -point.z;
        if (depth <= camera.near) break;
        const anchor = projectToContainer(sprite.position, size);
        const pixelsPerUnit = size.height * camera.projectionMatrix.elements[5] / (2 * depth);
        const halfWidth = sprite.scale.x * widthRatio * pixelsPerUnit / 2;
        const top = anchor.y - sprite.scale.y * pixelsPerUnit;
        if (!rects.some(rect => rect.left < anchor.x + halfWidth && rect.right > anchor.x - halfWidth &&
            rect.top < anchor.y && rect.bottom > top)) break;
      }
    }
  }

  function getAnchors() {
    const size = projectionSize();
    if (!size) return null;

    const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const meshProjection = new THREE.Matrix4();
    const vertex = new THREE.Vector3();
    const seats = {};
    for (const [seatIndex, angle] of seatAngles) {
      const rec = seatRecords.get(seatIndex);
      if (!rec) {
        const chair = seatChairs.get(seatIndex);
        const center = chair.localToWorld(characterAssets.chairCenter.clone());
        const { x, y } = projectToContainer(center, size);
        seats[seatIndex] = { x, y, visible: true, isEmpty: true };
        continue;
      }
      const pos = seatAngleToPos(angle);
      pos.x += Math.cos(angle) * 0.48;
      pos.y = -0.18;
      pos.z += Math.sin(angle) * 0.48;
      const basePt = projectToContainer(pos, size);

      const headPos = seatAngleToPos(angle);
      headPos.y = 2.82;
      const headPt = projectToContainer(headPos, size);

      // Project the animated head meshes so ears and fins are included at every chair angle.
      const { headGroup, headMeshes } = rec.avatarObj;
      headGroup.updateWorldMatrix(true, true);
      let headLeft = Infinity;
      let headRight = -Infinity;
      let headTop = -Infinity;
      for (const mesh of headMeshes) {
        meshProjection.multiplyMatrices(viewProjection, mesh.matrixWorld);
        const positions = mesh.geometry.attributes.position;
        for (let index = 0; index < positions.count; index += 1) {
          vertex.fromBufferAttribute(positions, index).applyMatrix4(meshProjection);
          headLeft = Math.min(headLeft, vertex.x);
          headRight = Math.max(headRight, vertex.x);
          headTop = Math.max(headTop, vertex.y);
        }
      }
      const nameX = (1 + (headLeft + headRight) / 2) * size.width / 2;
      const nameY = (1 - headTop) * size.height / 2;

      const betPos = seatAngleToBetPos(angle);
      betPos.y = TABLE_TOP_Y + 0.16;
      const betPt = projectToContainer(betPos, size);

      seats[seatIndex] = {
        x: basePt.x,
        y: basePt.y,
        visible: basePt.visible,
        headX: headPt.x,
        headY: headPt.y,
        nameX,
        nameY,
        betX: betPt.x,
        betY: betPt.y,
        betVisible: betPt.visible
      };
    }
    const potAnchor = potGroup.position.clone();
    potAnchor.y = TABLE_TOP_Y + 0.42;
    const localSeat = seatAngleToPos(Math.PI / 2);
    const edgeScale = 0.94 / Math.hypot(localSeat.x / TABLE_OUTER_RX, localSeat.z / TABLE_OUTER_RZ);
    const myEdge = new THREE.Vector3(
      localSeat.x * edgeScale,
      TABLE_TOP_Y + 0.05,
      localSeat.z * edgeScale
    );
    return {
      dealerPot: projectToContainer(potAnchor, size),
      dealerMuck: projectToContainer(dealerMuckPosition(0, new THREE.Vector3()), size),
      dealerSpeech: projectToContainer(dealerSpeech, size),
      board: boardCardMeshes.map(item => projectToContainer(item.mesh.getWorldPosition(new THREE.Vector3()), size)),
      boardCenter: projectToContainer(boardGroup.localToWorld(new THREE.Vector3(0, BOARD_Y, BOARD_Z)), size),
      myEdge: projectToContainer(myEdge, size),
      cardRects: getCardRects(size),
      seats,
      ...size,
      webgl: true
    };
  }

  function dispose() {
    clearFogPointer?.();clearFogPointer=null;
    for(const rec of walkers.values())rec.cueRig?.close();
    closeClubTable();clubFloor=clubFloorNumber=1;clubGame=null;clubWalk=null;liftControls={};pokerTable=null;
    clubView=null;clubSeated=false;clubSelfSeat=-1;clubSelfUid=null;poolReturn=false;nearReturnSeat=null;
    poolAiming=false;cameraTransition=0;localNameLabel=null;ownNameRect=null;mahjongSeatPrompt=null;fogSeatPrompt=null;renderedRevision=null;speakingUids.clear();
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
    window.removeEventListener('holdlab-graphics-change', applyGraphicsSettings);

    if (scene) {
      setPeekCards(null, null);
      for (const { mesh } of giftFlights) removeGiftMesh(mesh);
      giftFlights.clear();
      for (const avatar of giftReactions.keys()) clearGiftReaction(avatar);
      clearActionRipples();
      clearShowdownMarks();
      clearFoldEffects();
      const resources = new Set([
        feltTex, cardBackTex, starTex, dealerBtnTex, cardGeo, boardCardGeo, boardShadowGeo,
        boardShadowMat, boardShadowMat.map, cardEdgeMat, cardBackMat, chipGeo,
        showdownFrameGeo, showdownShadeGeo, showdownFrameMat, showdownShadeMat,
        showdownHaloMat, showdownHaloMat.map,
        scene.environment, ...Object.values(dealerFaceTextures).flat(), ...characterAssets.resources
      ]);
      for (const material of cardFaceCache.values()) resources.add(material).add(material.map);
      for (const material of unobstructedCardMaterials.values()) resources.add(material);
      for (const { mats } of chipMatBank) {
        for (const material of mats) {
          resources.add(material);
          if (material.map) resources.add(material.map);
        }
      }
      disposeObjects(scene, true, resources);
    }
    cardFaceCache.clear();
    unobstructedCardMaterials.clear();
    characterAssets = null;
    feltTex = cardBackTex = starTex = dealerBtnTex = dealerFaceTextures = null;
    cardGeo = cardEdgeMat = cardBackMat = chipGeo = chipMatBank = null;
    boardCardGeo = boardShadowGeo = boardShadowMat = null;
    showdownFrameGeo = showdownShadeGeo = showdownFrameMat = showdownShadeMat = showdownHaloMat = null;

    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement && renderer.domElement.parentNode) {
        renderer.domElement.parentNode.removeChild(renderer.domElement);
      }
      renderer = null;
    }
    rendererInfo = '';

    walkers.clear();
    seatHitEnds.clear();
    availableBats = undefined;
    vacancyLabels.clear();
    activeWalker = null;
    nearbyChair = null;
    walkYaw = null;
    followWalkCamera = walkingView = false;
    potLabel = null;
    dealerAngle = DEALER_ANGLE;
    classicView = false;
    roomArt = roomGroup = tableRug = classicRoom = skylineGroup = dealerFill = deckGroup = null;
    clubTheme = clubLighting = null;
    seatChairs.clear();
    seatRecords.clear();
    seatAngles.clear();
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
    scene = keyLight = null;
    drawingBufferSize = null;
    camera = null;
    container = null;
    initialized = false;
  }

  return {
    mount: init,
    updateState: syncView,
    init,
    syncView,
    updateWalk,
    setPeekCards,
    setClubFloor,
    highlightMahjong(code){if(clubGame==='riichi'||clubGame==='shanghai')clubTable?.highlight?.(code);},
    setPoolController(controller){poolController=controller||null;},
    getClubPresentation,
    // Public presentation only: let desktop smoke tests distinguish loaded rigs
    // from placeholders and check actual hand travel through a payout.
    getCharacterPose() {
      if (!dealerObj?.isGlb) return null;
      const palm = side => (side > 0 ? dealerObj.rightWrist : dealerObj.leftWrist)
        .localToWorld(new THREE.Vector3(side * .0425, -.073612, 0));
      return {
        dealer: dealerObj.root.name, textured: Boolean(dealerObj.faceMaterial?.map && dealerObj.faceTextures),
        animals: [...seatRecords.values()].filter(r => r.avatarObj?.eyes?.length === 2).length,
        cheering: dealerCheerTimer > 0, palmDistance: palm(1).distanceTo(palm(-1))
      };
    },
    layoutFogSeatCards,
    setLiftControls(value){liftControls=value||{};},
    liftTestFrame(index){
      if(!camera||!renderer||!roomArt)return null;
      const bounds=renderer.domElement.getBoundingClientRect();
      const keys=roomArt.liftKeys(index).filter(k=>k.cap.visible&&k.cap.userData.active).map(({id,cap})=>{
        const point=cap.getWorldPosition(new THREE.Vector3()).project(camera);
        return {id,x:bounds.x+(point.x+1)*bounds.width*.5,y:bounds.y+(1-point.y)*bounds.height*.5};
      });
      const actor=[...walkers.values()].find(rec=>rec.isSelf);
      const p=actor?.root.position.clone().add(new THREE.Vector3(0,1.25,0)).project(camera);
      const cameraPitch=Math.asin(camera.getWorldDirection(new THREE.Vector3()).y);
      return {keys,cameraPitch,avatar:!!(actor?.root.visible&&p&&Math.abs(p.x)<1&&Math.abs(p.y)<1&&Math.abs(p.z)<1)};
    },
    pickLiftKey(index,x,y){
      if(!renderer||!camera||!roomArt)return null;
      const caps=roomArt.liftKeys(index).filter(k=>k.cap.visible&&k.cap.userData.active);
      const ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2(x,y),camera);
      const hit=ray.intersectObjects(caps.map(k=>k.cap),false)[0];
      return caps.find(k=>k.cap===hit?.object)?.id??null;
    },
    setSpeaking(ids) {
      speakingUids=new Set(ids);
      refreshMahjongActors();
      if(fogActors)refreshFogbellScene(fogSelfSeat>=0);
      for(const [uid,rec] of walkers){
        const speaking=speakingUids.has(uid);
        if(speaking===rec.speaking)continue;
        rec.speaking=speaking;
        const name=rec.walkPose?.nickname||'';
        setWalkLabel(rec.label,speaking?'◖ '+name:name,speaking?'#a6ffca':rec.isSelf?'#82e8eb':'#e6c88e');
      }
    },
    setWalkYaw(yaw) { walkYaw = yaw; },
    triggerFoldEffect,
    setDealer,
    resize,
    dispose,
    getResolution() { return drawingBufferSize && { ...drawingBufferSize }; },
    getRendererInfo() { return rendererInfo || 'WebGL 未启动'; },
    getAnchors,
    getSeatStackScreenPos,
    getSeatCharacterScreenPos,
    playGiftAnimation
  };
}

if (typeof window !== 'undefined') {
  window.HoldLab3D = createSceneController();
}

export function createSeatedAnimalSet() {
  const assets=createCharacterAssets(), root=new THREE.Group(), actors=new Map();
  return {
    root,
    set(index,type,name='',accent='#e6c88e'){
      let animal=actors.get(index);
      if(!type||!AVATAR_TYPES.includes(type)){if(animal)animal.root.visible=false;return;}
      if(animal?.type!==type){
        if(animal){animal.root.removeFromParent();disposeObjects(animal.root,true,new Set(),assets.resources);}
        animal=createAnimalAvatar(type,assets);
        const a=index*Math.PI/2;
        animal.root.scale.setScalar(AVATAR_SCALE);
        const chair=globalThis.HoldLabProtocol?.CLUB_LAYOUT?.chair??3.82;
        animal.root.position.set(Math.sin(a)*chair,.61,Math.cos(a)*chair);
        animal.root.rotation.y=a+Math.PI;
        actors.set(index,animal);root.add(animal.root);
      }
      if(name&&!animal.label){
        animal.label=createWalkLabel(animal.root,type==='rabbit'?2.78:2.48);
        animal.label.sprite.scale.set(1.70,.405,1);
      }
      if(animal.label){
        setWalkLabel(animal.label,name,accent);
        animal.label.sprite.visible=Boolean(name);
      }
      animal.root.visible=true;
    },
    animateHits(hitEnds,now){
      for(const [seat,actor] of actors){
        if(!actor.root.visible)continue;
        const recoil=clamp01(((hitEnds.get(seat)??now)-now)/260);
        actor.reactionPivot.rotation.x=recoil ? -.29*recoil : 0;
        actor.reactionPivot.rotation.z=Math.sin(recoil*Math.PI*2)*.135*recoil;
        actor.reactionPivot.position.y=.075*recoil;
        updateAvatarBlink(actor, now / 1000, recoil > .12);
      }
    },
    get(index){const actor=actors.get(index);return actor?.root.visible?actor:null;},
    visibleIndices(){return [...actors].filter(([,a])=>a.root.visible&&a.root.parent===root).map(([i])=>i);},
    visibleActors(){return [...actors.values()].filter(a=>a.root.visible&&a.root.parent===root&&a.label);},
    close(){disposeObjects(root,true,assets.resources);root.removeFromParent();root.clear();actors.clear();}
  };
}

export default createSceneController;
