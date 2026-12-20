'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const loadTheme = () => import('../src/client/clubTheme.mjs');
const loadThree = () => import('../src/client/vendor/three.module.js');

test('standard games share the poker profile, and the empty room has the same accents without a rug', async () => {
  const { selectClubTheme: select } = await loadTheme();
  const poker = select('poker');
  assert.equal(poker.id, 'poker');
  assert.equal(poker.rug.pattern, 'deco');
  assert.equal(select(), poker);
  for (const game of ['poker', 'riichi', 'shanghai', 'pool']) {
    assert.equal(select(game), poker);
    assert.equal(select(game, 'night'), poker, 'other games ignore Fogbell phases');
  }
  const empty = select('empty');
  assert.equal(empty.id, 'empty');
  assert.equal(empty.lights, poker.lights);
  assert.equal(empty.materials, poker.materials);
  assert.equal(empty.rug, null);
  assert.equal(select('fogbell-night'), empty, 'a room phase cannot be set as a game type');
});

test('only public Fogbell day/night selects the phase look', async () => {
  const { selectClubTheme: select } = await loadTheme();
  const waiting = select('fogbell');
  const day = select('fogbell', 'day');
  const night = select('fogbell', 'night');
  assert.equal(waiting.id, 'fogbell-waiting');
  assert.equal(day.id, 'fogbell-day');
  assert.equal(night.id, 'fogbell-night');
  assert.equal(select('fogbell', 'vote'), day);
  assert.equal(select('fogbell', 'finished'), day);
  assert.equal(select('fogbell', { phase: 'night', role: 'imp', actions: ['secret'] }), waiting);
  assert.equal(select('fogbell', 'unrecognized'), waiting);
  for (const theme of [waiting, day, night]) assert.equal(theme.rug.pattern, 'clock');
  assert.equal(new Set([waiting, day, night].map(theme => theme.lights.sky)).size, 3);
});

test('switching light profiles leaves direct key intensity, shadow configuration and unlit play pieces alone', async () => {
  const { applyClubLighting, selectClubTheme: select } = await loadTheme();
  const T = await loadThree();
  const hemisphere = new T.HemisphereLight(0xffffff, 0x000000, 1.5);
  const key = new T.DirectionalLight(0xffffff, 1.15);
  const windowFill = new T.DirectionalLight(0xffffff, .63);
  const sign = new T.MeshBasicMaterial({ color: 0xfff9ea, toneMapped: false });
  const lightRig = { hemisphere, key, windowFill };
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  applyClubLighting(select('fogbell', 'day'), lightRig);
  const daytime = hemisphere.intensity;
  applyClubLighting(select('fogbell', 'night'), lightRig);
  assert.ok(hemisphere.intensity < daytime, 'night changes the ambient lighting');
  assert.ok(hemisphere.intensity >= 1.25, 'dark scenes keep a useful ambient light floor');
  assert.equal(windowFill.color.getHex(), select('fogbell', 'night').lights.window);
  assert.equal(key.intensity, 1.15);
  assert.equal(key.castShadow, true);
  assert.deepEqual(key.shadow.mapSize.toArray(), [1024, 1024]);
  assert.equal(sign.color.getHex(), 0xfff9ea);
  assert.equal(sign.toneMapped, false);
  applyClubLighting(select('poker'), lightRig);
  assert.equal(hemisphere.intensity, 1.5);
  assert.equal(hemisphere.color.getHex(), 0xfff0df);
  assert.equal(windowFill.intensity, .63);
});

test('the shared room swaps color and rug pixels without replacing scene, geometry or material resources', async t => {
  const { selectClubTheme: select } = await loadTheme();
  const { createRoomArt } = await import('../src/client/roomArt.js');
  const T = await loadThree();
  const prev = global.document;
  t.after(() => { global.document = prev; });
  const gradients = [];
  global.document = {
    createElement() {
      const canvas = {};
      const noOp = () => {};
      const makeGradient = () => ({ addColorStop: (_position, color) => {
        if (canvas.width === 512 && canvas.height === 384) gradients.push(color);
      } });
      const ctx = new Proxy({ createLinearGradient: makeGradient, createRadialGradient: makeGradient }, {
        get: (target, prop) => target[prop] ?? noOp
      });
      canvas.getContext = () => ctx;
      return canvas;
    },
    createElementNS() { return { addEventListener() {}, removeEventListener() {} }; }
  };
  const scene = new T.Scene();
  const art = createRoomArt(scene);
  const rug = scene.getObjectByName('Woven table rug');
  const floor = scene.getObjectByName('Marble floor');
  const { geometry, material } = rug;
  const map = material.map;
  const floorMaterial = floor.material;
  const floorMaterialVersion = floorMaterial.version;
  const roomResources = () => {
    const objects = [];
    scene.traverse(object => objects.push(object.uuid));
    return objects;
  };
  const initialObjects = roomResources();
  const poker = select('poker');
  art.setTheme(poker);
  assert.equal(gradients[0], poker.rug.center);
  let paintedRug = poker.rug;
  for (const game of ['riichi', 'shanghai', 'pool', 'empty', 'poker', 'fogbell', 'empty', 'poker']) {
    const next = select(game, 'night');
    const initialVersion = map.version;
    const repainted = next.rug != null && next.rug !== paintedRug;
    art.setTheme(next);
    assert.equal(map.version, initialVersion + Number(repainted));
    if (next.rug) assert.equal(gradients.at(-3), next.rug.center);
    assert.equal(floorMaterial.color.getHex(), next.materials.floor);
    assert.equal(floorMaterial.roughness, next.materials.floorRoughness);
    art.setTheme(next); // Gameplay packets may repeat the same phase.
    assert.equal(map.version, initialVersion + Number(repainted));
    if (repainted) paintedRug = next.rug;
  }
  assert.deepEqual(roomResources(), initialObjects);
  assert.equal(rug.geometry, geometry);
  assert.equal(rug.material, material);
  assert.equal(rug.material.map, map);
  assert.equal(floor.material, floorMaterial);
  assert.equal(floorMaterial.version, floorMaterialVersion, 'do not force shader recompilation');
});

test('elevator rows mark the current floor without displaying headcounts and retain stable destination IDs', async () => {
  const { liftKeyLayout } = await import('../src/client/roomArt.js');
  const { keys, sign } = liftKeyLayout([
    { id: 1, number: 1, label: '德州扑克', people: 2, occupied: 4, capacity: 9, seats: [{ holeCards: ['Ah', 'Kd'] }] },
    { id: 13, number: 2, label: '血染钟楼', people: 0, occupied: 8, role: 'imp' },
    { id: 20, number: 3, label: '桌球', people: '6', occupied: 2 }
  ], 13);
  assert.equal(sign, '02');
  assert.deepEqual(keys, [
    { id: 1, current: false, text: '1F   德州扑克' },
    { id: 13, current: true, text: '2F   血染钟楼 ·' },
    { id: 20, current: false, text: '3F   桌球' },
    { id: 'add', current: false, text: '＋ 新建楼层' }
  ]);
});
