const faces = new Map();
const charcoal = '#172b2b';
const jade = '#12654e';
const vermilion = '#b52430';
const navy = '#264e69';
const circle = Math.PI * 2;
const numbers = '一二三四五六七八九';
const honor = '東南西北白發中';
const shanghaiHonor = '東南西北中發白';
const flowers = '梅兰竹菊春夏秋冬';
const faceInks=Object.freeze({charcoal, jade, vermilion, navy});

export const winds = '东南西北';
export function tileName(code, game) {
  const [suit, digit] = code, rank = Number(digit);
  if (suit === 'f') return flowers[rank - 1];
  if (suit === 'z') return (game === 'shanghai' ? '东南西北中发白' : '东南西北白发中')[rank - 1];
  return (rank ? numbers[rank - 1] : '赤五') + ({m: '万', p: '筒', s: '索'}[suit] || '');
}

// Coordinates are centered on the tile, expressed in units of the row spacing.
const pipLayout = [
  [],
  [[0, 0]],
  [[-.72, -1], [.72, 1]],
  [[-.92, -1.25], [0, 0], [.92, 1.25]],
  [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  [[-1, -1.4], [1, -1.4], [0, 0], [-1, 1.4], [1, 1.4]],
  [[-1, -1.5], [1, -1.5], [-1, 0], [1, 0], [-1, 1.5], [1, 1.5]],
  [[-1, -1.85], [0, -1.21], [1, -.57], [-.77, .60], [.77, .60], [-.77, 1.77], [.77, 1.77]],
  [[-1, -1.8], [1, -1.8], [-1, -.6], [1, -.6], [-1, .6], [1, .6], [-1, 1.8], [1, 1.8]],
  Array.from({ length: 9 }, (_, i) => [i % 3 - 1, (Math.floor(i / 3) - 1) * 1.6]),
];

function disk(ctx, x, y, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, circle);
  ctx.fill();
}

function ring(ctx, x, y, radius, width, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, circle);
  ctx.stroke();
}

function engravedText(ctx, text, y, size, color) {
  ctx.font = `bold ${size}px KaiTi, "Yu Mincho", "Microsoft YaHei", serif`;
  const metrics = ctx.measureText(text);
  const baseline = y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * .016;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.strokeText(text, 96, baseline);
  ctx.fillText(text, 96, baseline);
}

function drawCoin(ctx, x, y, radius, color) {
  ring(ctx, x, y, radius * .94, radius * .19, color);
  ring(ctx, x, y, radius * .70, radius * .075, color);
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0, radius * .55, radius * .12, radius * .20, 0, 0, circle);
    ctx.fill();
    ctx.restore();
  }
  ring(ctx, x, y, radius * .34, radius * .08, color);
  disk(ctx, x, y, radius * .22, color);
}

function drawBamboo(ctx, x, y, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(-4, -29);
  ctx.quadraticCurveTo(4, -1, -4, 29);
  ctx.moveTo(5, -28);
  ctx.quadraticCurveTo(11, 1, 4, 27);
  ctx.stroke();
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-9, -13);
  ctx.quadraticCurveTo(0, -19, 12, -12);
  ctx.moveTo(-9, 9);
  ctx.quadraticCurveTo(1, 15, 11, 8);
  ctx.stroke();
  ctx.strokeStyle = '#fffbec80';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(2, -23);
  ctx.quadraticCurveTo(7, 2, 1, 23);
  ctx.stroke();
  ctx.restore();
}

function paintedShape(ctx, color, path) {
  ctx.beginPath();
  path(ctx);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawSparrow(ctx,{jade,navy,vermilion,charcoal}) {
  ctx.strokeStyle = jade;
  ctx.lineCap = 'round';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(30, 203);
  ctx.quadraticCurveTo(77, 188, 156, 190);
  ctx.moveTo(98, 194);
  ctx.lineTo(126, 209);
  ctx.stroke();
  paintedShape(ctx, jade, p => {
    p.moveTo(39, 151);
    p.quadraticCurveTo(56, 145, 68, 124);
    p.bezierCurveTo(85, 92, 101, 92, 121, 94);
    p.bezierCurveTo(115, 73, 130, 58, 149, 68);
    p.bezierCurveTo(175, 83, 149, 102, 146, 120);
    p.bezierCurveTo(139, 154, 108, 173, 78, 161);
    p.lineTo(43, 180);
    p.lineTo(53, 158);
  });
  paintedShape(ctx, navy, p => {
    p.moveTo(63, 147);
    p.bezierCurveTo(71, 124, 97, 107, 123, 113);
    p.bezierCurveTo(106, 132, 84, 143, 63, 147);
  });
  paintedShape(ctx, '#68a58a', p => {
    p.moveTo(69, 142);
    p.quadraticCurveTo(91, 115, 114, 116);
    p.quadraticCurveTo(97, 132, 69, 142);
  });
  paintedShape(ctx, vermilion, p => {
    p.moveTo(152, 83);
    p.lineTo(175, 89);
    p.lineTo(150, 98);
  });
  disk(ctx, 142, 79, 6, '#fff9e2');
  disk(ctx, 143, 79, 3, charcoal);
  ctx.strokeStyle = vermilion;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(97, 157);
  ctx.lineTo(96, 188);
  ctx.lineTo(108, 188);
  ctx.moveTo(112, 154);
  ctx.lineTo(113, 185);
  ctx.lineTo(123, 183);
  ctx.stroke();
}

export function tileArt(tile,game,{supersample=false}={}) {
  const shanghai=game==='shanghai';
  const key=`${supersample?'2x:':''}${shanghai&&tile[0]==='z'?'shanghai:':''}${tile}`;
  if(faces.has(key))return faces.get(key);
  const canvas=document.createElement('canvas');
  const resolution=supersample?2:1;
  canvas.width=192*resolution;
  canvas.height=256*resolution;
  const ctx=canvas.getContext('2d');
  if(supersample)ctx.scale(resolution,resolution);
  const suit = tile[0];
  const red = tile[1] === '0';
  const rank = Number(tile[1]) || 5;

  if (suit === 'm') {
    engravedText(ctx,numbers[rank-1],73,105,red?vermilion:charcoal);
    engravedText(ctx,'萬',179,95,vermilion);
  } else if (suit === 'f') {
    // Flowers are individually identifiable public tiles, independent of hand art.
    for (let petal = 0; petal < 5; petal++) {
      const angle = petal * circle / 5;
      disk(ctx, 96 + Math.sin(angle) * 21, 70 - Math.cos(angle) * 21, 13, rank <= 4 ? '#b8437a' : vermilion);
    }
    disk(ctx, 96, 70, 9, '#d7a651');
    engravedText(ctx,flowers[rank-1],167,96,jade);
  } else if (suit === 'z' && rank === (shanghai ? 7 : 5)) {
    ctx.strokeStyle = navy;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.roundRect(37, 47, 118, 162, 9);
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.strokeRect(48, 58, 96, 140);
  } else if (suit === 'z') {
    engravedText(ctx,(shanghai?shanghaiHonor:honor)[rank-1],128,136,
      rank===(shanghai?5:7)?vermilion:rank===6?jade:charcoal);
  } else if (suit === 's' && rank === 1) {
    drawSparrow(ctx,faceInks);
  } else {
    for (const [column, row] of pipLayout[rank] ?? []) {
      const accent = (rank === 3 || rank === 5) && row === 0 && column === 0;
      const color = red || accent || (rank === 7 && row < 0) ? vermilion : row < 0 ? navy : jade;
      const x = 96 + column * (rank === 9 ? 50 : 45);
      const y = 128 + row * 45;
      if (suit === 'p') {
        const radius = rank === 1 ? 64 : rank === 2 ? 36 : rank <= 5 ? 25 : rank <= 7 ? 23 : 20;
        drawCoin(ctx,x,y,radius,color);
      } else {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(rank >= 7 ? 1.24 : 1.54, rank === 8 ? .72 : rank >= 6 ? .85 : 1.06);
        if (rank === 8) ctx.rotate((row > 0 ? 1 : -1) * Math.sign(column) * (Math.abs(row) > 1 ? .32 : -.46));
        drawBamboo(ctx,0,0,color);
        ctx.restore();
      }
    }
  }

  faces.set(key, canvas);
  return canvas;
}
