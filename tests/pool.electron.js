'use strict';
// Run via Electron. This fixture mounts the production pool controller into
// the actual shared clubhouse scene, never a test-only renderer or canvas.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PoolTable,rack}=require('../src/games/pool/table');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const identityKeys=['sceneUuid','roomUuid','tableUuid','cameraUuid','selfActorUuid'];

async function run(){
  const small=process.argv.includes('--small');
  const folder=process.argv.find(a=>a.startsWith('--shot-dir='))?.slice('--shot-dir='.length);
  const width=small?1024:1280,height=small?700:820;
  const win=new BrowserWindow({width,height,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true}});
  win.webContents.setBackgroundThrottling(false);
  const errors=[];
  win.webContents.on('console-message',detail=>{if(detail.level==='error'||detail.level===3)errors.push(detail.message);});
  await win.loadFile(path.join(__dirname,'../src/client/index.html'));
  const js=source=>win.webContents.executeJavaScript(source,true);
  const desk=new PoolTable(()=>{},true);desk.enter({clientUid:'a',nickname:'玩家甲',avatar:'fox'},0);desk.start();
  const state={...desk.view('a'),canStart:false,floorId:7};
  const leftEnd={x:-4.9,y:0,z:0,yaw:Math.PI/2};
  await js(`(async()=>{
    const {default:createScene}=await import('./scene3d.js');
    window.makePool=(await import('../games/pool/client/index.js')).mount;
    document.getElementById('lobby').classList.add('hidden');
    const page=document.getElementById('table-screen');page.classList.remove('hidden');page.classList.add('club-upstairs','is-walking');
    const view=document.getElementById('scene3d-mount');
    window.poolScene=window.HoldLab3D||createScene();
    const init=poolScene.init(view);if(!init?.ok)throw Error('club renderer failed');
    window.sharedCanvas=view.querySelector('canvas');
    window.poolMoves=[];
    window.poolState=${JSON.stringify(state)};
    poolScene.setClubFloor(7,poolState,'pool',2);
    return true;
  })()`);
  const wait=async(fn,label)=>{for(let i=0;i<85;i++){if(await fn())return;await delay(40);}throw Error(label);};
  const marker=(key,value)=>js(`document.getElementById('pool-stage').dataset[${JSON.stringify(key)}]===${JSON.stringify(value)}`);
  const paint=()=>js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  async function shot(name){
    await paint();
    const image=(await win.webContents.capturePage()).resize({width,height,quality:'best'});
    assert.deepEqual(image.getSize(),{width,height});
    if(folder){fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,`${name}${small?'-small':''}.png`),image.toPNG());}
  }
  const identity=()=>js(`(()=>{const meta=poolScene.getClubPresentation();return {ids:${JSON.stringify(identityKeys)}.map(key=>meta[key]),
    canvas:sharedCanvas===document.querySelector('#scene3d-mount canvas')&&document.querySelectorAll('#scene3d-mount canvas').length===1&&
      !document.querySelector('#pool-stage canvas'),visible:meta.selfVisible};})()`);
  function project(position,holding){
    const players=[{clientUid:'a',nickname:'玩家甲',avatar:'fox',poolCue:holding,hp:100,stamina:100,...position}];
    const projection={floor:7,players,lifts:[],poolCues:holding?[1]:[0,1],nearPoolReturn:holding};
    return js(`(function(frame){poolScene.updateWalk(frame,'a');window.poolFixture?.updateWalk(frame);return true;})(${JSON.stringify(projection)})`);
  }
  async function stateFor(ball,revision){
    const balls=rack();Object.assign(balls[0],ball);
    const changed={...state,revision,balls};
    await js(`window.poolState=${JSON.stringify(changed)};poolScene.setClubFloor(7,poolState,'pool',2);poolFixture.update(poolState);true`);
    await wait(()=>marker('poolRevision',String(revision)),'shared ball art did not advance');
  }
  async function publishResult(view){
    const next={...view,floorId:7,canStart:false};
    await js(`window.poolState=${JSON.stringify(next)};poolScene.setClubFloor(7,poolState,'pool',2);poolFixture.update(poolState);true`);
    await wait(()=>marker('poolRevision',String(next.revision)),'shared table did not draw the result revision');
  }
  let finishRound=state.roundId+20;
  function finishBlackEight(duel,early){
    const d=new PoolTable(()=>{},!duel);d.roundId=finishRound++;
    assert.ok(d.enter({clientUid:'a',nickname:'玩家甲',avatar:'fox'},0));
    if(duel)assert.ok(d.enter({clientUid:'b',nickname:'玩家乙',avatar:'shiba'},1));
    assert.ok(d.start());
    for(const b of d.balls)if(b.id&&b.id!==8)b.pocketed=!early||b.id!==1;
    Object.assign(d.balls[0],{x:0,z:.20});Object.assign(d.balls[8],{x:0,z:.53});
    assert.ok(d.act('a',{action:'shoot',roundId:d.roundId,revision:d.revision,dx:0,dz:1,power:.38}));
    const moving=d.view('a');
    clearInterval(d.timer);d.advance(4000);
    assert.equal(d.phase,'finished');assert.equal(d.foul,early);assert.deepEqual(d.potted,[8]);
    return {moving,result:d.view('a')};
  }
  const victoryVisible=()=>js(`document.querySelector('.pool-victory').checkVisibility()`);
  const down=button=>js(`poolFixture.mouseDown(${button})`);
  const up=button=>js(`poolFixture.mouseUp(${button})`);
  async function sightline(){
    await wait(()=>js(`(()=>{const s=poolFixture.getAimPresentation();return !!s&&s.blend===1&&s.bodyGap>=.06;})()`),'shaft or upper-body clearance did not settle');
    const info=await js('poolFixture.getAimPresentation()');
    assert.ok(info.chestGap>=.06&&info.headGap>=.06,JSON.stringify(info));
    for(const point of [info.butt,info.tip,info.ball])assert.ok(point[0]>.15&&point[0]<.45&&Math.abs(point[1])<.99,JSON.stringify(info));
    assert.ok(Math.abs(info.butt[0]-info.tip[0])<.009&&Math.abs(info.tip[0]-info.ball[0])<.009,JSON.stringify(info));
    assert.ok(info.tip[1]-info.butt[1]>.14,JSON.stringify(info));
    assert.ok(info.head&&Math.abs(info.head[0]-info.tip[0])>.10,JSON.stringify(info));
  }

  await project(leftEnd,false);await paint();
  const before=await identity();assert.ok(before.ids.every(Boolean)&&before.canvas&&before.visible);
  await project(leftEnd,true);
  await js(`const poolStage=document.getElementById('pool-stage');poolStage.hidden=false;
    window.poolFixture=makePool(move=>poolMoves.push(move),{stage:poolStage,mouseSensitivity:1});
    poolFixture.update({...poolState,phase:'waiting',canStart:true,canShoot:false});poolScene.setPoolController(poolFixture);true`);
  await wait(()=>marker('poolRevision',String(state.revision)),'pool controller did not draw shared table');
  assert.deepEqual(await identity(),before);
  assert.equal(await marker('renderer','club'),true);
  assert.equal(await js(`!document.querySelector('.pool-start')&&document.querySelector('.pool-status').textContent==='到终端开球'`),true);
  assert.equal(await down(0),false);
  await js('poolFixture.update(poolState);true');
  await wait(()=>marker('canAim','true'),'break stance did not report aim availability');
  assert.equal(await js(`!!document.querySelector('.pool-help').checkVisibility()&&!document.querySelector('.pool-drop')`),true);
  await shot('01-pool-shared-ready');

  assert.equal(await down(0),true);await wait(()=>marker('target','1'),'open break misses ball 1');
  await wait(()=>js(`Math.abs(Number(document.getElementById('pool-stage').dataset.cameraFov)-44)<.2`),'aim camera did not ease to 44°');
  await sightline();
  const facing=await js('poolFixture.movementYaw');
  assert.equal(await js('poolFixture.mouseMove(12,-10)'),true);await paint();
  assert.notEqual(await js('poolFixture.movementYaw'),facing);
  await project({...leftEnd,z:.28},true);await paint();assert.deepEqual(await identity(),before);
  await down(2);await up(0);await up(2);assert.equal(await js("poolMoves.filter(m=>m.action!=='aim').length"),0);
  await wait(()=>js(`Number(document.getElementById('pool-stage').dataset.cameraFov)>59.8`),'walk camera did not ease back to 60°');
  await js('poolFixture.setUiBlocked(true);true');assert.equal(await down(0),false);
  await js('poolFixture.setUiBlocked(false);true');
  await project({...leftEnd,x:-9},true);
  await wait(()=>marker('canAim','false'),'walking far away was falsely allowed to shoot');
  assert.equal(await js('poolFixture.canAimNow()'),false);
  assert.equal(await down(0),false,'far left input should be available to the existing cartoon interaction');
  assert.equal(await marker('aiming','false'),true);
  assert.equal(await down(2),false);assert.equal(await marker('charging','false'),true);
  await up(2);await up(0);assert.equal(await js("poolMoves.filter(m=>m.action!=='aim').length"),0);

  await project(leftEnd,true);await delay(310);assert.equal(await down(0),true);
  await wait(()=>marker('target','1'),'return to shot stance did not reset the angle');
  assert.equal(await js(`!document.querySelector('.pool-rack').checkVisibility()&&!document.querySelector('.pool-power').checkVisibility()`),true);
  await down(2);await wait(()=>marker('charging','true'),'right hold did not charge');
  await delay(1240);await shot('02-pool-shared-aim');
  await up(2);await up(0);
  const previews=await js("poolMoves.filter(m=>m.action==='aim')");
  assert.ok(previews.some(m=>m.cancel)&&previews.some(m=>m.power>0),'aim, charge or cancellation not published');
  const sent=await js("poolMoves.filter(m=>m.action!=='aim')");assert.equal(sent.length,1);
  const input=sent[0];assert.ok(Math.abs(input.dx-1)<1e-9&&Math.abs(input.dz)<1e-9&&input.power>.7);
  assert.ok(desk.act('a',input));clearInterval(desk.timer);desk.advance(4000);assert.equal(desk.stroke.first,1);
  await shot('03-pool-shared-stroke');
  for(const [i,x,z,position] of [
    [4,-1.235,0,leftEnd],
    ...[[-1,-1],[-1,1],[1,-1],[1,1]].map(([sx,sz],idx)=>[5+idx,sx*1.216,sz*.592,
      {x:sx*4.94,y:0,z:sz*2.94,yaw:Math.atan2(-sx,-sz)}])
  ]){
    await project(position,true);await stateFor({x,z},state.revision+i);
    await delay(290);assert.equal(await down(0),true);
    await wait(()=>marker('reach','reachable'),'near rail/corner aim did not become reachable');
    assert.equal(await js('poolFixture.mouseMove(15,-12)'),true);await paint();
    assert.equal(await marker('reach','reachable'),true);
    await sightline();
    await shot(`0${i}-pool-shared-edge`);await js('poolFixture.dismiss();true');
    assert.equal(await marker('aiming','false'),true);assert.deepEqual(await identity(),before);
  }
  const loss=finishBlackEight(true,true);
  assert.equal(loss.result.winner,1);
  await publishResult(loss.moving);await publishResult(loss.result);
  assert.equal(await victoryVisible(),true);
  assert.equal(await js(`document.querySelector('.pool-victory strong').textContent`),'恭喜 玩家乙 获得胜利！');
  assert.equal(await js(`document.querySelector('.pool-status').textContent`),'玩家乙 获胜');

  const victory=finishBlackEight(false,false);
  assert.equal(victory.result.winner,0);
  await publishResult(victory.moving);
  await js(`(()=>{
    const banner=document.querySelector('.pool-victory');let started;
    new MutationObserver(()=>{
      if(!banner.hidden)started=performance.now();
      else if(started!=null)window.poolVictoryLifetime=performance.now()-started;
    }).observe(banner,{attributes:true,attributeFilter:['hidden']});return true;
  })()`);
  await publishResult(victory.result);
  assert.equal(await victoryVisible(),true);
  assert.equal(await js(`document.querySelector('.pool-victory strong').textContent`),'恭喜 玩家甲 成功清台！');
  assert.equal(await js(`(()=>{
    const banner=document.querySelector('.pool-victory'),b=banner.getBoundingClientRect();
    return b.width>0&&b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight&&
      getComputedStyle(banner).pointerEvents==='none'&&!document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('.pool-victory');
  })()`),true);
  await js(`Promise.all(document.querySelector('.pool-victory').getAnimations().map(a=>a.finished)).then(()=>true)`);
  await shot('09-pool-victory');assert.deepEqual(await identity(),before);
  assert.equal(await down(0),false);assert.equal(await down(2),false);
  await delay(2850);await publishResult(victory.result);assert.equal(await victoryVisible(),true);
  await wait(async()=>!await victoryVisible(),'5.5 second victory banner did not expire');
  const lifetime=await js('poolVictoryLifetime');assert.ok(lifetime>=5450&&lifetime<6250,`victory lifetime ${lifetime} ms`);
  await publishResult(victory.result);assert.equal(await victoryVisible(),false,'result refresh replayed the banner');
  await js(`poolFixture.close();window.poolFixture=makePool(move=>poolMoves.push(move),{stage:poolStage});
    poolFixture.update(poolState);poolScene.setPoolController(poolFixture);true`);
  assert.equal(await victoryVisible(),false,'opening an already finished game replayed the banner');

  await project(leftEnd,false);
  await js(`poolScene.setPoolController(null);poolFixture.close();document.getElementById('pool-stage').hidden=true;true`);
  await paint();assert.deepEqual(await identity(),before);
  assert.deepEqual(errors.filter(message=>/pool|WebGL|Three/i.test(message)),[]);
  await js('poolScene.dispose();true');
  console.log(`POOL_ELECTRON_OK ${width}x${height} shared-scene`);
}
app.whenReady().then(run).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
