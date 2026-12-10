'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { deflateSync } = require('node:zlib');

const canvasSize = 256;
const frameSizes = [256, 128, 64, 48, 32, 16];
const layers = [];
const gradients = new Map();

function contour(points) {
  return points.map(([x, y]) => ({ x, y }));
}

function roundedRect(x, y, width, height, radius) {
  const corners = [
    [x + width - radius, y + radius],
    [x + width - radius, y + height - radius],
    [x + radius, y + height - radius],
    [x + radius, y + radius],
  ];

  return corners.flatMap(([cx, cy], corner) => Array.from({ length: 17 }, (_, step) => {
    const angle = (corner - 1 + step / 16) * Math.PI / 2;
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
  }));
}

function curvedShape(start, curves) {
  const points = [start];
  for (const [control1, control2, end] of curves) {
    const origin = points.at(-1);
    for (let step = 1; step <= 14; step++) {
      const t = step / 14;
      const u = 1 - t;
      points.push(origin.map((value, axis) =>
        u ** 3 * value + 3 * u ** 2 * t * control1[axis] +
        3 * u * t ** 2 * control2[axis] + t ** 3 * end[axis]));
    }
  }
  return contour(points);
}

function color(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function gradient(name, type, geometry, colors) {
  gradients.set(name, {
    type,
    geometry,
    stops: colors.map(([position, hex]) => ({ position, hex, color: color(hex) })),
  });
  return name;
}

function layer(fill, outlines, opacity = 1) {
  layers.push({ fill, outlines, opacity });
}

function place(outline, cx, cy, degrees, scale = 1) {
  const angle = degrees * Math.PI / 180;
  const sine = Math.sin(angle) * scale;
  const cosine = Math.cos(angle) * scale;
  return outline.map(({ x, y }) => ({
    x: cx + x * cosine - y * sine,
    y: cy + x * sine + y * cosine,
  }));
}

const gold = gradient('gold', 'linear', [25, 6, 231, 254], [
  [0, '#84643d'], [0.14, '#e5c88f'], [0.29, '#f9e6b7'], [0.52, '#a58150'],
  [0.74, '#d5b37a'], [0.88, '#f0d5a3'], [1, '#8e6c42'],
]);
const field = gradient('felt', 'radial', [113, 141, 144], [
  [0, '#286553'], [0.55, '#133d37'], [0.8, '#102a30'], [1, '#0b1627'],
]);
const backIvory = gradient('back-ivory', 'linear', [55, 43, 140, 192], [
  [0, '#fff5db'], [0.55, '#f3e5c6'], [1, '#c6b088'],
]);
const frontIvory = gradient('front-ivory', 'linear', [162, 47, 150, 222], [
  [0, '#fff9e9'], [0.58, '#fcf2db'], [1, '#ead3a6'],
]);
const crimson = gradient('crimson', 'linear', [152, 101, 179, 169], [
  [0, '#96243b'], [0.5, '#a31834'], [1, '#70132b'],
]);
const obsidian = '#151c28';

layer('#08151e', [roundedRect(6, 10, 244, 244, 52)], 0.42);
layer(gold, [roundedRect(5, 4, 246, 246, 53)]);
for (const [inset, opacity, tint] of [
  [1.2, 0.45, '#fff3d1'],
  [3.1, 0.23, '#75532f'],
  [4.8, 0.38, '#fff2ce'],
  [6.5, 0.30, '#75532f'],
]) {
  layer(tint, [inset, inset + 0.55].map(edge =>
    roundedRect(5 + edge, 4 + edge, 246 - 2 * edge, 246 - 2 * edge, 53 - edge)), opacity);
}
layer('#544b3c', [roundedRect(13, 12, 230, 230, 45)]);
layer(field, [roundedRect(15, 14, 226, 226, 43)]);
layer('#e7d4a1', [roundedRect(16.4, 15.4, 223.2, 223.2, 42),
  roundedRect(17.3, 16.3, 221.4, 221.4, 41)], 0.25);

const rank = [
  contour([[-14, 15], [-4, -15], [4, -15], [14, 15], [7, 15], [5, 8],
    [-5, 8], [-7, 15]]),
  contour([[-3.1, 2.4], [0, -7.5], [3.1, 2.4]]),
];
const spade = curvedShape([0, -28], [
  [[-7, -18], [-25, -9], [-25, 4]],
  [[-25, 15], [-12, 21], [-4, 14]],
  [[-4, 19], [-8, 22], [-10, 24]],
  [[-3, 24], [3, 24], [10, 24]],
  [[8, 22], [4, 19], [4, 14]],
  [[12, 21], [25, 15], [25, 4]],
  [[25, -9], [7, -18], [0, -28]],
]);
const heart = curvedShape([0, 27], [
  [[-10, 15], [-29, 4], [-29, -10]],
  [[-29, -26], [-9, -31], [0, -15]],
  [[9, -31], [29, -26], [29, -10]],
  [[29, 4], [10, 15], [0, 27]],
]);

function card({ x, y, angle, ivory, ink, suit, suitX, suitY, suitScale }) {
  const outline = roundedRect(-46, -69, 92, 138, 11);
  for (const [dx, dy, opacity] of [[4, 9, 0.19], [3, 6, 0.23], [2, 3, 0.27]]) {
    layer('#050b13', [place(outline, x + dx, y + dy, angle)], opacity);
  }

  layer('#b38a51', [place(outline, x, y, angle)]);
  const face = roundedRect(-44.5, -67.5, 89, 135, 9.5);
  layer(ivory, [place(face, x, y, angle)]);
  const innerEdge = [roundedRect(-40.8, -63.8, 81.6, 127.6, 7),
    roundedRect(-39.5, -62.5, 79, 125, 6)];
  layer('#a27947', innerEdge.map(line => place(line, x, y, angle)), 0.65);
  layer(ink, rank.map(line => place(place(line, -25, -45, 0), x, y, angle)));
  layer(ink, [place(place(suit, suitX, suitY, 0, suitScale), x, y, angle)]);
}

card({ x: 87, y: 117, angle: -21, ivory: backIvory, ink: obsidian, suit: spade,
  suitX: -9, suitY: 11, suitScale: 1.05 });
card({ x: 162, y: 138, angle: 17, ivory: frontIvory, ink: crimson, suit: heart,
  suitX: 1, suitY: 15, suitScale: 1.06 });

function writeSvg() {
  const definitions = [...gradients].map(([name, { type, geometry, stops }]) => {
    const [x1, y1, x2, y2] = geometry;
    const coordinates = type === 'linear'
      ? `x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`
      : `cx="${x1}" cy="${y1}" r="${x2}"`;
    const elements = stops.map(({ position, hex }) =>
      `<stop offset="${position}" stop-color="${hex}"/>`).join('');
    return `    <${type}Gradient id="${name}" gradientUnits="userSpaceOnUse" ${coordinates}>` +
      `${elements}</${type}Gradient>`;
  });
  const paths = layers.map(({ fill, outlines, opacity }) => {
    const data = outlines.map(outline => outline.map(({ x, y }, index) =>
      `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join('') + 'Z').join('');
    const paint = fill.startsWith('#') ? fill : `url(#${fill})`;
    return `  <path fill="${paint}" opacity="${opacity}" fill-rule="evenodd" d="${data}"/>`;
  });

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256" role="img" aria-labelledby="title">',
    '  <title>HoldLab ace of spades and ace of hearts icon</title>',
    '  <defs>', ...definitions, '  </defs>', ...paths, '</svg>', '',
  ].join('\n');
}

function resolvePaint(fill) {
  if (fill.startsWith('#')) {
    const rgb = color(fill);
    return () => rgb;
  }

  const { type, geometry: [x1, y1, x2, y2], stops } = gradients.get(fill);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSquared = dx * dx + dy * dy;
  return (x, y) => {
    const position = type === 'linear'
      ? ((x - x1) * dx + (y - y1) * dy) / lengthSquared
      : Math.hypot(x - x1, y - y1) / x2;
    const upperIndex = stops.findIndex(stop => stop.position >= position);
    if (upperIndex < 0) return stops.at(-1).color;
    if (upperIndex === 0) return stops[0].color;
    const lower = stops[upperIndex - 1];
    const upper = stops[upperIndex];
    const weight = (position - lower.position) / (upper.position - lower.position);
    return [
      lower.color[0] + (upper.color[0] - lower.color[0]) * weight,
      lower.color[1] + (upper.color[1] - lower.color[1]) * weight,
      lower.color[2] + (upper.color[2] - lower.color[2]) * weight,
    ];
  };
}

function drawLayer(buffer, side, { fill, outlines, opacity }) {
  const scale = side / canvasSize;
  const edges = outlines.flatMap(outline => outline.map((start, index) => ({
    start, end: outline[(index + 1) % outline.length],
  })));
  const vertices = outlines.flat();
  const firstY = Math.max(0, Math.ceil(Math.min(...vertices.map(point => point.y)) * scale - 0.5));
  const lastY = Math.min(side, Math.ceil(Math.max(...vertices.map(point => point.y)) * scale - 0.5));
  const paint = resolvePaint(fill);
  const retained = 1 - opacity;

  // Intersections are paired by the even-odd rule, also used by the SVG.
  // The float buffer stores premultiplied channels so transparent edges average cleanly.
  for (let row = firstY; row < lastY; row++) {
    const y = (row + 0.5) / scale;
    const intersections = [];
    for (const { start, end } of edges) {
      if ((start.y > y) !== (end.y > y)) {
        intersections.push(start.x + (y - start.y) * (end.x - start.x) / (end.y - start.y));
      }
    }
    intersections.sort((left, right) => left - right);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const firstX = Math.max(0, Math.ceil(intersections[i] * scale - 0.5));
      const lastX = Math.min(side, Math.ceil(intersections[i + 1] * scale - 0.5));
      for (let col = firstX; col < lastX; col++) {
        const rgb = paint((col + 0.5) / scale, y);
        const offset = (row * side + col) * 4;
        buffer[offset] = rgb[0] * opacity + buffer[offset] * retained;
        buffer[offset + 1] = rgb[1] * opacity + buffer[offset + 1] * retained;
        buffer[offset + 2] = rgb[2] * opacity + buffer[offset + 2] * retained;
        buffer[offset + 3] = opacity + buffer[offset + 3] * retained;
      }
    }
  }
}

function rasterize(size) {
  const samples = size <= 64 ? 8 : 4;
  const side = size * samples;
  const buffer = new Float32Array(side * side * 4);
  for (const item of layers) drawLayer(buffer, side, item);

  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const totals = [0, 0, 0, 0];
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const source = ((y * samples + sy) * side + x * samples + sx) * 4;
          for (let channel = 0; channel < totals.length; channel++) {
            totals[channel] += buffer[source + channel];
          }
        }
      }
      const destination = (y * size + x) * 4;
      if (totals[3] > 0) {
        for (let channel = 0; channel < 3; channel++) {
          pixels[destination + channel] = Math.round(totals[channel] / totals[3]);
        }
        pixels[destination + 3] = Math.round(totals[3] * 255 / samples ** 2);
      }
    }
  }
  return pixels;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return value >>> 0;
});

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 'ascii');
  data.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

function makePng(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;

  const stride = size * 4;
  const scanlines = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * stride;
    const destination = y * (stride + 1);
    scanlines[destination] = 1; // PNG Sub filter.
    for (let x = 0; x < stride; x++) {
      const left = x < 4 ? 0 : pixels[row + x - 4];
      scanlines[destination + 1 + x] = (pixels[row + x] - left) & 255;
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeDib(size, pixels) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(header.length, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // ICO height includes both the image and the AND mask.
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);

  const bitmap = Buffer.alloc(pixels.length);
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const source = (y * size + x) * 4;
      const destination = (row * size + x) * 4;
      bitmap[destination] = pixels[source + 2];
      bitmap[destination + 1] = pixels[source + 1];
      bitmap[destination + 2] = pixels[source];
      const alpha = pixels[source + 3];
      bitmap[destination + 3] = alpha;
      if (alpha === 0) {
        mask[row * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return Buffer.concat([header, bitmap, mask]);
}

function makeIco(frames) {
  const directory = Buffer.alloc(6 + frames.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);

  let dataOffset = directory.length;
  frames.forEach(({ size, data }, index) => {
    const entry = 6 + index * 16;
    directory[entry] = size === 256 ? 0 : size;
    directory[entry + 1] = directory[entry];
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(data.length, entry + 8);
    directory.writeUInt32LE(dataOffset, entry + 12);
    dataOffset += data.length;
  });

  return Buffer.concat([directory, ...frames.map(({ data }) => data)]);
}

const png = makePng(canvasSize, rasterize(canvasSize));
const frames = frameSizes.map(size => ({
  size,
  data: size === canvasSize ? png : makeDib(size, rasterize(size)),
}));
const output = path.resolve(__dirname, '..', 'build');
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(path.join(output, 'icon.svg'), writeSvg());
fs.writeFileSync(path.join(output, 'icon.png'), png);
fs.writeFileSync(path.join(output, 'icon.ico'), makeIco(frames));
console.log(`Generated build/icon.svg, build/icon.png and build/icon.ico (${frameSizes.join(', ')} px).`);
