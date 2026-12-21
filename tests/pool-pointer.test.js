'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PoolTable,rack}=require('../src/games/pool/table');
const load=import('../src/games/pool/client/pointer.mjs');

class Element {
  constructor(tag){this.tag=tag;this.dataset={};this.style={setProperty(){}};this.attributes={};this.children=[];this.classes=new Set();this.classList={toggle:(name,on)=>on?this.classes.add(name):this.classes.delete(name)};}
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  setAttribute(name,value){this.attributes[name]=value;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);}
}

async function fixture(t){
  const [{mount},T]=await Promise.all([import('../src/games/pool/client/index.js'),import('../src/client/vendor/three.module.js')]);
  const oldDocument=globalThis.document,oldWindow=globalThis.window;
  globalThis.document={createElement:tag=>new Element(tag)};globalThis.window={};
  t.after(()=>{globalThis.document=oldDocument;globalThis.window=oldWindow;});
  const engine=new PoolTable(()=>{},true);engine.enter({clientUid:'a'},0);engine.start();
  const stage=new Element('section'), moves=[];
  const controller=mount(move=>moves.push(move),{stage,mouseSensitivity:1});
  const root=new T.Group(),actor={root:new T.Group()},calls=[];actor.root.position.set(-4.9,0,0);
  const table={root,update(...args){calls.push(args);}};
  const camera=new T.PerspectiveCamera(60,1.5,.1,80);camera.filmOffset=1.75;camera.updateProjectionMatrix();
  const state={...engine.view('a'),floorId:1,canStart:false};controller.update(state);
  const draw=()=>{
    const p=actor.root.position;
    camera.position.set(p.x-4.6,2.55,p.z);camera.lookAt(p.x+1.7,1.35,p.z);
    return controller.frame({table,actor,camera,dt:.042,now:performance.now()});
  };
  draw();
  return {engine,stage,moves,controller,actor,calls,draw,state,root,camera,table};
}

test('AI rack keeps paired columns after pots and names each ball group',async t=>{
  const {stage,controller,state}=await fixture(t);
  t.after(()=>controller.close());
  const view={...state,config:{mode:'ai',difficulty:'hard'},groups:['solid','stripe'],
    seats:[{uid:'a',name:'玩家'},{uid:'@pool-ai',name:'电脑',isAI:true}]};
  controller.update(view);
  const [hud,lower]=stage.children[0].children;
  assert.equal(hud.children[0].textContent,'AI 对战 · 困难');
  assert.deepEqual(hud.children[1].children.map(member=>member.children[1].textContent),['全色球','双色球']);
  const rack=lower.children[0];
  const slots=()=>rack.children.map(dot=>[Number(dot.textContent),dot.style.gridColumn,dot.style.gridRow]);
  const all=slots();
  assert.deepEqual(all[0],[8,'1','1 / 3']);
  assert.deepEqual(all[1],[1,'2','1']);assert.deepEqual(all[8],[9,'2','2']);
  const sunk=[1,5,10,15];
  controller.update({...view,balls:view.balls.map(ball=>({...ball,pocketed:sunk.includes(ball.id)}))});
  assert.deepEqual(slots(),all.filter(([id])=>!sunk.includes(id)));
});

test('pool raw mouse accumulates both axes, rejects nonfinite events and bounds spikes',async()=>{
  const {createAimAdjuster}=await load;
  const mouse=createAimAdjuster(.48);
  mouse.add(NaN,4);mouse.add(8,Infinity);
  assert.deepEqual(mouse.step(.02),{turn:0,tilt:0});
  mouse.add(10,-16);const first=mouse.step(.02);
  assert.ok(first.turn>0&&first.turn<.04);assert.ok(first.tilt>0&&first.tilt<.11);
  for(let i=0;i<30;i++)mouse.add(40000,-80000,3);
  const surge=mouse.step(.02);assert.ok(surge.turn-first.turn<.18&&surge.tilt-first.tilt<.18);
  for(let i=0;i<35;i++){mouse.add(900,-1500,3);mouse.step(.04);}
  assert.deepEqual(mouse.step(0,true),{turn:.48,tilt:.95});
  mouse.reset();mouse.add(8,-8,1,true);const fine=mouse.step(0,true);
  mouse.reset();mouse.add(8,-8);const regular=mouse.step(0,true);
  assert.ok(regular.tilt>fine.tilt&&regular.turn>fine.turn);
});

test('pool guide predicts the same first ball at the +X rule-coordinate break',async()=>{
  const {predictContact}=await load,balls=rack();
  const hit=predictContact(balls[0],{dx:1,dz:0},balls,{width:1.27,depth:.635,radius:.028575});
  assert.equal(hit.target.id,1);assert.equal(hit.z,0);assert.ok(Math.abs(hit.x-(.635-2*.028575))<1e-12);
});

test('shared-scene pool consumes only aim mouse, permits movement, and cancels on stale context',async t=>{
  const {stage,moves,controller,actor,calls,draw,state,root,camera}=await fixture(t);
  assert.equal(camera.fov,60);assert.equal(controller.canAimNow(),true);
  assert.equal(controller.mouseMove(12,9),false);assert.equal(controller.movementYaw,null);
  assert.equal(controller.mouseDown(2),false);assert.equal(stage.dataset.poolRevision,String(state.revision));
  assert.equal(controller.mouseDown(0),true);const aligned=draw();
  assert.equal(aligned.aim,true);assert.equal(stage.dataset.target,'1');assert.equal(controller.movementYaw,Math.PI/2);
  assert.ok(camera.fov>44&&camera.fov<60);
  for(let i=0;i<18;i++)draw();
  assert.ok(camera.fov>=44&&camera.fov<44.01);
  const image=controller.getAimPresentation();
  assert.ok(image.butt[0]>.15&&Math.abs(image.butt[0]-image.tip[0])<.006);
  assert.ok(Math.abs(image.ball[0]-image.tip[0])<.006);
  controller.mouseMove(10,-8);const steered=draw();assert.notEqual(steered.rig.dz,aligned.rig.dz);
  actor.root.position.z=.20;const moved=draw();assert.notEqual(moved.rig.dz,steered.rig.dz);
  assert.equal(controller.mouseDown(2),true);assert.equal(stage.dataset.charging,'true');
  controller.update({...state,revision:state.revision+1});assert.equal(controller.mouseUp(2),false);
  assert.ok(moves.length&&moves.every(m=>m.action==='aim'&&m.revision===state.revision));
  assert.equal(stage.dataset.aiming,'false');moves.length=0;
  draw();assert.ok(camera.fov>44&&camera.fov<60);
  for(let i=0;i<18;i++)draw();
  assert.equal(camera.fov,60);assert.equal(camera.filmOffset,1.75);
  controller.setUiBlocked(true);assert.equal(controller.mouseDown(0),false);controller.setUiBlocked(false);
  actor.root.position.set(-10,0,0);draw();assert.equal(controller.canAimNow(),false);
  assert.equal(controller.mouseDown(0),false);assert.equal(draw(),null);
  assert.equal(stage.dataset.reach,'idle');assert.equal(controller.mouseDown(2),false);
  assert.equal(stage.dataset.charging,'false');controller.mouseUp(2);assert.deepEqual(moves,[]);
  controller.dismiss();assert.equal(controller.mouseMove(10,-15),false);
  assert.ok(calls.length>=5);
  actor.root.position.set(-4.9,0,0);draw();assert.equal(controller.mouseDown(0),true);draw();
  assert.ok(camera.fov<60);
  assert.equal(root.children.length,1);controller.close();assert.equal(root.children.length,0);
  assert.equal(camera.fov,60);assert.equal(camera.filmOffset,1.75);
  assert.equal(stage.children.length,0);assert.equal(stage.dataset.renderer,undefined);
});

test('aim previews are throttled, kept alive and cancelled when a player opens a menu',async t=>{
  const {controller,moves,table,actor,camera}=await fixture(t);
  assert.equal(controller.mouseDown(0),true);
  assert.equal(moves.length,1);assert.equal(moves[0].power,0);
  const start=performance.now();
  const frame=ms=>controller.frame({table,actor,camera,dt:.016,now:start+ms});
  for(let i=1;i<=20;i++)frame(i*10);
  assert.equal(moves.length,1);
  frame(360);assert.equal(moves.length,2);
  controller.mouseMove(30,0);frame(380);assert.equal(moves.length,2);
  frame(455);assert.equal(moves.length,3);assert.notEqual(moves[2].dz,0);
  controller.setUiBlocked(true);controller.dismiss();frame(800);
  assert.equal(moves.length,4);assert.equal(moves.at(-1).cancel,true);
  assert.ok(moves.every(m=>m.action==='aim'));
});

test('four corner sightlines and both rails put the cue and centre of the cue ball in one visible screen-right column',async()=>{
  const [T,{cueAimFrame},g]=await Promise.all([import('../src/client/vendor/three.module.js'),
    import('../src/games/pool/client/index.js'),import('../src/games/pool/client/geometry.mjs')]);
  const fixtures=[{stand:{x:-4.94,z:0,yaw:Math.PI/2},ball:{x:-.64,z:0}},
    ...[-1,1].flatMap(sx=>[-1,1].map(sz=>({
      stand:{x:sx*4.94,z:sz*2.94,yaw:Math.atan2(-sx,-sz)},ball:{x:sx*1.216,z:sz*.592}
    }))),
    ...[-1,1].flatMap(sign=>[
      {stand:{x:sign*4.94,z:0,yaw:-sign*Math.PI/2},ball:{x:sign*1.235,z:0}},
      {stand:{x:0,z:sign*2.9,yaw:sign===1?Math.PI:0},ball:{x:0,z:sign*.60}}
    ])];
  for(const {stand,ball} of fixtures)for(const directionChange of [-.19,0,.19]){
    const r=g.shotRig(ball,g.aimFromStand(stand,ball)+directionChange,[],stand);
    assert.equal(r.reachable,true);
    for(const tilt of [-.60,0,.60])for(const pull of [0,r.maxPull]){
      const f=cueAimFrame(r,pull,tilt);
      const c=new T.PerspectiveCamera(44,1024/700,.1,180);
      c.position.copy(f.eye);c.lookAt(new T.Vector3().copy(f.look));
      c.filmOffset=-.27*Math.tan(44*Math.PI/360)*c.aspect*c.getFilmWidth();
      c.updateProjectionMatrix();c.updateMatrixWorld();
      const project=p=>new T.Vector3().copy(p).project(c);
      const butt=project(f.butt),tip=project(f.tip),white=project({x:r.x,y:r.centerY,z:r.z});
      for(const p of [butt,tip,white]){
        assert.ok(p.x>.16&&p.x<.42&&Math.abs(p.y)<.99,JSON.stringify({p,ball,stand,tilt,pull}));
      }
      assert.ok(Math.abs(butt.x-tip.x)<.002&&Math.abs(tip.x-white.x)<.002);
      assert.ok(tip.y-butt.y>.15);
      assert.ok(f.eye.y-f.butt.y>.30&&f.eye.y-f.butt.y<.84);
      assert.ok((f.butt.x-f.eye.x)*r.dx+(f.butt.z-f.eye.z)*r.dz>.53);
      assert.ok(Math.abs(f.eye.x)<g.ROOM.x&&f.eye.z>g.ROOM.zMin&&f.eye.z<g.ROOM.zMax);
    }
  }
});

test('shared-scene controller submits one versioned right release after canceled attempt',async t=>{
  const {engine,stage,moves,controller,draw,state}=await fixture(t);
  controller.mouseDown(0);draw();controller.mouseDown(2);controller.mouseUp(0);controller.mouseUp(2);
  assert.equal(moves[0].action,'aim');assert.equal(moves.at(-1).cancel,true);
  assert.ok(moves.every(m=>m.action==='aim'));
  controller.mouseDown(0);draw();controller.mouseDown(2);controller.mouseUp(2);controller.mouseUp(2);
  const shots=moves.filter(m=>m.action!=='aim');assert.equal(shots.length,1);
  const [shot]=shots;assert.equal(shot.action,'shoot');assert.equal(shot.roundId,state.roundId);assert.equal(shot.revision,state.revision);
  assert.equal(shot.dx,1);assert.equal(shot.dz,0);assert.equal(stage.dataset.charging,'false');
  // Charge minimum is intentionally weak; this test buys a full-strength shot
  // for measuring the rules engine, not another replay from the controller.
  assert.ok(engine.act('a',{...shot,power:1}));clearInterval(engine.timer);engine.advance(4000);
  assert.equal(engine.stroke.first,1);controller.close();
});


test('cue placement client hint matches the server on felt, pocket and collision boundaries',async()=>{
  const {cuePlacementLegal}=await load;
  const {validCuePosition}=require('../src/games/pool/table');
  const rules={width:1.27,depth:.635,radius:.028575,pocket:.061},balls=rack();
  for(let i=-65;i<=65;i++)for(let j=-33;j<=33;j++){
    const point={x:i*.02,z:j*.02};
    assert.equal(cuePlacementLegal(point,balls,rules),validCuePosition(balls,point.x,point.z));
  }
});

test('free cue placement switches only on authoritative pickup and restores walking after accepted placement',async t=>{
  const {controller,stage,moves,calls,table,actor,root,camera}=await fixture(t);
  const {createTable}=require('../src/games/pool/server');
  const engine=createTable(()=>{},{practice:false,clubPractice:true});
  t.after(()=>{controller.close();clearInterval(engine.timer);});
  assert.ok(engine.configure({mode:'duel'}));assert.ok(engine.enter({clientUid:'a'},0));assert.ok(engine.start());
  const view=()=>({...engine.view('a'),floorId:1});
  const accept=msg=>assert.equal(engine.act('a',msg),true,JSON.stringify(msg));
  accept({action:'shoot',roundId:engine.roundId,revision:engine.revision,dx:0,dz:-1,power:.1});
  engine.advance(4000);
  assert.deepEqual(view().ballInHand,{seat:1,holding:false});
  Object.assign(engine.balls[0],{x:0,z:0});
  Object.assign(engine.balls[1],{x:0,z:0}); // Exercise an invalid point on a numbered ball.
  root.scale.setScalar(3.15);root.position.y=1.03;
  const now=performance.now();
  let walkingEye,walkingLook;
  const frame=ms=>{
    const p=actor.root.position,yaw=actor.root.rotation.y,dx=Math.sin(yaw),dz=Math.cos(yaw);
    camera.position.set(p.x-dx*4.6,2.55,p.z-dz*4.6);
    camera.lookAt(p.x+dx*1.7,1.35,p.z+dz*1.7);camera.updateMatrixWorld();
    walkingEye=camera.position.clone();walkingLook=camera.quaternion.clone();
    const result=controller.frame({table,actor,camera,dt:.042,now:now+ms});
    if(!result){
      assert.equal(camera.fov,60);assert.equal(actor.root.visible,true);
      if(controller.placementFirstPerson){
        assert.deepEqual(camera.position.toArray(),[p.x,p.y+1.64,p.z]);assert.equal(camera.filmOffset,0);
      }else{
        assert.ok(camera.position.equals(walkingEye)&&camera.quaternion.equals(walkingLook));assert.equal(camera.filmOffset,1.75);
      }
    }
    return result;
  };
  actor.root.position.set(0,0,8);actor.root.rotation.y=Math.PI;
  controller.update(view());frame(1);
  assert.equal(stage.dataset.ballInHand,'available');assert.equal(stage.dataset.cuePickup,'far');
  assert.equal(controller.interact(),false);assert.deepEqual(moves,[]);
  actor.root.position.z=2.8;actor.root.rotation.y=0;frame(2);
  assert.equal(stage.dataset.cuePickup,'turn');controller.interact();assert.deepEqual(moves,[]);
  actor.root.rotation.y=Math.PI;frame(3);
  assert.equal(stage.dataset.cuePickup,'ready');
  assert.equal(controller.mouseDown(0),false);
  assert.equal(controller.interact(),true);assert.equal(controller.interact(),true);
  assert.equal(moves.length,1);assert.equal(moves[0].action,'cue_pickup');
  frame(10);assert.equal(controller.placementFirstPerson,false);
  accept(moves[0]);frame(20);assert.equal(controller.placementFirstPerson,false);
  controller.update(view());frame(75);
  assert.equal(controller.placementFirstPerson,true);
  const bad=moves.at(-1);assert.equal(bad.action,'cue_preview');assert.ok(Math.hypot(bad.x,bad.z)<1e-12);accept(bad);
  assert.equal(stage.dataset.placement,'invalid');assert.equal(engine.view('a').cuePreview.valid,false);
  assert.equal(calls.at(-1)[0].balls.some(ball=>ball.id===0),false);
  const guide=root.getObjectByName('Pool cue placement guide');
  assert.equal(guide.visible,true);assert.equal(guide.children[0].material.color.getHex(),0xff857a);
  const invalidCount=moves.length;assert.equal(controller.interact(),true);assert.equal(moves.length,invalidCount);
  assert.equal(controller.placementFirstPerson,true);
  actor.root.position.x=.9;
  assert.equal(controller.mouseMove(12,25),false); // Horizontal look and walking remain with the club.
  frame(160);
  const legal=moves.at(-1);assert.equal(legal.action,'cue_preview');accept(legal);
  assert.ok(legal.x>bad.x+.25&&legal.z>bad.z+.15);assert.equal(stage.dataset.placement,'valid');
  assert.equal(controller.interact(),true);assert.deepEqual(moves.at(-1),{...legal,action:'cue_place'});
  assert.equal(controller.interact(),true);assert.equal(moves.filter(msg=>msg.action==='cue_place').length,1);
  frame(235);assert.equal(controller.placementFirstPerson,true);
  const numbered=engine.balls[1];Object.assign(numbered,{x:legal.x,z:legal.z});
  assert.equal(engine.act('a',moves.find(msg=>msg.action==='cue_place')),false);
  controller.update(view());frame(290);assert.equal(controller.placementFirstPerson,true);
  Object.assign(numbered,{x:0,z:0});controller.update(view());
  frame(2300);assert.equal(controller.interact(),true);
  assert.equal(moves.filter(msg=>msg.action==='cue_place').length,2);
  accept(moves.at(-1));controller.update(view());
  assert.equal(controller.placementFirstPerson,false);
  assert.ok(camera.position.equals(walkingEye)&&camera.quaternion.equals(walkingLook));
  frame(2370);
  assert.equal(stage.dataset.ballInHand,'none');assert.equal(guide.visible,false);
  assert.equal(controller.interact(),false);assert.equal(calls.at(-1)[0].balls[0].x,legal.x);
  assert.equal(controller.canAimNow(),true);assert.equal(controller.mouseDown(0),true);assert.equal(frame(2450).aim,true);
});
for(const viewer of [0,1])test(`live duel shows the public winner to holder ${viewer+1}`,async t=>{
  const {controller,stage,state}=await fixture(t);
  t.after(()=>controller.close());
  const opening={...state,roundId:state.roundId+1,config:{mode:'duel'},selfSeat:viewer,
    seats:[{uid:'a',name:'甲'},{uid:'b',name:'乙'}],canShoot:viewer===0};
  controller.update(opening);
  const result={...opening,phase:'finished',winner:1,revision:opening.revision+2,canShoot:false};
  controller.update(result);
  const announcement=stage.children[0].children.find(node=>node.className==='pool-victory');
  assert.equal(announcement.hidden,false);
  assert.equal(announcement.children[1].textContent,'恭喜 乙 获得胜利！');
});


test('the other holder sees the placement guide without being able to move the cue ball',async t=>{
  const {controller,stage,moves,calls,root,state,draw,camera,actor}=await fixture(t);
  const walkingPosition=camera.position.clone(),walkingRotation=camera.quaternion.clone();
  t.after(()=>controller.close());
  const held={...state,seats:[{uid:'a',name:'甲'},{uid:'b',name:'乙'}],canShoot:false,canPlaceCue:false,ballInHand:{seat:1,holding:true}};
  controller.update({...held,cuePreview:{x:-.4,z:.2}});draw();
  const guide=root.getObjectByName('Pool cue placement guide');
  assert.equal(stage.dataset.ballInHand,'opponent');assert.equal(stage.dataset.cueHeldBy,'b');assert.equal(stage.dataset.cuePreview,'visible');
  assert.equal(controller.placementFirstPerson,false);
  assert.equal(camera.fov,60);assert.equal(camera.filmOffset,1.75);
  assert.ok(camera.position.equals(walkingPosition)&&camera.quaternion.equals(walkingRotation));
  assert.equal(actor.root.visible,true);assert.equal(controller.mouseMove(30,30),false);
  assert.equal(guide.visible,true);assert.deepEqual(guide.position.toArray(),[-.4,0,.2]);
  assert.equal(calls.at(-1)[0].balls.some(ball=>ball.id===0),false);
  assert.equal(controller.interact(),false);assert.deepEqual(moves,[]);
  controller.update({...held,cuePreview:null});draw();assert.equal(guide.visible,false);
});


test('eye-level placement covers both rails and clears its preview on looking away, walking off, or cancelling',async t=>{
  const {controller,stage,moves,root,table,actor,camera,state}=await fixture(t);
  t.after(()=>controller.close());
  root.scale.setScalar(3.15);root.position.y=1.03;
  actor.root.position.set(-1,0,3.05);actor.root.rotation.y=Math.PI;
  const held={...state,balls:state.balls.map(ball=>ball.id?ball:{...ball,x:-1/3.15,z:0}),canShoot:false,canPlaceCue:true,ballInHand:{seat:0,holding:true}};
  controller.update(held);
  const now=performance.now();
  const frame=ms=>{
    const p=actor.root.position,y=actor.root.rotation.y,dx=Math.sin(y),dz=Math.cos(y);
    camera.position.set(p.x-dx*4.6,2.55,p.z-dz*4.6);camera.lookAt(p.x+dx*1.7,1.35,p.z+dz*1.7);camera.updateMatrixWorld();
    controller.frame({table,actor,camera,dt:.016,now:now+ms});
  };
  frame(1);assert.equal(controller.placementFirstPerson,true);
  const before=moves.at(-1),pitch=z=>Math.atan2(1.64-1.03,3.05-z*3.15);
  assert.ok(Math.abs(before.z)<1e-12);
  const adjust=(from,to)=>{for(let i=0;i<3;i++)assert.equal(controller.mouseMove(0,(pitch(to)-pitch(from))/.006),false);};
  adjust(0,.59);frame(80);
  const near=moves.at(-1);
  assert.equal(stage.dataset.placement,'valid');assert.ok(Math.abs(near.z-.59)<1e-12);
  adjust(.59,-.59);frame(150);
  const far=moves.at(-1);
  assert.equal(stage.dataset.placement,'valid');assert.ok(Math.abs(far.z+.59)<1e-12&&Math.abs(far.x-near.x)<1e-12);
  actor.root.rotation.y=0;frame(230);
  assert.equal(controller.placementFirstPerson,true);
  assert.equal(stage.dataset.placement,'idle');assert.equal(moves.at(-1).cancel,true);
  actor.root.rotation.y=Math.PI;frame(300);
  assert.equal(stage.dataset.placement,'valid');assert.equal(moves.at(-1).z,far.z);
  actor.root.position.z=6;frame(380);
  assert.equal(controller.placementFirstPerson,true);assert.deepEqual(camera.position.toArray(),[-1,1.64,6]);
  assert.equal(stage.dataset.placement,'idle');assert.equal(moves.at(-1).cancel,true);assert.equal(controller.interact(),false);
  actor.root.position.z=3.05;frame(450);
  assert.equal(stage.dataset.placement,'valid');
  controller.dismiss();assert.equal(controller.placementFirstPerson,false);assert.equal(moves.at(-1).cancel,true);
  frame(530);assert.equal(controller.placementFirstPerson,false);assert.equal(stage.dataset.placement,'idle');
  controller.resumePlacement();frame(600);assert.equal(controller.placementFirstPerson,true);
  controller.setUiBlocked(true);frame(680);
  assert.equal(controller.placementFirstPerson,false);assert.equal(camera.filmOffset,1.75);
  assert.equal(actor.root.visible,true);assert.equal(stage.dataset.placement,'idle');
  assert.equal(controller.mouseMove(20,20),false);assert.equal(controller.interact(),false);assert.equal(moves.at(-1).cancel,true);
  controller.setUiBlocked(false);frame(750);assert.equal(controller.placementFirstPerson,true);
  controller.update({...held,paused:true,revision:held.revision+1});
  assert.equal(controller.placementFirstPerson,false);frame(830);assert.equal(stage.dataset.placement,'idle');
  controller.update(held);frame(900);assert.equal(controller.placementFirstPerson,true);
  controller.update({...held,ballInHand:{seat:1,holding:true},canPlaceCue:false,localDuel:false});
  assert.equal(controller.placementFirstPerson,false);frame(980);assert.equal(stage.dataset.ballInHand,'opponent');
  controller.update(held);frame(1050);assert.equal(controller.placementFirstPerson,true);
  controller.close();assert.equal(controller.placementFirstPerson,false);assert.equal(camera.filmOffset,1.75);
});
