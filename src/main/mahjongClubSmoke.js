'use strict';

const assert = require('node:assert/strict');
const { CLUB_GAMES, CLUB_LAYOUT } = require('../shared/protocol');

function shanghaiOpening() {
  const { createWall } = require('../games/shanghai/table');
  // Shuffle the rest of the legal deck: a sorted remainder makes nearly every
  // opening discard get called, hiding it from the six visible river tiles.
  let seed = 52;
  const wall = createWall(max => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  });
  const extract = tile => {
    const index = wall.indexOf(tile);
    assert.notEqual(index, -1, `missing fixture tile ${tile}`);
    return wall.splice(index, 1)[0];
  };
  const head = ['z5','z6','z7'].map(extract);
  const [spring, plum, five] = ['f5','f1','m5'].map(extract);
  while (head.length < 52) {
    const index = wall.findIndex(tile => tile[0] !== 'f' && tile !== 'm5');
    assert.notEqual(index, -1);
    head.push(wall.splice(index, 1)[0]);
  }
  return [...head, spring, ...wall, five, plum];
}

module.exports = async function mahjongClubSmoke({ argv, js, until, verifyControls, shot, getRoom }) {
  const shanghai = argv.includes('--shanghai');
  const game = shanghai ? 'shanghai' : 'riichi';
  const seatIndex = shanghai ? 0 : 2;
  const screenshot = label => shot(`club-${game}-${label}`);
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const key = (type, key, code) => js(`window.dispatchEvent(new KeyboardEvent(${JSON.stringify(type)},{key:${JSON.stringify(key)},code:${JSON.stringify(code)},bubbles:true,cancelable:true}));true`);
  const interact = async () => { await key('keydown', 'e', 'KeyE'); await key('keyup', 'e', 'KeyE'); };
  const click = async selector => assert.equal(await js(`(()=>{
    const e=${query(selector)};
    if(!e?.checkVisibility()||e.disabled)return false;
    e.click();return true;
  })()`), true, `cannot click ${selector}`);
  const choose = async (scope, text) => assert.equal(await js(`(()=>{
    const button=[...${query(scope)}.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});
    if(!button?.checkVisibility()||button.disabled)return false;
    button.click();return true;
  })()`), true, `cannot choose ${text} in ${scope}`);
  const walkVisible = () => js(`!document.getElementById('walk-hud').hidden && document.querySelector('#scene3d-mount canvas')?.checkVisibility()`);
  const presentation = () => js('window.HoldLab3D?.getClubPresentation()');
  const publicTray = () => js(`(()=>{
    const tray=document.getElementById('mj-self-exposed'), hand=document.getElementById('mj-hand');
    const t=tray.getBoundingClientRect(), h=hand.getBoundingClientRect();
    return {flowers:[...tray.querySelectorAll('.mj-exposed-flowers [data-tile]')].map(el=>el.dataset.tile),
      melds:[...tray.querySelectorAll('[data-meld]')].map(el=>el.dataset.meld),
      tiles:tray.querySelectorAll('.mj-mini').length,called:tray.querySelectorAll('.mj-mini.called').length,
      fits:t.width>0&&t.left>=h.right&&h.left>=0&&t.right<=innerWidth+1&&t.bottom<=innerHeight+1,
      interactive:!!tray.querySelector('button,[tabindex]')};
  })()`);
  const rendered = (revision, opponents) => js(`(()=>{
    const root=document.getElementById('mahjong-floor'), p=window.HoldLab3D?.getClubPresentation();
    const canvas=document.querySelector('#scene3d-mount canvas');
    return !root.hidden&&root.classList.contains('mj-immersive')&&getComputedStyle(root).backgroundColor==='rgba(0, 0, 0, 0)'
      &&canvas?.checkVisibility()&&canvas.width>0&&canvas.height>0&&canvas===window.__mjClubSmokeCanvas
      &&!document.querySelector('#mj-stage canvas')&&p?.seated&&p.selfVisible&&p.renderedRevision===${revision}&&p.opponentSeats.length===${opponents};
  })()`);
  const assertCloseTable = async p => {
    const canvas=await js("(()=>{const r=document.querySelector('#scene3d-mount canvas').getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height};})()");
    const t=p.tableRect;
    assert.ok(t&&t.width/canvas.width>=.75&&t.width/canvas.width<=.85,`table did not fill the close view: ${JSON.stringify({t,canvas})}`);
    assert.ok(Math.abs(t.x+t.width*.5-canvas.x-canvas.width*.5)<2,'the table is not centered on the player');
  };
  const assertSame = async (baseline, includeTable=true) => {
    const current=await presentation();
    for(const key of ['sceneUuid','roomUuid','cameraUuid',...(includeTable?['tableUuid']:[])]){
      assert.ok(baseline[key], `missing baseline ${key}`);
      assert.equal(current[key],baseline[key],`club replaced its ${key} during interaction`);
    }
    assert.equal(await js("window.__mjClubSmokeCanvas===document.querySelector('#scene3d-mount canvas')"),true,'club replaced the canvas');
    return current;
  };

  await js(`(()=>{
    const mode=document.getElementById('ai-presentation');
    mode.value='walk';mode.dispatchEvent(new Event('change'));
    document.getElementById('btn-ai-start').click();return true;
  })()`);
  await until(() => getRoom()?.social?.world(1)?.actors.size === 1, '3D practice walker missing');
  const room = getRoom(), floor = room.social.floors.get(1), walk = floor.walk;
  const walker = [...walk.actors.values()][0], uid = walker.clientUid;
  assert.equal(room.social.clubPractice, true, 'lobby did not start 3D practice');
  assert.equal(floor.game, 'empty', '3D practice did not begin in an empty room');
  assert.ok(uid);
  await until(walkVisible, '3D practice scene was not visible');
  assert.equal(await js("window.__mjClubSmokeCanvas=document.querySelector('#scene3d-mount canvas');!!window.__mjClubSmokeCanvas"),true);
  const roomBaseline=await presentation();

  // Fix travel positions only. The client still interacts with the real terminal and chair.
  const place = (actor, x, z, yaw) => {
    Object.assign(actor, { x, z, yaw, y:0, dx:0, dz:0, expires:0 });
    assert.equal(walk.blocked(actor, 0), false, `fixture position blocked at ${x},${z}`);
    walk.send();
  };
  const { terminalPoker } = CLUB_LAYOUT;
  place(walker, terminalPoker.x, terminalPoker.z - 1, 0);
  await until(() => js("document.getElementById('walk-status').textContent.includes('指定游戏')"), 'practice terminal prompt missing');
  await interact();
  await until(() => js("document.getElementById('world-panel').open"), 'E did not open the empty-floor game picker');
  await choose('#world-panel-body', CLUB_GAMES[game].label);
  await until(() => floor.game === game && floor.table, 'terminal did not install Mahjong');
  await until(() => js("!document.getElementById('world-panel').open"), 'game picker did not close');
  await until(async()=>{const p=await presentation();return p?.game===game&&p?.tableUuid;},'the original room never acquired its Mahjong table');
  const tableBaseline=await assertSame(roomBaseline,false);

  const desk = floor.table, view = () => desk.view(uid);
  if (shanghai) desk.makeWall = shanghaiOpening;
  const chair = walk.seats[seatIndex], length = Math.hypot(chair.x, chair.z);
  const scale = 1 + 1.7 / length;
  const chairYaw=Math.atan2(-chair.x,-chair.z);
  place(walker, chair.x * scale, chair.z * scale, chairYaw);
  await js(`window.HoldLab3D.setWalkYaw(${chairYaw});true`);
  assert.equal(walk.near(walker), seatIndex, 'fixture is outside the intended chair interaction');
  await until(async()=>(await presentation())?.nearSeat===seatIndex,'the legal chair has no E interaction prompt in the shared scene');
  await screenshot('chair-prompt');
  await interact();
  await until(() => desk.seats[seatIndex] === uid && view().phase === 'waiting', 'E did not seat the player');
  await until(() => rendered(view().revision, 0), 'waiting table used the wrong renderer, lost the seated player, or spawned opponents');
  await assertSame(tableBaseline);
  await until(() => js("!!document.querySelector('.mj-actions button:not(:disabled)')"), 'start action missing from waiting table');
  assert.equal(await js("document.getElementById('mj-pause').hidden && document.getElementById('mj-hand').children.length===0"), true, 'waiting table showed pause or concealed tiles');
  assert.ok(view().seats.every(s => !s.bot && s.count === 0), 'table dealt or added AI before being started');
  await verifyControls('#mj-toolbar');
  // Let the real 280 ms shared-camera move finish before its waiting capture.
  await new Promise(resolve=>setTimeout(resolve,320));
  await screenshot('waiting');
  await choose('.mj-actions', '开始牌局');

  // South/West may be offered a claim before receiving the first normal draw. Skip
  // through the actual response button, so bots and turn order remain authoritative.
  await until(async () => {
    const state = view();
    if (state.phase === 'finished') throw new Error('the initial game finished before the local draw');
    if (state.hand.length === 14 && state.drawn && state.choices.some(c => c.action === 'discard')) {
      return js("document.querySelectorAll('#mj-hand button').length===14 && !!document.querySelector('#mj-hand button.drawn:not(:disabled)')");
    }
    if (state.choices.some(c => c.action === 'skip')) {
      await js("document.querySelector('.mj-actions [data-action=skip]:not(:disabled)')?.click();true");
    }
    return false;
  }, 'no playable private 14-tile draw at the occupied chair');
  const opening = view();
  assert.equal(opening.selfSeat, seatIndex);
  assert.equal(opening.turn, seatIndex);
  assert.equal(opening.seats.filter(s => s.bot).length, 3, 'wrong practice AI count');
  assert.ok(opening.seats.every(s => !Object.hasOwn(s, 'hand')), 'a public seat exposed its private hand');
  assert.deepEqual(desk.view().hand, [], 'spectator received a private hand');
  await until(() => rendered(opening.revision, 3), 'seated club renderer did not draw the current turn and its three opponents');
  const middle=await assertSame(tableBaseline);
  await assertCloseTable(middle);
  assert.equal(middle.centerFacingSeat,seatIndex,'the middle text is not oriented toward the local end of the table');
  assert.equal(middle.centerRemaining,opening.remaining);
  assert.ok(middle.centerWinds.some(w=>w.seat===seatIndex&&w.rel===0&&w.wind===opening.seats[seatIndex].wind&&w.active),'the local wind or active-seat marker is not on the near edge of the meter');
  if (shanghai) {
    assert.deepEqual(opening.seats[seatIndex].flowers, ['f5','f1']);
    assert.deepEqual(desk.view().seats[seatIndex].flowers, ['f5','f1']);
    assert.equal(opening.hand.at(-1), 'm5');
    for (const honor of ['z5','z6','z7']) assert.ok(opening.hand.includes(honor));
    const shared=await assertSame(tableBaseline);
    assert.equal(shared.wallCount,opening.remaining,'physical wall did not lose the drawn tile and both flowers');
    assert.equal(shared.exposed.find(p=>p.seat===seatIndex)?.count,2,'flowers are missing from the occupied right edge');
    assert.equal(shared.exposed.find(p=>p.seat===seatIndex)?.rightAligned,true,'flowers are not at their owner’s right edge');
    assert.deepEqual(shared.sticks,[],'Shanghai displayed Riichi sticks');
    assert.equal(await js("document.querySelector('#mj-hand button.drawn')?.getAttribute('aria-label')==='五万'&&!document.querySelector('.sh-flowers,.mj-melds')"), true, 'private five-man or obsolete public tile layers');
    assert.deepEqual(await publicTray(),{flowers:['f5','f1'],melds:[],tiles:2,called:0,fits:true,interactive:false},'the public flowers should also sit to the right of the private hand');
  } else {
    const names = [3,0,1].map(i => ['东','南','西','北'][opening.seats[i].wind]);
    const relative = await js(`[1,2,3].map(side=>document.querySelector('#mj-seats .mj-seat[data-side="'+side+'"] b')?.textContent)`);
    assert.deepEqual(relative, names, 'HUD did not project absolute seats 3/0/1 to right/across/left from seat 2');
    assert.deepEqual((await assertSame(tableBaseline)).opponentSeats,[3,0,1],'actual club models are not right/across/left from seat 2');
  }
  const opposite=(seatIndex+2)%4;
  await until(async()=>{
    const [p,viewport]=await Promise.all([presentation(),js('[innerWidth,innerHeight]')]);
    const name=p?.nameplates?.find(item=>item.seat===opposite), seat=opening.seats[opposite];
    const r=name?.rect;
    const autoName=seat.bot&&/^AI · [东南西北]$/.test(seat.name);
    const namePieces=name?.text.split(' · ')??[];
    const hasName=autoName ? ['AI','电脑'].includes(namePieces[0]) : name?.text.includes(seat.name);
    if(!hasName||!(r?.x>=0&&r.y>=30&&r.x+r.width<=viewport[0]&&r.y+r.height<=viewport[1])||!p.selfNameRect)return false;
    if(autoName&&namePieces.some(part=>/^[东南西北]$/.test(part)))return false;
    const scoreOnName=name.text.replace(/[ ,，]/g,'').includes(String(seat.points));
    const scoreOnCenter=p.centerScores?.some(item=>item.seat===opposite&&item.points===seat.points)??false;
    if(shanghai)return scoreOnName&&!scoreOnCenter;
    return p.centerWinds?.some(item=>item.seat===opposite&&item.wind===seat.wind)
      &&(p.centerScoresVisible?scoreOnCenter&&!scoreOnName:!scoreOnCenter&&scoreOnName);
  },'the original club scene did not show the opposite nickname, wind and score exactly once');
  await screenshot('seated');
  await click('#mj-panel-toggle');
  await until(() => js("!document.getElementById('mj-match-panel').hidden&&document.querySelectorAll('#mj-match-panel li').length===4"), 'round panel did not show four active seats');
  if(shanghai)assert.equal(await js("document.getElementById('mj-match-panel').textContent.includes('春、梅')"),true,'public flowers lost their accessible names');
  await key('keydown', 'Escape', 'Escape');
  await until(() => js("document.getElementById('mj-match-panel').hidden&&document.getElementById('mj-panel-toggle').getAttribute('aria-expanded')==='false'"), 'Escape did not dismiss the round panel');
  await click('#mj-desk');
  await until(() => js("document.getElementById('world-panel').open"), 'seated settings did not open');
  await verifyControls('#world-panel', true);
  await click('#world-panel-close');
  await until(() => js("!document.getElementById('world-panel').open"), 'seated settings did not close');

  const current = view();
  const index = current.choices.find(c => c.action === 'discard' && c.index === 13)?.index;
  assert.equal(index, 13, 'drawn tile is not discardable');
  const drawn = `#mj-hand button:nth-child(${index + 1})`;
  const before = current.seats[seatIndex].riverSlots.length;
  await click(drawn);
  assert.equal(desk.revision, current.revision, 'first tile click reached the server as a discard');
  assert.equal(await js(`${query(drawn)}.getAttribute('aria-pressed')==='true'`), true, 'first tile click did not select');
  await click(drawn);
  let discarded;
  await until(() => {
    const slots = view().seats[seatIndex].riverSlots;
    if (slots.length <= before) return false;
    if (shanghai) {
      const last = desk.game.discard;
      discarded = slots[before] ?? (last?.seat === seatIndex && last.slot === before ? last.tile : null);
    } else {
      // A Riichi discard keeps its tsumogiri `_` suffix, and the authoritative
      // river retains the original tile even when a call empties the public slot.
      discarded = desk.game.model.he[desk.windFor(seatIndex)]._pai[before];
    }
    return true;
  }, 'second tile click never discarded');
  assert.equal(discarded?.slice(0,2), current.hand[index], 'discarded a different tile');
  await until(() => js("!document.getElementById('mahjong-floor').hidden&&document.querySelectorAll('#mj-hand button').length<14"), 'client did not show the updated hand');
  const midgameDeadline = performance.now() + 18000;
  let midgame = false;
  const publicDiscards = state => state.seats.reduce((count,s) => count + s.river.length, 0);
  do {
    const state = view();
    if (state.phase !== 'playing' || state.settling) throw new Error('practice ended before its midgame capture');
    if (publicDiscards(state) >= 6 && await rendered(state.revision, 3)) { midgame = true; break; }
    const selection = state.choices.filter(c => c.action === 'discard').at(-1);
    if (selection || state.choices.some(c => c.action === 'skip')) {
      await js(`(()=>{
        if(window.HoldLab3D?.getClubPresentation()?.renderedRevision!==${state.revision})return true;
        const skip=document.querySelector('.mj-actions [data-action=skip]:not(:disabled)');
        if(skip){skip.click();return true;}
        const tile=document.querySelector('#mj-hand button:nth-child(${(selection?.index ?? -1) + 1}):not(:disabled)');
        if(tile){tile.click();tile.click();}return true;
      })()`);
    }
    await new Promise(resolve => setTimeout(resolve, 75));
  } while (performance.now() < midgameDeadline);
  if (!midgame) {
    const state = view();
    const stage = await presentation();
    throw new Error(`six actual discards did not render in the midgame: ${JSON.stringify({publicDiscards:publicDiscards(state), turn:state.turn, revision:state.revision, actions:state.choices.map(c=>c.action), stage})}`);
  }
  assert.equal((await presentation()).riverScale,1,'normal river tiles must remain full size');
  await screenshot('midgame');

  const roundId = desk.roundId;
  await click('#btn-poker-floor');
  await until(() => js("document.getElementById('mj-end-confirm').open&&document.getElementById('mj-confirm-title').textContent.includes('暂停并离座')"), 'leaving active chair skipped confirmation');
  await click('#mj-confirm-apply');
  await until(() => desk.paused && [...walk.actors.values()].some(a => a.clientUid === uid), 'pause and stand did not return to the club');
  assert.equal(desk.seats[seatIndex], uid, 'stand lost the reserved seat');
  const returned = [...walk.actors.values()].find(a => a.clientUid === uid);
  assert.equal(walk.blocked(returned, 0), false, 'standing exit point is blocked');
  assert.equal(walk.near(returned), seatIndex, 'standing exit is not near the reserved chair');
  await until(walkVisible, 'standing did not return to the club scene');
  await until(async()=>{const p=await presentation();return !p?.seated&&p?.opponentSeats.length===3;},'the walking club scene lost its seated opponents');
  await assertSame(tableBaseline);
  await screenshot('paused-away');
  await until(async()=>{const p=await presentation();return p?.nearReturnSeat===seatIndex||p?.nearSeat===seatIndex;},'reserved chair is not available from the standing scene');
  await interact();
  await until(() => rendered(view().revision, 3), 'E did not return to the same rendered club table');
  await assertSame(tableBaseline);
  assert.equal(desk.roundId, roundId, 'returning to the chair started a new game');
  assert.equal(view().selfSeat, seatIndex);
  assert.equal(desk.paused, true, 'returning to the chair resumed without consent');
  await until(() => js("document.getElementById('mj-pause').checkVisibility()&&document.getElementById('mj-pause').textContent.includes('继续')"), 'resume control missing after returning');
  await click('#mj-pause');
  await until(() => !desk.paused && view().phase === 'playing', 'resuming the same round failed');

  // Stage a legal public discard and submit the offered Pon through the real HUD.
  const {Shoupai}=require('@kobalab/majiang-core');
  const from=(seatIndex+3)%4;
  const callerHand=Shoupai.fromString('m146p155s147z1234');
  const discardHand=Shoupai.fromString('m247p258s147z1234p5');
  const filler=()=>Shoupai.fromString('m147p147s147z1234');
  clearTimeout(desk.timer);desk.timer=null;
  if(shanghai){
    const g=desk.game;
    g.hands=Array.from({length:4},filler);g.turn=from;g.hands[seatIndex]=callerHand;g.hands[from]=discardHand;
    g.knock.fill(false);g.passed.fill(false);g.lockedWin.fill(false);
    desk.applyDiscard({action:'discard',dapai:'p5_'});
  }else{
    const g=desk.game;
    g.model.shoupai=Array.from({length:4},filler);g.model.lunban=desk.windFor(from);
    g.model.shoupai[desk.windFor(seatIndex)]=callerHand;g.model.shoupai[g.model.lunban]=discardHand;
    g.dapai('p5_');
  }
  const pon=view().choices.find(choice=>choice.action==='pon');
  assert.ok(pon,'fixture did not produce a legal Pon');
  await until(()=>js("!!document.querySelector('.mj-actions [data-action=pon]:not(:disabled)')"),'the claim button did not arrive');
  await click('.mj-actions [data-action=pon]');
  await until(async()=>view().seats[seatIndex].melds.includes(pon.meld)&&await rendered(view().revision,3),'the same club table did not render the confirmed claim');
  const called=await assertSame(tableBaseline), calledView=view();
  const flowers=calledView.seats[seatIndex].flowers??[];
  assert.equal(called.exposedScale,1,'the claimed tiles must match the river tile size');
  assert.equal(called.exposed.find(row=>row.seat===seatIndex)?.count,3+flowers.length);
  assert.deepEqual(await publicTray(),{flowers,melds:[pon.meld],tiles:3+flowers.length,called:1,fits:true,interactive:false},'the confirmed public Pon did not match the private-hand tray and shared table');
  await screenshot('public-tray');

  // Keep authority, scoring, and UI submission live. Only supply a known legal
  // draw window here so the table animation is covered in a bounded smoke run.
  const winning=Shoupai.fromString('m123456p123s123z11');
  clearTimeout(desk.timer);desk.timer=null;
  if(shanghai){
    const g=desk.game;
    g.turn=seatIndex;g.hands[seatIndex]=winning;g.knock[seatIndex]=true;g.lockedWin[seatIndex]=false;
    desk.openWindow('draw');
  }else{
    const g=desk.game,wind=desk.windFor(seatIndex);
    g.model.lunban=wind;g.model.shoupai[wind]=winning;g._status='zimo';g._reply=[{},{},{},{}];
    desk.event('zimo');
  }
  await until(()=>js("!!document.querySelector('.mj-actions [data-action=tsumo]:not(:disabled)')"),'fixed legal self-draw did not reach the active club UI');
  await click('.mj-actions [data-action=tsumo]');
  await until(()=>view().settling&&view().result.some(result=>result.winner===seatIndex),'authoritative self-draw was not settled');
  const winner=view().result.find(result=>result.winner===seatIndex);
  assert.equal(winner.winTile,'z1');assert.equal(winner.hand.length,13);
  const reduce=await js("matchMedia('(prefers-reduced-motion: reduce)').matches");
  if(!reduce){
    await until(async()=>{
      const [p,closed]=await Promise.all([presentation(),js("!document.getElementById('mj-settlement').open")]);
      const w=p?.winners?.find(row=>row.seat===seatIndex);
      return closed&&w?.tileRaised&&w.progress<1;
    },'the public win dialog opened before the table showed the raised winning tile');
  }
  await until(async()=>{
    const p=await presentation();
    return p?.winners?.length===1&&p.winners[0].seat===seatIndex&&p.winners[0].count===14&&p.winners[0].tileRaised;
  },'only the winner’s 14 public tiles and highlighted last tile must appear on the shared table');
  await assertSame(tableBaseline);
  await until(()=>js("document.querySelectorAll('#mj-settlement[open] .mj-win-hand .mj-mini').length===14&&document.querySelectorAll('#mj-settlement .mj-win-hand .winning').length===1"),'winner dialog did not open with a single highlighted tile');
  await screenshot('settlement');
  await choose('#mj-settlement','知道了');
  await until(async()=>{
    const [p,closed]=await Promise.all([presentation(),js("!document.getElementById('mj-settlement').open")]);
    return closed&&p?.winners?.some(item=>item.seat===seatIndex&&item.tileRaised);
  },'closing the score dialog did not leave the raised winning tile on the same table');
  await screenshot('win-table');
  process.stdout.write(`MAHJONG_CLUB_OK ${game} seat=${seatIndex} opponents=3\n`);
};
