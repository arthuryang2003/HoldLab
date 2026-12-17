'use strict';

// Run with the project Electron binary, not node --test. Both renderers get
// the same fixed public/private projections; actual room entry is tested separately.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const config = {ai:3,red:true,open:true,clock:'standard',length:'east',startPoints:25000,targetPoints:30000};
const occupied = (shanghai, i, riverSlots, extra={}) => ({
  uid:i===0?'east':i===1?'south':null, wind:i, bot:i>=2,
  avatar:['bear','fox','rabbit','shiba'][i], name:i===0?'东家':i===1?'小南':'电脑',
  points:shanghai?100:[25000,26700,21500,26800][i], count:i===0?14:13,
  riverSlots, river:riverSlots.filter(Boolean), riichi:false, flowers:[], melds:[], ...extra
});
const emptySeat = (shanghai, wind) => ({
  uid:null, wind, bot:false, avatar:null, name:'空位', points:shanghai?100:25000,
  count:0, river:[], riverSlots:[], melds:[], riichi:false, flowers:[]
});
const state = { phase:'playing', paused:false, config, roundId:1, revision:2, handNumber:1,
  honba:0, riichiSticks:1, ranking:null, settling:false, selfSeat:0, turn:0, remaining:48,
  dora:['m4','z4','z7'], hand:['m1','m2','m3','m4','m0','m5','m6','p1','p2','s1','s2','s3','z1','z2'],
  waits:['z1'], clock:{baseMs:5000,reserveMs:20000}, drawn:true, result:[], lastDiscard:{seat:3,slot:6},
  canStart:true, canManage:true, seats:[
    occupied(false,0,['m3','p3','z7','s6','p8','m7','s4']),
    occupied(false,1,['p2','m4','z6','m8*','s1','m5',null,'p7'],{count:10,riichi:true,melds:['z555-']}),
    occupied(false,2,['s3','m3','p8','z1','s9','p9','s7']),
    occupied(false,3,['z3','s7','m7','m9','p4','p6','m2'])
  ]
};
state.choices=[...state.hand.map((_,index)=>({action:'discard',index})),{action:'riichi',index:13,waits:['z1']}];
const waiting = {...state, phase:'waiting', revision:1, canStart:true, turn:-1, remaining:70,
  dora:[], hand:[], waits:[], choices:[], clock:null, drawn:false, lastDiscard:null,
  seats:[{...emptySeat(false,0),uid:'east',avatar:'bear',name:'东家'}, ...[1,2,3].map(i=>emptySeat(false,i))]};
const shanghai = {...state, game:'shanghai', config:{variant:'qiao',ai:3,clock:'standard'}, roundId:2,
  revision:4, remaining:57, honba:0, huang:0, dora:[], waits:[], hand:['m1','m1','m2','m3','m4','p1','p2','p3','s5','s6','s7','z5','z7','m5'],
  seats:[
    occupied(true,0,['p6','s2','m6','z1','p8','m9'],{flowers:['f5','f1']}),
    occupied(true,1,['m4','z6','p2','s1','p9','m8'],{flowers:['f6']}),
    occupied(true,2,['m3','z7','m1','s3','p7','s9'],{flowers:['f3']}),
    occupied(true,3,['m1','z5','z7','s2','z4','m8','p4'],{flowers:['f7'],melds:['m999-'],count:10})
  ]
};
shanghai.choices=shanghai.hand.map((_,index)=>({action:'discard',index}));
const shanghaiWaiting = {...waiting, game:'shanghai', config:shanghai.config, roundId:2, revision:3, remaining:91,
  seats:[{...emptySeat(true,0),uid:'east',avatar:'bear',name:'东家'}, ...[1,2,3].map(i=>emptySeat(true,i))]};

async function exercise() {
  const small=process.argv.includes('--small'), large=process.argv.includes('--large');
  const directory=process.argv.find(a=>a.startsWith('--shot-dir='))?.slice('--shot-dir='.length);
  const width=large?1920:small?1024:1280,height=large?1080:small?700:820;
  const window=new BrowserWindow({width,height,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true}});
  await window.loadFile(path.join(__dirname,'../src/client/index.html'));
  const js=source=>window.webContents.executeJavaScript(source,true);
  window.focus();
  await js(`(async()=>{
    const {mountMahjong}=await import('../games/mahjong/client/mahjong.js');
    const root=document.getElementById('mahjong-floor'), room=document.getElementById('table-screen');
    document.getElementById('lobby').classList.add('hidden');root.hidden=false;
    window.mountFixture=(isDirect,game)=>{
      window.mjFixture?.close();root.classList.toggle('direct-table',isDirect);
      root.hidden=false;room.classList.toggle('hidden',isDirect);room.classList.add('club-upstairs');
      document.getElementById('mj-floor-number').textContent=(game==='shanghai'?'上海麻将':'日本麻将')+' · '+(isDirect?'2D':'2F');
      window.moves=[];
      if(!isDirect){
        window.fixtureClub=window.HoldLab3D;
        if(!fixtureClub.init(document.getElementById('scene3d-mount')).webgl)throw new Error('club WebGL unavailable');
        fixtureClub.setClubFloor(12,null,game,2);
        window.fixtureCanvas??=document.querySelector('#scene3d-mount canvas');
      }
      window.mjFixture=mountMahjong(move=>moves.push(move),()=>{}, {direct:isDirect,clubScene:window.fixtureClub});
    };
    return true;
  })()`);
  const frame=()=>js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  async function render(projection,renderer) {
    await js(`(()=>{const view=${JSON.stringify(projection)};
      if(${renderer==='club'}){
        document.getElementById('table-screen').classList.toggle('mahjong-seated',view.selfSeat>=0);
        fixtureClub.setClubFloor(12,view,view.game??'riichi',2,{seated:view.selfSeat>=0});
      }
      mjFixture.update(view);return true;
    })()`);
    const expires=Date.now()+6500;
    do {
      await frame();
      const stage=await js(`(()=>{const {renderer,renderedRevision}=document.getElementById('mj-stage').dataset;
        return {renderer,renderedRevision:renderer==='club'?fixtureClub.getClubPresentation()?.renderedRevision:renderedRevision};
      })()`);
      if(stage.renderer===renderer&&String(stage.renderedRevision)===String(projection.revision))return;
    }while(Date.now()<expires);
    assert.fail(`${renderer} did not draw revision ${projection.revision}`);
  }
  async function assertWebGL(club=false) {
    if(club){
      assert.equal(await js(`(()=>{const node=document.querySelector('#scene3d-mount canvas');
        return node===fixtureCanvas&&node.checkVisibility()&&!!node.getContext('webgl2')&&!document.querySelector('#mj-stage canvas');
      })()`),true);
      return;
    }
    assert.equal(await js(`(()=>{
      const node=document.querySelector('#mj-stage > canvas'), gl=node?.getContext('webgl2');
      if(!gl||!node.getBoundingClientRect().width)return false;
      const out=new Uint8Array(4), colors=new Set();
      for(let x=1;x<5;x++)for(let y=1;y<5;y++){
        gl.readPixels(Math.floor(node.width*x/5),Math.floor(node.height*y/5),1,1,gl.RGBA,gl.UNSIGNED_BYTE,out);
        colors.add(String(out[0]>>3)+','+String(out[1]>>3)+','+String(out[2]>>3));
      }
      return colors.size>=4;
    })()`),true);
  }
  async function verifyDirectScores(view, expected) {
    await frame();
    const printed=await js(`(()=>{
      const stage=document.getElementById('mj-stage'), root=document.getElementById('mahjong-floor');
      return {state:mjFixture.getCenterState(), visible:stage.dataset.centerScoresVisible,
        compact:root.classList.contains('mj-center-scores'),
        labels:[...document.querySelectorAll('#mj-seats .mj-seat')].map(node=>({
          seat:Number(node.dataset.seat),name:node.querySelector('span')?.textContent,
          portrait:!!node.querySelector('canvas'),score:node.querySelector('small').textContent,
          wind:node.querySelector('b').textContent,windVisible:node.querySelector('b').getBoundingClientRect().width>1,
          scoreReadable:node.querySelector('small').getBoundingClientRect().width>1
        }))};
    })()`);
    assert.ok(printed.state,'direct renderer has no current center presentation');
    const visible=printed.state.centerScoresVisible;
    if(expected!==undefined)assert.equal(visible,expected);
    assert.equal(printed.visible,String(visible));assert.equal(printed.compact,visible);
    if(view.game!=='shanghai'){
      assert.equal(printed.state.centerWinds.length,4,'direct middle lost a seat wind');
      assert.equal(printed.state.centerScores.length,visible?4:0,'direct middle duplicated or omitted scores');
    }
    for(const label of printed.labels){
      const seat=view.seats[label.seat];
      assert.ok(label.name.includes(seat.name)&&label.portrait,'score changes removed player name or avatar');
      assert.ok(label.score.replace(/[ ,，]/g,'').includes(String(seat.points)),'score no longer accessible to screen readers');
      assert.equal(label.scoreReadable,!visible,'score must be visible in exactly one place');
      assert.equal(label.wind,['东','南','西','北'][seat.wind],'wind must remain accessible');
      assert.equal(label.windVisible,printed.state.centerWinds.length!==4,'the seat wind should only be visible on the middle');
    }
  }
  async function verifyDora(renderer,expectedCount,expectedHand,indicators=['m4','z4','z7']){
    const summary=await js(`(()=>{
      const slots=[...document.querySelectorAll('#mj-round .mj-dora > .mj-mini')];
      const hand=[...document.querySelectorAll('#mj-hand .mj-dora-tile')];
      const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
      const style=hand[0]?getComputedStyle(hand[0],'::before'):null;
      const animation=style?.animationName??'none';
      const neutral=style?style.borderColor==='rgb(255, 255, 255)':true;
      const data=${renderer==='club'}?fixtureClub.getClubPresentation():document.getElementById('mj-stage').dataset;
      return {slots:slots.map(n=>n.dataset.tile??null),visible:slots.every(n=>n.checkVisibility()),
        indicatorGold:slots.some(n=>n.classList.contains('mj-dora-tile')),
        hand:hand.map(n=>n.dataset.tile),animation,neutral,reduced,count:Number(data.doraCount),
        animated:String(data.doraAnimated)==='true'};
    })()`);
    assert.deepEqual(summary.slots,[...indicators,...Array(5-indicators.length).fill(null)]);
    assert.equal(summary.visible,true);assert.equal(summary.indicatorGold,false);assert.equal(summary.neutral,true);
    assert.deepEqual(summary.hand,expectedHand);
    assert.equal(summary.count,expectedCount);
    if(expectedHand.length)assert.equal(summary.animation,summary.reduced?'none':'mj-dora-sweep');
    assert.equal(summary.animated,expectedCount>0&&!summary.reduced);
  }
  async function noDirectTray(expectedTableTiles){
    assert.deepEqual(await js(`(()=>{const tray=document.getElementById('mj-self-exposed');
      return [tray.checkVisibility(),tray.childElementCount,Number(document.getElementById('mj-stage').dataset.selfExposedCount)];})()`),[false,0,expectedTableTiles]);
  }
  async function verifyTray({melds=[],flowers=[],covered=0,called=0,tiles,rows}) {
    const ui=await js(`(()=>{
      const hand=document.getElementById('mj-hand'), tray=document.getElementById('mj-self-exposed');
      const h=hand.getBoundingClientRect(), out=tray.getBoundingClientRect();
      const tile=tray.querySelector('.mj-mini:not(.called)'), reference=hand.querySelector('button');
      const ratio=tile.getBoundingClientRect().width/reference.getBoundingClientRect().width;
      const overlaps=r=>out.left<r.right&&out.right>r.left&&out.top<r.bottom&&out.bottom>r.top;
      const clear=[...document.querySelectorAll('.mj-actions button,#mj-status,.mj-clock')].filter(el=>el.checkVisibility()).every(el=>!overlaps(el.getBoundingClientRect()));
      return {ratio,clear,aligned:Math.abs(h.bottom-out.bottom)<2,unframed:getComputedStyle(tray).backgroundColor==='rgba(0, 0, 0, 0)',melds:[...tray.querySelectorAll('[data-meld]')].map(n=>n.dataset.meld),
        flowers:[...tray.querySelectorAll('.mj-exposed-flowers [data-tile]')].map(n=>n.dataset.tile),
        covered:tray.querySelectorAll('.mj-mini.covered[aria-label="盖牌"]').length,
        called:tray.querySelectorAll('.mj-mini.called').length,tiles:tray.querySelectorAll('.mj-mini').length,
        rows:tray.querySelectorAll('.mj-exposed-row').length,interactive:!!tray.querySelector('button,[tabindex]'),
        right:out.width>0&&(h.width===0||out.left>=h.right),fits:out.height>0&&out.right<=innerWidth+1&&out.bottom<=innerHeight+1&&h.left>=0};
    })()`);
    if(rows===undefined)rows=ui.rows;
    const {ratio,...comparison}=ui;
    assert.ok(Math.abs(ratio-(rows>1 ? .58 : .70))<.018,`unexpected public tile width relative to hand: ${ratio}`);
    assert.deepEqual(comparison,{melds,flowers,covered,called,tiles,rows,interactive:false,right:true,fits:true,clear:true,aligned:true,unframed:true});
  }
  async function screenshot(name) {
    if(!directory)return;
    await frame();
    // Keep the whole content area and normalize the desktop's display scaling.
    const image=(await window.webContents.capturePage()).resize({width,height,quality:'best'});
    assert.deepEqual(image.getSize(),{width,height});
    fs.mkdirSync(directory,{recursive:true});
    fs.writeFileSync(path.join(directory,name+(large?'-large':small?'-small':'')+'.png'),image.toPNG());
  }
  async function clickTile(index) {
    const point=await js(`(()=>{const r=document.querySelectorAll('#mj-hand button')[${index}].getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
    window.webContents.sendInputEvent({type:'mouseMove',...point});
    window.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
    window.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
    await frame();
  }
  const rotateView=view=>({...view,selfSeat:2,turn:view.turn<0?-1:(view.turn+2)%4,
    lastDiscard:view.lastDiscard?{...view.lastDiscard,seat:(view.lastDiscard.seat+2)%4}:null,
    seats:[view.seats[2],view.seats[3],view.seats[0],view.seats[1]]});
  const riichi=rotateView(state), riichiWaiting=rotateView(waiting);
  await js(`mountFixture(true,'riichi');true`);
  await render(riichiWaiting,'direct');
  assert.equal(await js(`document.querySelector('#mj-pause').hidden&&!document.querySelector('.mj-flat-board')`),true);
  await render(riichi,'direct');
  assert.equal(await js(`document.getElementById('mj-stage').dataset.wallCount`),'0','direct Riichi must not draw a wall');
  assert.equal(await js(`(()=>{
    const status=document.getElementById('mj-status'), clock=document.querySelector('.mj-clock');
    const background=getComputedStyle(clock).backgroundColor;
    const alpha=Number(background.slice(background.lastIndexOf(',')+1,-1));
    return status.textContent.includes('点一下选牌，再点同一张出牌')&&getComputedStyle(status).display!=='none'&&alpha>.55&&alpha<.95;
  })()`),true);
  await assertWebGL();
  assert.equal(await js(`!document.querySelector('.mj-hand .recommended,[id^="mj-coach"]')&&!!document.querySelector('.mj-seat[data-side="1"][data-seat="3"] canvas')`),true);
  await verifyDirectScores(riichi,true);
  assert.equal(await js(`mjFixture.getCenterState().centerFacingSeat`),2);
  assert.deepEqual(await js(`(()=>{const s=document.getElementById('mj-stage').dataset;return [Number(s.riverScale),Number(s.exposedScale)]})()`),[1,1]);
  await verifyDora('direct',5,['m0','m5','z1']);
  await screenshot('01-direct-riichi');
  await render({...riichi,dora:['m0']},'direct');
  await verifyDora('direct',0,['m0','m6'],['m0']);
  await render(riichi,'direct');
  assert.equal(await js(`document.getElementById('mj-yaku').click();!!document.querySelector('dialog.yaku-guide[open] .yaku-card')`),true);
  await js(`document.querySelector('dialog.yaku-guide').close();document.getElementById('mj-pause').click()`);
  assert.deepEqual(await js(`moves.at(-1)`),{action:'pause',roundId:1,revision:2});
  await render({...riichi,paused:true,choices:[]},'direct');
  assert.equal(await js(`(()=>{const p=document.getElementById('mj-pause');const valid=!p.hidden&&!p.disabled&&p.textContent==='继续本局';p.click();return valid;})()`),true);
  assert.deepEqual(await js(`moves.at(-1)`),{action:'resume',roundId:1,revision:2});
  await render(riichi,'direct');
  await js(`document.querySelector('[data-action="riichi"]').click()`);
  await clickTile(13);
  assert.equal(await js(`moves.length===2&&document.querySelector('#mj-hand .selected')?.title==='南'&&!!document.querySelector('.mj-wait-preview [data-tile="z1"]')&&document.getElementById('mj-status').textContent.includes('再点同一张确认立直')`),true);
  await clickTile(13);
  assert.deepEqual(await js(`moves.at(-1)`),{roundId:1,revision:2,action:'riichi',index:13});
  const overflowing={...riichi,revision:3,seats:riichi.seats.map((s,i)=>i===0?{...s,points:999999999}:s)};
  await render(overflowing,'direct');
  await verifyDirectScores(overflowing,false);
  const ownExposed={...riichi,revision:4,hand:riichi.hand.slice(0,8),drawn:false,choices:[],
    seats:riichi.seats.map((s,i)=>i===2?{...s,count:8,melds:['m1111','p777+']}:s)};
  await render(ownExposed,'direct');
  await noDirectTray(7);
  await screenshot('01b-direct-public-groups');
  const riichiWin={...ownExposed,revision:5,hand:[],choices:[],settling:true,clock:null,
    seats:ownExposed.seats.map((seat,i)=>i===2?{...seat,riichi:true}:seat),
    result:[{winner:2,from:null,hand:['m5','m4','s2'],winTile:'z1',defen:3000,fu:30,fanshu:2,
      delta:[-1000,-1000,3000,-1000],yaku:['立直','里宝牌'],yakuDetails:[{name:'立直',fan:1},{name:'裏ドラ',fan:1}],ura:['s1'],melds:[]}]};
  await render(riichiWin,'direct');
  await verifyDora('direct',8,[]);
  const riichiResultDeadline=Date.now()+5000;
  while(!await js(`document.getElementById('mj-settlement').open`)&&Date.now()<riichiResultDeadline)await frame();
  assert.deepEqual(await js(`Array.from(document.querySelectorAll('#mj-settlement[open] .mj-win-hand .mj-dora-tile'),n=>n.dataset.tile)`),['m5','s2','z1']);
  assert.deepEqual(await js(`Array.from(document.querySelectorAll('#mj-settlement[open] .mj-indicator .mj-dora-tile'))`),[]);
  await screenshot('01c-direct-winner-dora');
  await js(`mountFixture(true,'shanghai');true`);
  await render(shanghai,'direct');
  assert.equal(await js(`document.getElementById('mj-stage').dataset.wallCount`),'0','direct Shanghai must not draw a wall');
  await verifyDirectScores(shanghai,false);
  await noDirectTray(2);
  assert.equal(await js(`!document.querySelector('#mj-round .mj-dora,.mj-dora-tile')&&document.getElementById('mj-stage').dataset.doraCount==='0'`),true);
  await js(`mountFixture(false,'riichi');true`);
  const shared=()=>js(`fixtureClub.getClubPresentation()`);
  async function verifyCloseTable(p){
    const w=await js(`document.querySelector('#scene3d-mount canvas').getBoundingClientRect().width`);
    assert.ok(p.tableRect&&p.tableRect.width/w>=.75&&p.tableRect.width/w<=.85,JSON.stringify({table:p.tableRect,viewportWidth:w}));
    assert.ok(Math.abs(p.tableRect.x+(p.tableRect.width-w)/2)<3,'shared table is not centered');
  }
  const requireSame=async(base,includeTable=true)=>{
    const current=await shared();
    for(const key of ['sceneUuid','roomUuid','cameraUuid',...(includeTable?['tableUuid']:[])]){
      assert.ok(base[key],key);assert.equal(current[key],base[key],key);
    }
    await assertWebGL(true);
    return current;
  };
  await render({...riichiWaiting,selfSeat:-1,seats:[0,1,2,3].map(i=>emptySeat(false,i))},'club');
  await js(`fixtureClub.updateWalk({floor:12,nearSeat:2,players:[{clientUid:'east',nickname:'东家',avatar:'bear',x:0,y:0,z:-4.82,yaw:0}]},'east');true`);
  await frame();
  const beforeSit=await shared();
  assert.equal(beforeSit.seated,false);
  assert.equal(beforeSit.nearSeat,2);
  await screenshot('02-club-chair');
  await render(riichiWaiting,'club');
  await js(`fixtureClub.updateWalk({floor:12,players:[]},'east');true`);
  assert.deepEqual((await requireSame(beforeSit)).opponentSeats,[]);
  await render({...riichi,riichiSticks:0,seats:riichi.seats.map((s,i)=>i===0?{...s,riichi:false,points:25000}:s.riichi?{...s,riichi:false}:s)},'club');
  const declared={...riichi,revision:3,cue:{id:3,action:'riichi',seat:0},seats:riichi.seats.map((s,i)=>({...s,riichi:i===0,points:i===0?24000:s.points}))};
  await render(declared,'club');
  const canvasWidth=await js("document.querySelector('#scene3d-mount canvas').getBoundingClientRect().width");
  const cameraDeadline=Date.now()+3000;
  while(!(await shared()).centerScoresVisible&&Date.now()<cameraDeadline)await frame();
  const zoomDeadline=Date.now()+3000;
  do {
    const span=(await shared()).tableRect?.width/canvasWidth;
    if(span>=.75&&span<=.85)break;
    await frame();
  } while(Date.now()<zoomDeadline);
  const p=await requireSame(beforeSit);
  await verifyCloseTable(p);
  assert.ok(p.wallCount>0,'the authentic club still needs a tile wall');
  assert.deepEqual(p.opponentSeats,[3,0,1]);assert.equal(p.selfVisible,true);
  assert.equal(await js(`!document.querySelector('.mj-seat canvas,.mj-melds,.mj-seat-score')`),true);
  assert.equal(p.sticks.length,1);assert.equal(p.sticks[0].seat,0);
  const checkClubScore=(frame,fixture,expected)=>{
    if(expected!==undefined)assert.equal(frame.centerScoresVisible,expected);
    assert.equal(frame.centerWinds.length,4);
    for(const seat of [0,1,2,3]){
      const player=fixture.seats[seat];
      const onCenter=frame.centerScores.some(x=>x.seat===seat&&x.points===player.points);
      const name=frame.nameplates.find(x=>x.seat===seat)?.text??'';
      assert.ok(frame.centerWinds.some(x=>x.seat===seat&&x.wind===player.wind));
      if(name){
        assert.equal(name.replace(/[ ,，]/g,'').includes(String(player.points)),!frame.centerScoresVisible);
        assert.ok(!name.split(' · ').some(piece=>/^[东南西北]$/.test(piece)),'club nameplate repeated a wind already on center');
      }
      assert.equal(onCenter,frame.centerScoresVisible);
    }
  };
  checkClubScore(p,declared,true);
  assert.equal(p.centerFacingSeat,2);
  assert.deepEqual([p.riverScale,p.exposedScale],[1,1]);
  assert.ok(p.centerWinds.some(w=>w.seat===2&&w.rel===0&&w.active));
  await verifyDora('club',5,['m0','m5','z1']);
  await screenshot('03-club-riichi');
  await render({...declared,dora:['m0']},'club');
  await verifyDora('club',0,['m0','m6'],['m0']);
  await render(declared,'club');
  const overflowed={...declared,revision:4,seats:declared.seats.map((s,i)=>i===0?{...s,points:999999999}:s)};
  await render(overflowed,'club');
  const fallback=await requireSame(beforeSit);
  checkClubScore(fallback,overflowed,false);
  assert.ok(fallback.nameplates.some(n=>n.seat===0&&n.text.replace(/[ ,，]/g,'').includes('999999999')),'world nameplate did not inherit the oversize score');
  assert.equal(await js(`(()=>{const tile=document.querySelector('#mj-hand button');fixtureClub.updateWalk({floor:12,players:[],lifts:[]},'east');return document.querySelector('#mj-hand button')===tile;})()`),true);
  await render({...declared,revision:5,selfSeat:-1,hand:[],choices:[],clock:null,drawn:false},'club');
  assert.equal(await js(`!document.querySelector('#mj-hand button')`),true);
  assert.equal((await requireSame(beforeSit)).opponentSeats.length,4);
  await render({...declared,revision:6},'club');
  const returned=await requireSame(beforeSit);
  assert.deepEqual(returned.opponentSeats,[3,0,1]);assert.equal(returned.sticks.length,1);
  assert.equal(await js(`document.querySelectorAll('#mj-hand button').length===14`),true);
  await render({...riichiWin,revision:7},'club');
  await verifyDora('club',8,[]);
  await js(`mountFixture(false,'shanghai');true`);
  await render(shanghaiWaiting,'club');
  const shTable=await requireSame(beforeSit,false);
  assert.deepEqual(shTable.opponentSeats,[]);
  assert.equal(shTable.wallCount,0);
  assert.equal(await js(`!document.querySelector('.mj-seat canvas,#mj-hand button')&&document.getElementById('mj-pause').hidden`),true);
  await screenshot('04-club-shanghai-waiting');
  await render(shanghai,'club');
  assert.equal(await js(`document.getElementById('mj-yaku').hidden`),true);
  assert.equal(await js(`document.querySelector('.mj-flower-feedback').textContent==='补花：春、梅'&& !document.querySelector('.sh-flowers,.mj-melds')`),true);
  // This fixture jumps from the opposite Riichi chair to Shanghai in two
  // revisions, unlike normal entry. A revision can render before the shared
  // camera has finished rotating and the opposite nameplate is in frame.
  const expectedShanghaiScore=String(shanghai.seats[2].points);
  const hasShanghaiScore=frame=>frame.nameplates.some(n=>n.seat===2&&n.rect.width>0&&n.rect.height>0
    &&n.text.split(' · ').at(-1).replace(/[ ,，]/g,'')===expectedShanghaiScore);
  const shanghaiCameraDeadline=Date.now()+3000;
  let shPublic=await requireSame(shTable);
  const settled=p=>hasShanghaiScore(p)&&p.tableRect?.width/canvasWidth>=.75&&p.tableRect.width/canvasWidth<=.85&&Math.abs(p.tableRect.x+(p.tableRect.width-canvasWidth)/2)<3;
  while(!settled(shPublic)&&Date.now()<shanghaiCameraDeadline){await frame();shPublic=await shared();}
  assert.deepEqual(shPublic.sticks,[]);
  assert.equal(shPublic.centerScoresVisible,false);
  assert.ok(hasShanghaiScore(shPublic),`Shanghai opposite nameplate did not visibly show ${expectedShanghaiScore}: ${JSON.stringify(shPublic.nameplates)}`);
  assert.equal(shPublic.wallCount,57);
  await verifyCloseTable(shPublic);
  assert.deepEqual(shPublic.exposed.find(row=>row.seat===0),{seat:0,count:2,rows:1,rightAligned:true});
  await verifyTray({flowers:['f5','f1'],tiles:2});
  assert.equal(shPublic.doraCount,0);
  assert.equal(await js(`!document.querySelector('#mj-round .mj-dora,.mj-dora-tile')`),true);
  assert.equal(await js(`!!document.querySelector('#mj-hand .drawn[title="五万"]')&&!!document.querySelector('#mj-hand button[title="中"]')&&!!document.querySelector('#mj-hand button[title="白"]')`),true);
  await screenshot('05-club-shanghai');
  await clickTile(13);
  assert.equal(await js(`moves.length===0&&document.querySelector('#mj-hand .selected')?.title==='五万'&&document.getElementById('mj-status').textContent.includes('再点同一张出牌')`),true);
  await clickTile(12);
  assert.equal(await js(`moves.length===0&&document.querySelector('#mj-hand .selected')?.title==='白'`),true);
  await clickTile(12);
  assert.deepEqual(await js(`moves.at(-1)`),{roundId:2,revision:4,action:'discard',index:12});
  const dense={...shanghai,revision:5,hand:shanghai.hand.slice(0,2),drawn:false,choices:[{action:'discard',index:0},{action:'tsumo'}],
    seats:[{...shanghai.seats[0],count:2,flowers:['f5','f1','f2','f3','f4','f6','f7','f8'],
      melds:['m1111','p2222-','s3333=','z5555+']},...shanghai.seats.slice(1)]};
  await render(dense,'club');
  await verifyTray({flowers:dense.seats[0].flowers,melds:dense.seats[0].melds,tiles:24,covered:2,called:3,rows:2});
  const denseTable=await requireSame(shTable);
  assert.equal(denseTable.exposed.find(row=>row.seat===0)?.count,24);
  await screenshot('05b-club-shanghai-public-groups');
  await render({...shanghai,revision:6,selfSeat:-1,hand:[],choices:[],clock:null,drawn:false,canManage:false},'club');
  assert.equal(await js(`document.querySelector('#mj-panel-toggle').click();!document.querySelector('#mj-hand button,#mj-self-exposed .mj-mini')&&document.getElementById('mj-match-panel').textContent.includes('春、梅')`),true);
  const flowerWin={...shanghai,revision:7,hand:[],choices:[],drawn:false,clock:null,settling:true,
    seats:[{...shanghai.seats[0],flowers:['f5','f1','f2','f3','f4','f6','f7','f8']},...shanghai.seats.slice(1)],
    result:[{winner:0,from:null,hand:[],winTile:null,defen:60,unit:20,delta:[60,-20,-20,-20],yaku:['八花齐'],yakuDetails:[{name:'八花齐',fan:'2 勒'}]}]};
  await render(flowerWin,'club');
  const timeout=Date.now()+5000;
  while(!await js(`document.getElementById('mj-settlement').open`)&&Date.now()<timeout)await frame();
  assert.equal(await js(`document.querySelectorAll('#mj-settlement[open] .mj-win-hand [data-tile^="f"]').length===8`),true);
  const flowerEnd=await requireSame(shTable);
  assert.equal(flowerEnd.exposed.find(row=>row.seat===0)?.count,8);
  assert.equal(flowerEnd.winners.find(row=>row.seat===0)?.count,0);
  await screenshot('06-club-eight-flowers');
  await js('mjFixture.close();true');
  assert.equal(await js(`!document.querySelector('#mj-stage canvas')&&!document.getElementById('mj-stage').dataset.renderer`),true);
  await requireSame(shTable);
  await js('fixtureClub.dispose();true');
  console.log(`MAHJONG_SCENES_ELECTRON_OK ${width}x${height}`);
}

app.whenReady().then(exercise).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
