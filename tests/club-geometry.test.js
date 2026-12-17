'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CLUB_LAYOUT } = require('../src/shared/protocol');
const { WalkRoom } = require('../src/server/walk');

function makeWalkers(count = 2) {
  const sockets = Array.from({ length: count }, (_, bufferedAmount) => ({ bufferedAmount }));
  const frames = new Map();
  const holders = new Set();
  const available = new Set([0, 1]);
  const room = {
    config: { maxSeats: 0 }, players: new Map(),
    spectators: new Map(sockets.map((ws, i) => [ws, { clientUid: `walker-${i}`, nickname: `玩家 ${i}`, walk: true }])),
    _send: (ws, frame) => frames.set(ws, frame),
    hasPoolCue: uid => holders.has(uid), poolCueSlots: () => [...available]
  };
  const walk = new WalkRoom(room, { floor: 12 });
  walk.sync();
  return { walk, sockets, frames, available, holders };
}

test('an empty club starts walkers safely without seats', () => {
  const { walk, sockets, frames } = makeWalkers(1);
  try {
    assert.deepEqual(walk.seats, []);
    assert.deepEqual(frames.get(sockets[0]).players.map(({ x, z }) => ({ x, z })), [{ x: 0, z: 8.4 }]);
    assert.equal(frames.get(sockets[0]).nearSeat, null);
    assert.equal(walk.blocked({ x: 0, z: 0 }, 0), false);
  } finally { walk.stop(); }
});

test('pool rails use the enlarged rectangle with no invisible chairs at the long or short sides', async () => {
  const { HALF_X, HALF_Z, RAIL_Y, POOL_SCALE, walkBlocked } = await import('../src/games/pool/client/geometry.mjs');
  const { walk } = makeWalkers(0);
  try {
    walk.reconfigureSeats(2, false, true);
    const { halfWidth, halfDepth, railHeight, scale } = CLUB_LAYOUT.poolTable;
    assert.deepEqual([halfWidth, halfDepth, railHeight, scale], [4.39, 2.35, 1.16, 3.15]);
    assert.deepEqual([HALF_X, HALF_Z, RAIL_Y, POOL_SCALE], [halfWidth, halfDepth, railHeight, scale]);
    assert.deepEqual(walk.seats, []);
    assert.equal(walk.furniture.length, 1, 'only the settings terminal uses a circular furniture obstacle');
    assert.equal(walk.tableDistance({ x: halfWidth, z: halfDepth }), 1);
    for (const sign of [-1, 1]) {
      assert.equal(walk.surfaceHeight({ x: sign * halfWidth, z: 0 }), railHeight);
      assert.equal(walk.surfaceHeight({ x: 0, z: sign * halfDepth }), railHeight);
      assert.equal(walk.surfaceHeight({ x: 0, z: sign * (halfDepth + .01) }), 0);
      assert.equal(walk.blocked({ x: sign * (halfWidth + .44), z: 0 }, 0), true);
      assert.equal(walk.blocked({ x: 0, z: sign * (halfDepth + .44) }, 0), true);
      assert.equal(walk.blocked({ x: sign * (halfWidth + .46), z: 0 }, 0), false);
      assert.equal(walk.blocked({ x: 0, z: sign * (halfDepth + .46) }, 0), false);
    }
    const rack=CLUB_LAYOUT.poolCueRack;
    for (const [x,z] of [[halfWidth+.44,0],[halfWidth+.46,0],[0,halfDepth+.44],[0,halfDepth+.46],[rack.x,rack.z],[rack.x+rack.halfWidth+.46,rack.z],[9,4]]) {
      assert.equal(walk.blocked({x,z},0), walkBlocked(x,z), `shared collision at ${x},${z}`);
    }
    const p = { x: 0, z: halfDepth + .50, y: 0 };
    walk.move(p, .22, -.22);
    assert.deepEqual(p, { x: .22, z: halfDepth + .50, y: 0 }, 'walkers slide parallel to the rail');
  } finally { walk.stop(); }
});

test('near-cue checks are separate from chair prompts, leaving the second cue available', () => {
  const { walk, sockets, frames, available, holders } = makeWalkers(2);
  try {
    walk.reconfigureSeats(2, false, true);
    const [a, b] = sockets, p = walk.actors.get(a), q = walk.actors.get(b);
    const { x, spacing, z } = CLUB_LAYOUT.poolCueRack;
    assert.deepEqual([x,z],[-9,4]);
    assert.equal(walk.blocked({ x, z }, 0), true);
    assert.equal(walk.blocked({ x:9, z }, 0), false,'the old opposite baseball stand has no pool collision');
    assert.equal(walk.nearPoolCue(a), null, 'not from the room entrance');
    Object.assign(p, { x: x-spacing, z: z + .86 });
    Object.assign(q, { x: x+spacing, z: z - .86 });
    assert.equal(walk.nearPoolCue(a), 0);
    assert.equal(walk.near(p), 0, 'legacy callers can still obtain the internal slot');
    assert.equal(walk.nearPoolCue(b), 1);
    available.delete(0);
    holders.add(p.clientUid);
    walk.send();
    assert.equal(walk.nearPoolCue(a), null, 'one cue per walker');
    assert.equal(walk.nearPoolCue(b), 1, 'first pickup does not consume both cues');
    assert.deepEqual(frames.get(a).poolCues, [1]);
    assert.equal(frames.get(a).nearPoolCue, false);
    assert.equal(frames.get(b).nearPoolCue, true);
    assert.equal(frames.get(b).nearSeat, null);
    assert.equal(frames.get(b).players.find(other => other.clientUid === p.clientUid).poolCue, true);
    q.airborne = true;
    assert.equal(walk.nearPoolCue(b), null, 'airborne pickup is forbidden');
    q.airborne = false;
    available.clear();
    assert.equal(walk.nearPoolCue(b), null);
  } finally { walk.stop(); }
});

test('elevator text compacts display numbers, but its active keys retain stable destination IDs', async () => {
  const { liftKeyLayout } = await import('../src/client/roomArt.js');
  const floors = [{ id: 1, number: 1, label: '德州' }, { id: 4, number: 2, label: '上海麻将' },
    { id: 18, number: 3, label: '桌球' }];
  const layout = liftKeyLayout(floors, 4);
  assert.equal(layout.sign, '02');
  assert.deepEqual(layout.keys.map(key => key.id), [1, 4, 18, 'add']);
  assert.equal(layout.keys[1].current, true);
  assert.equal(layout.keys[1].text, '2F   上海麻将 · 当前');
  assert.equal(layout.keys[2].text, '3F   桌球');
  assert.equal(liftKeyLayout([{ id: 5, label: '日麻' }], 5).keys[0].text, '5F   日麻 · 当前');
  assert.equal(liftKeyLayout(floors, 4, 7).sign, '07');
  const full = liftKeyLayout(Array.from({ length: 8 }, (_, i) => ({ id: i * 3 + 5, number: i + 1 })), 5);
  assert.equal(full.keys.length, 8);
  assert.equal(full.keys.at(-1).id, 26);
});


test('the shared Mahjong scene keeps four absolute positions and only projects public seated identity', async () => {
  const { projectAbsoluteClubSeats } = await import('../src/client/scene3d.js');
  const seats = [
    { uid: 'opposite', avatar: 'lion', name: '对面', wind: 1, points: 25000 },
    { bot: true, avatar: 'unknown', name: '左家电脑' },
    { uid: 'me', avatar: 'shiba', name: '本人' },
    { uid: 'right', avatar: 'fox', name: '右家' }
  ];
  const projected = projectAbsoluteClubSeats({ selfSeat: 2, hand: ['m5'], choices: [{index: 0}], seats });
  assert.deepEqual(projected.poses.map(s => [s.index,s.name]),[[0,'对面'],[1,'左家电脑'],[2,'本人'],[3,'右家']]);
  assert.equal(projected.poses[1].avatar,'shark');
  assert.deepEqual([...projected.taken].sort(), ['me','opposite','right']);
  assert.equal(JSON.stringify(projected).includes('m5'),false);
  assert.deepEqual(projectAbsoluteClubSeats({selfSeat:-1,seats}).poses,projected.poses,'looking at the same room does not re-seat the characters');
  assert.deepEqual(projectAbsoluteClubSeats({seats:[{avatar:'rabbit'},{...seats[1],away:true},seats[2],seats[2]]}).poses.map(s=>s.index),[2]);
});

test('shared Mahjong seated models reuse their absolute objects across nickname and voice updates', async t => {
  const { createSeatedAnimalSet, formatClubSeatName } = await import('../src/client/scene3d.js');
  const { Scene, Vector3 } = await import('../src/client/vendor/three.module.js');
  const previousDocument=global.document, previousProtocol=global.HoldLabProtocol;
  t.after(()=>{global.document=previousDocument;global.HoldLabProtocol=previousProtocol;});
  const printed=[];
  const gradient={addColorStop(){}};
  global.HoldLabProtocol=require('../src/shared/protocol');
  // Exercise actual Three.js scene objects in Node; textures may record text but never need a GPU.
  global.document={
    createElement(){
      const canvas={};
      const ctx=new Proxy({canvas,createLinearGradient:()=>gradient,createRadialGradient:()=>gradient,
        fillText:(text,...args)=>printed.push({text,args,font:ctx.font,width:canvas.width,height:canvas.height}),
        measureText:text=>({width:String(text).length*16})}, {
        get:(obj,key)=>key in obj?obj[key]:(()=>{})
      });
      canvas.getContext=()=>ctx;
      return canvas;
    },
    createElementNS(){return {addEventListener(){},removeEventListener(){}};}
  };
  const scene=new Scene(), shown=createSeatedAnimalSet();
  scene.add(shown.root);
  shown.set(0,'rabbit','旧名 · 东 · 25,000');
  shown.set(2,'shiba','本人 · 西 · 25,000');
  const original=shown.get(0);
  const originalPos=original.root.getWorldPosition(new Vector3());
  assert.equal(original.root.scale.x,.9);
  const other=shown.get(2);
  shown.animateHits(new Map([[0,1260]]),1000);
  assert.ok(original.reactionPivot.rotation.x<-.28);
  assert.ok(original.reactionPivot.position.y>0);
  assert.equal(other.reactionPivot.rotation.x,0);
  assert.equal(other.reactionPivot.position.y,0);
  shown.animateHits(new Map([[0,1260]]),1261);
  assert.equal(Math.abs(original.reactionPivot.rotation.x),0);
  assert.equal(original.reactionPivot.position.y,0);
  assert.deepEqual(original.root.getWorldPosition(new Vector3()),originalPos);
  const label=formatClubSeatName({name:'松风',wind:0,points:24000},true);
  shown.set(0,'rabbit',label,'#a6ffca');
  assert.equal(shown.get(0),original);
  assert.equal(shown.get(0).root.getWorldPosition(new Vector3()).distanceTo(originalPos),0);
  assert.equal(shown.get(2).root.position.z,-3.82);
  assert.equal(shown.get(0).root.position.z,3.82);
  assert.equal(formatClubSeatName({name:'AI · 东',bot:true,wind:0,points:25000},false,{showPoints:false,showWind:false}),'AI');
  assert.equal(formatClubSeatName({name:'东风',wind:0,points:25000},false,{showPoints:false,showWind:false}),'东风');
  assert.ok(printed.some(row=>row.text==='旧名 · 东 · 25,000')&&printed.some(row=>row.text==='◖ 松风 · 东 · 24,000'));
  shown.set(0,'rabbit','很长的真实玩家名一二三四五六七八 · 东 · 24,000');
  assert.equal(shown.get(0),original);
  const {ctx,sprite}=shown.get(0).label;
  assert.ok(Math.abs(sprite.scale.x/sprite.scale.y-ctx.canvas.width/ctx.canvas.height)<1e-10);
  assert.ok(printed.every(row=>row.args.length===2&&row.font.startsWith('600 44px')),'draws natural glyphs without a maxWidth squeeze');
  shown.set(0,null);
  assert.deepEqual(shown.visibleIndices(),[2]);
  shown.close();
  assert.equal(scene.children.length,0);
});
