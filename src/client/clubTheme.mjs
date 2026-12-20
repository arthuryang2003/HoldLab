// Room accents only: gameplay meshes, signs, and renderer exposure keep their own materials.
function define(id, lights, materials, rug = null) {
  const [sky, ground, ambient, key, window, windowWeight] = lights;
  const [wall, panel, floor, trim, fixture, floorRoughness] = materials;
  return Object.freeze({ id,
    lights: Object.freeze({ sky, ground, ambient, key, window, windowWeight }),
    materials: Object.freeze({ wall, panel, floor, trim, fixture, floorRoughness }),
    rug: rug && Object.freeze(rug)
  });
}

const poker = define('poker', [0xfff0df, 0x57404e, 1.50, 0xffe5c9, 0xb3c8ff, .63],
  [0x76574b, 0x62453c, 0xdfd0c2, 0xbd8b51, 0xffd6a0, .34],
  { center: '#36252f', middle: '#251823', edge: '#130e17', border: '#d9b476', pattern: 'deco' });
const empty = Object.freeze({ ...poker, id: 'empty', rug: null });
const fogWaiting = define('fogbell-waiting', [0xffebd9, 0x4e4053, 1.42, 0xffe7d2, 0xb0bdff, .57],
  [0x635164, 0x513d52, 0xc5b8cc, 0xb69a68, 0xffd4a7, .55],
  { center: '#523c54', middle: '#352a42', edge: '#20192b', border: '#c4a276', pattern: 'clock' });
const fogDay = define('fogbell-day', [0xfff1d9, 0x5e4c45, 1.61, 0xffecd1, 0xffd9a1, .73],
  [0x80614d, 0x684736, 0xf0d6af, 0xc6a16c, 0xffdb9c, .51],
  { center: '#614738', middle: '#443229', edge: '#2b1d23', border: '#e2b875', pattern: 'clock' });
const fogNight = define('fogbell-night', [0xdce8ff, 0x343857, 1.28, 0xfff1e4, 0x98b3ff, .59],
  [0x3b4769, 0x354160, 0x94a5ca, 0x838cb9, 0xaecbff, .58],
  { center: '#34466c', middle: '#283551', edge: '#151e34', border: '#93a8d0', pattern: 'clock' });

const pokerStyleGames = new Set(['poker', 'riichi', 'shanghai', 'pool']);

export function selectClubTheme(game, publicPhase) {
  if (game === 'fogbell') {
    if (publicPhase === 'night') return fogNight;
    if (publicPhase === 'day' || publicPhase === 'vote' || publicPhase === 'finished') return fogDay;
    return fogWaiting;
  }
  return game == null || pokerStyleGames.has(game) ? poker : empty;
}

export function applyClubLighting(theme, { hemisphere, key, windowFill }) {
  const light = theme.lights;
  hemisphere.color.setHex(light.sky);
  hemisphere.groundColor.setHex(light.ground);
  hemisphere.intensity = light.ambient;
  // The key intensity is deliberately kept at the poker baseline, including during Fogbell night.
  key.color.setHex(light.key);
  windowFill.color.setHex(light.window);
  windowFill.intensity = light.windowWeight;
}

export function paintClubRug(ctx, width, height, rug) {
  if (!rug) return;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(width / 1024, height / 768);
  const wash = ctx.createRadialGradient(0, 0, 40, 0, 0, 525);
  wash.addColorStop(0, rug.center);
  wash.addColorStop(.64, rug.middle);
  wash.addColorStop(1, rug.edge);
  ctx.fillStyle = wash;
  ctx.fillRect(-512, -384, 1024, 768);

  // Coarse enough to survive texture mipmaps on low settings.
  ctx.fillStyle = '#fff0d509';
  for (let y = -384; y < 384; y += 4) ctx.fillRect(-512, y, 1024, 1.6);
  ctx.fillStyle = '#0c09151b';
  for (let x = -512; x < 512; x += 5) ctx.fillRect(x, -384, 1.8, 768);
  ctx.strokeStyle = rug.border;
  ctx.fillStyle = rug.border;
  const ring = (rx, ry, alpha, weight) => {
    ctx.globalAlpha = alpha;
    ctx.lineWidth = weight;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  };
  ring(469, 345, .78, 6);
  ring(450, 330, .47, 3);
  ring(404, 285, .34, 3);

  ctx.globalAlpha = .53;
  ctx.lineWidth = 3;
  for (let i = 0; i < 32; i++) {
    const a = i * Math.PI / 16;
    const x = Math.cos(a) * 428;
    const y = Math.sin(a) * 307;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(y, x) + Math.PI / 2);
    if (rug.pattern === 'clock') {
      const size = i % 4 === 0 ? 7 : 2;
      ctx.fillRect(-size / 2, -size, size, size * 2);
    } else if (i % 2 === 0) {
      ctx.beginPath(); ctx.moveTo(-11, 8); ctx.lineTo(0, -7); ctx.lineTo(11, 8); ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}
