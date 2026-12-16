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
  return {engine,stage,moves,controller,actor,calls,draw,state,root,camera};
}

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
  assert.deepEqual(moves,[]);assert.equal(stage.dataset.aiming,'false');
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
  assert.deepEqual(moves,[]);
  controller.mouseDown(0);draw();controller.mouseDown(2);controller.mouseUp(2);controller.mouseUp(2);
  assert.equal(moves.length,1);
  const [shot]=moves;assert.equal(shot.roundId,state.roundId);assert.equal(shot.revision,state.revision);
  assert.equal(shot.dx,1);assert.equal(shot.dz,0);assert.equal(stage.dataset.charging,'false');
  // Charge minimum is intentionally weak; this test buys a full-strength shot
  // for measuring the rules engine, not another replay from the controller.
  assert.ok(engine.act('a',{...shot,power:1}));clearInterval(engine.timer);engine.advance(4000);
  assert.equal(engine.stroke.first,1);controller.close();
});
