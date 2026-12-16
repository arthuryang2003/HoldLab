'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const modules=Promise.all([
  import('../src/client/vendor/three.module.js'),
  import('../src/games/pool/client/geometry.mjs'),
  import('../src/games/pool/client/shooter.js'),
  import('../src/games/pool/client/art.js')
]);
const near=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);

function avatar(T,scene,{x,z,yaw}){
  // Use the exact walk-avatar attachment layout and scale without allocating
  // renderer, textures, a second avatar, or a room.
  const root=new T.Group(), bodyPivot=new T.Group(), headGroup=new T.Group(), chest=new T.Group();
  const arms=[new T.Group(),new T.Group()], legs=[new T.Group(),new T.Group()];
  const tail=new T.Group(),soles=legs.map(()=>new T.Object3D());
  root.scale.setScalar(.9);root.position.set(x,0,z);root.rotation.y=yaw;
  scene.add(root);root.add(bodyPivot);bodyPivot.position.y=.51;
  bodyPivot.add(chest,headGroup,tail,...arms,...legs);headGroup.position.set(0,1.07,.065);
  arms.forEach((arm,i)=>arm.position.set(i?.33:-.33,.664,.017));
  legs.forEach((leg,i)=>{leg.position.set(i?.177:-.177,.18,-.012);soles[i].position.set(0,-.69,.077);leg.add(soles[i]);});
  return {root,bodyPivot,headGroup,chest,tail,arms,legs,soles,stride:0,pace:0};
}

function distanceFromShaft(point,frame){
  const ray=frame.tip.clone().sub(frame.butt),delta=point.clone().sub(frame.butt);
  const t=Math.max(0,Math.min(1,delta.dot(ray)/ray.lengthSq()));
  return delta.addScaledVector(ray,-t).length();
}

test('the same cue follows the real right hand during ordinary walking and a virtual swing',async()=>{
  const [T,g,{createCueRig}]=await modules;
  const scene=new T.Scene(),actor=avatar(T,scene,{x:-9,z:5.4,yaw:Math.PI});
  const [right,left]=actor.arms;
  const parents=[right.parent,left.parent];
  const controller=createCueRig(actor,scene);
  try{
    right.rotation.set(.26,0,-.24);left.rotation.set(-.20,0,.25);
    const ordinary=controller.frame(null,1/60,0,{gait:.70,swing:false,windup:0,strike:0});
    assert.ok(right.visible&&left.visible&&ordinary.visible);
    assert.equal(ordinary.armsHidden,false);
    near(ordinary.paw.distanceTo(right.localToWorld(new T.Vector3(0,-.307,.112))),0);
    near(distanceFromShaft(ordinary.paw,ordinary),0);
    assert.ok(ordinary.butt.y>=.054);
    const cueId=scene.getObjectByName('Billiard cue').uuid;
    const normalAxis=ordinary.tip.clone().sub(ordinary.butt).normalize();
    // Native pose, corresponding to the shared cartoon interaction timing.
    right.rotation.set(-1.24,-.31,-.69);left.rotation.set(-.14,0,.25);
    const expected=right.quaternion.clone();
    const swing=controller.frame(null,1/60,200,{attackProgress:.53,windup:.12,strike:.81,swing:true,gait:.42});
    assert.equal(scene.getObjectByName('Billiard cue').uuid,cueId);
    assert.ok(right.visible&&left.visible);
    assert.deepEqual([right.parent,left.parent],parents);
    near(right.quaternion.angleTo(expected),0);
    near(distanceFromShaft(swing.paw,swing),0);
    near(swing.tip.distanceTo(swing.butt),g.CUE_LENGTH);
    assert.ok(swing.tip.clone().sub(swing.butt).normalize().angleTo(normalAxis)>.24);
    assert.ok(Math.min(swing.butt.y,swing.tip.y)>=.054);
  }finally{controller.close();}
});

test('real stance hits the lower near cushion, break and across-centre shots without sliding hips',async t=>{
  const [T,g,{createCueRig}]=await modules;
  const examples=[
    {stand:{x:-4.89,z:0,yaw:Math.PI/2},ball:{x:-.64,z:0},delta:0},
    {stand:{x:-4.89,z:0,yaw:Math.PI/2},ball:{x:-1.235,z:0},delta:0},
    {stand:{x:0,z:2.84,yaw:Math.PI},ball:{x:0,z:0},delta:0},
    ...[-1,1].flatMap(sx=>[-1,1].flatMap(sz=>[-.19,0,.19].map(delta=>({
      stand:{x:sx*4.94,z:sz*2.94,yaw:Math.atan2(-sx,-sz)},ball:{x:sx*1.216,z:sz*.592},delta})))),
    ...[-1,1].flatMap(sz=>[-.16,.16].map(delta=>({
      stand:{x:0,z:sz*2.88,yaw:sz===1?Math.PI:0},ball:{x:0,z:sz*.60},delta}))),
    {stand:{x:-4.94,z:-.30,yaw:Math.PI/2},ball:{x:-.64,z:0},delta:-.08}
  ];
  for(const {stand,ball,delta} of examples){
    const scene=new T.Scene(), actor=avatar(T,scene,stand), controller=createCueRig(actor,scene);
    t.after(()=>controller.close());
    const footWorld=actor.root.position.clone(), footParent=actor.legs.map(o=>o.parent);
    const planted=actor.soles.map(o=>o.getWorldPosition(new T.Vector3()).y);
    const aim=g.aimFromStand(stand,ball)+delta, rig=g.shotRig(ball,aim,[],stand);
    assert.equal(rig.reachable,true,rig.reason);
    let frame=controller.frame({rig,pull:0},.001,0);
    assert.equal(frame.armsHidden,false);
    const pivot=actor.root.getObjectByName('Cue upper-body pose');
    for(let i=0;i<34;i++){
      frame=controller.frame({rig,pull:0},1/60,i*1000/60);
      near(actor.root.position.distanceTo(footWorld),0);
      assert.deepEqual(actor.legs.map(o=>o.parent),footParent);
      assert.deepEqual(actor.legs.map(o=>o.visible),[true,true]);
      actor.soles.forEach((o,j)=>near(o.getWorldPosition(new T.Vector3()).y,planted[j]));
      assert.deepEqual(actor.arms.map(o=>o.parent),[actor.bodyPivot,actor.bodyPivot]);
      assert.deepEqual(actor.arms.map(o=>o.visible),[false,false]);
      assert.ok(pivot.rotation.x>0&&pivot.rotation.z>0);
    }
    let contactFrame;
    for(const pull of [0,rig.maxPull/2,rig.maxPull,0]){
      for(let i=0;i<38;i++)frame=controller.frame({rig,pull},1/60,(34+i)*1000/60);
      assert.equal(frame.visible,true,JSON.stringify(stand));
      assert.ok(frame.aimed&&frame.armsHidden);
      assert.ok(frame.chestGap>=.06&&frame.headGap>=.06,JSON.stringify({stand,delta,pull,bodyGap:frame.bodyGap}));
      assert.ok(frame.bodyOffset<1.20,JSON.stringify({stand,delta,pull,bodyOffset:frame.bodyOffset}));
      near(actor.root.position.distanceTo(footWorld),0);
      near(frame.tip.distanceTo(new T.Vector3().copy(g.tipAt(rig,pull))),0);
      near(frame.tip.distanceTo(frame.butt),g.CUE_LENGTH);
      if(!contactFrame)contactFrame=frame;
      else near(frame.tip.distanceTo(contactFrame.tip),pull*Math.hypot(1,rig.slope));
    }
    // Exiting aim restores the native limbs without reparenting them.
    for(let i=0;i<45;i++)frame=controller.frame(null,1/60,2000+i*1000/60);
    assert.ok(!frame.armsHidden&&[...actor.arms,...actor.legs].every(limb=>limb.visible));
    near(distanceFromShaft(frame.paw,frame),0);
    near(pivot.rotation.z,0);near(pivot.parent.position.length(),0);
    controller.close();
    assert.ok(actor.legs.every(leg=>leg.parent===actor.bodyPivot));
  }
});

test('a quick accepted stroke reaches its contact in the shared scene without moving the walker',async()=>{
  const [T,g,{createCueRig}]=await modules;
  const scene=new T.Scene(),stand={x:-4.89,z:0,yaw:Math.PI/2},actor=avatar(T,scene,stand);
  const controller=createCueRig(actor,scene);
  try{
    controller.frame(null,1/60,0);
    const ball={x:-.64,z:0},rig=g.shotRig(ball,g.aimFromStand(stand,ball),[],stand);
    assert.equal(rig.reachable,true);
    let frame;
    for(let i=0;i<7;i++)frame=controller.frame({rig,pull:.14*Math.max(0,1-i/6)**3,stroke:true},1/60,i*1000/60);
    assert.equal(frame.visible,true);
    assert.ok(frame.chestGap>=.06&&frame.headGap>=.06);
    near(frame.tip.distanceTo(new T.Vector3().copy(g.tipAt(rig,0))),0,.012);
    assert.equal(actor.root.position.x,stand.x);
  }finally{controller.close();}
});

test('aim and stroke move visible planted legs with the torso while keeping the native root and parents reversible',async()=>{
  const [T,g,{createCueRig}]=await modules;
  const scene=new T.Scene(),stand={x:-4.89,z:0,yaw:Math.PI/2-.36},actor=avatar(T,scene,stand);
  const ball={x:-.64,z:0},rig=g.shotRig(ball,g.aimFromStand(stand,ball),[],stand);
  assert.equal(rig.reachable,true);
  // Even with a pitched/rolled native walk pose the stance must rotate about
  // world up; turning only about parent-local Y would lift one shoe.
  actor.bodyPivot.rotation.set(.10,.12,-.08,'YXZ');
  actor.arms[1].visible=false;
  const parts=[actor.chest,actor.headGroup,actor.tail,...actor.legs,...actor.arms];
  const parents=parts.map(part=>part.parent), visible=()=>[...actor.arms,...actor.legs].map(limb=>limb.visible);
  const sample=node=>node.getWorldPosition(new T.Vector3());
  const planted=actor.soles.map(sample), actorPosition=actor.root.position.clone(),actorRotation=actor.root.quaternion.clone();
  const controller=createCueRig(actor,scene);
  try{
    const stance=actor.legs[0].parent, pivot=actor.chest.parent;
    assert.equal(stance.parent,actor.bodyPivot);
    assert.equal(pivot.parent,stance);
    assert.equal(actor.headGroup.parent,pivot);assert.equal(actor.tail.parent,pivot);
    controller.frame(null,1/60,0);
    assert.deepEqual(visible(),[true,false,true,true]);
    assert.equal(controller.frame({rig,pull:0},.001,1).armsHidden,false);
    assert.deepEqual(visible(),[true,false,true,true]);
    for(let i=0;i<40;i++)controller.frame({rig,pull:.08},1/60,20+i*1000/60);
    assert.deepEqual(visible(),[false,false,true,true]);
    const stroke=controller.frame({rig,pull:0,stroke:true},1/60,690);
    assert.ok(stroke.aimed&&stroke.armsHidden&&stroke.bodyGap>=.06);
    assert.deepEqual(visible(),[false,false,true,true]);
    actor.soles.forEach((shoe,i)=>near(sample(shoe).y,planted[i].y));
    near(actor.root.position.distanceTo(actorPosition),0);
    near(actor.root.quaternion.angleTo(actorRotation),0);
    near(pivot.rotation.y,0);assert.ok(pivot.rotation.x>0&&pivot.rotation.z>0);
    assert.ok(Math.abs(stance.quaternion.w)<.9999,'the stance actually turned');
    const points=[actor.chest,actor.headGroup,actor.tail,...actor.soles];
    const posed=points.map(sample), worldOffset=sample(stance).sub(sample(actor.bodyPivot));
    assert.ok(worldOffset.length()>.08);near(worldOffset.y,0);
    const shift=stance.position.clone();stance.position.set(0,0,0);stance.updateWorldMatrix(true,true);
    points.forEach((point,i)=>near(posed[i].sub(sample(point)).distanceTo(worldOffset),0));
    stance.position.copy(shift);
    // A changing native walk lean during aim exit must not turn the fading
    // horizontal translation into a vertical one.
    const lean=actor.bodyPivot.quaternion.clone();
    actor.bodyPivot.rotation.set(-.14,.17,.13,'YXZ');
    controller.frame(null,1/60,800);
    near(sample(stance).sub(sample(actor.bodyPivot)).y,0);
    actor.soles.forEach((shoe)=>{
      const native=actor.bodyPivot.localToWorld(shoe.position.clone().applyMatrix4(shoe.parent.matrix));
      near(sample(shoe).y,native.y);
    });
    actor.bodyPivot.quaternion.copy(lean);
    for(let i=1;i<=48;i++)controller.frame(null,1/60,800+i*1000/60);
    assert.deepEqual(visible(),[true,false,true,true]);
    actor.soles.forEach((shoe,i)=>near(sample(shoe).distanceTo(planted[i]),0));
    assert.equal(controller.frame({rig,pull:0,stroke:true},.03,1700).armsHidden,true);
    assert.deepEqual(visible(),[false,false,true,true]);
  }finally{controller.close();}
  assert.deepEqual(visible(),[true,false,true,true]);
  assert.deepEqual(parts.map(part=>part.parent),parents);
  assert.equal(actor.root.getObjectByName('Cue stance pose'),undefined);
});

test('impossible far aim stays in carry, return restores the same avatar and removes owned meshes',async()=>{
  const [T,g,{createCueRig}]=await modules;
  const scene=new T.Scene(),stand={x:0,z:5.6,yaw:Math.PI},actor=avatar(T,scene,stand);
  const existingChildren=actor.bodyPivot.children.slice();
  const model=createCueRig(actor,scene),cue=scene.getObjectByName('Billiard cue');
  const {uuid}=actor.root;let disposed=0;
  cue.children[0].geometry.addEventListener('dispose',()=>disposed++);
  const far={x:0,z:0},rig=g.shotRig(far,g.aimFromStand(stand,far),[],stand);
  assert.equal(rig.reachable,false);
  for(let i=0;i<14;i++){
    actor.root.position.x+=.04;actor.pace=.7;actor.stride+=.12;
    const frame=model.frame({rig,pull:.17},1/60,i*16.67);
    assert.equal(frame.aiming,false);
    assert.equal(frame.visible,true);
    assert.ok(frame.butt.y>=.054);
    near(distanceFromShaft(frame.paw,frame),0);
    near(frame.tip.distanceTo(frame.butt),g.CUE_LENGTH);
  }
  assert.equal(actor.root.uuid,uuid);
  assert.equal(scene.getObjectByName('Billiard cue').uuid,cue.uuid);
  actor.root.visible=false;
  assert.equal(model.frame(null,1/60,260).visible,false);
  assert.equal(cue.visible,false);
  model.close();model.close();
  assert.equal(disposed,1);
  assert.equal(scene.getObjectByName('Billiard cue'),undefined);
  assert.equal(actor.root.getObjectByName('Cue upper-body pose'),undefined);
  assert.equal(actor.root.getObjectByName('Cue arm geometry'),undefined);
  assert.equal(existingChildren.length,actor.bodyPivot.children.length);
  assert.ok(existingChildren.every(part=>part.parent===actor.bodyPivot));
  assert.ok(actor.arms.every(arm=>arm.visible));
});

test('scaled table shares measured top, floor, ball and physics coordinates',async()=>{
  const [T,g,,{createPoolArt}]=await modules;
  const {CLUB_LAYOUT}=require('../src/shared/protocol');
  const context={createImageData:(w,h)=>({data:new Uint8Array(w*h*4)}),putImageData(){},
    createRadialGradient:()=>({addColorStop(){}}),fillRect(){},beginPath(){},ellipse(){},fill(){},fillText(){}};
  const before=globalThis.document;
  globalThis.document={createElement:()=>({getContext:()=>context})};
  try{
    const table=createPoolArt();
    assert.equal(table.root.scale.x,CLUB_LAYOUT.poolTable.scale);
    near(table.root.position.y,g.FELT_Y);
    table.root.updateWorldMatrix(true,true);
    const feet=table.root.children.filter(part=>part.name==='pool-table-foot');
    assert.equal(feet.length,4);
    for(const foot of feet)near(new T.Box3().setFromObject(foot).min.y,0);
    const outer=new T.Box3().setFromObject(table.root);
    near(outer.max.x,CLUB_LAYOUT.poolTable.halfWidth,.03);
    near(outer.max.z,CLUB_LAYOUT.poolTable.halfDepth,.03);
    near(outer.max.y,g.RAIL_Y,.02);
    table.update({roundId:1,balls:[{id:0,x:-.64,z:.2}]});
    const ball=table.root.localToWorld(table.ballPosition(0).clone());
    near(ball.y,g.FELT_Y+g.WORLD_R);near(ball.x,-.64*g.POOL_SCALE);near(ball.z,.2*g.POOL_SCALE);
    table.close();
  }finally{globalThis.document=before;}
});

test('tail stays attached to the aiming torso and returns on release',async()=>{
  const [T,g,{createCueRig}]=await modules,scene=new T.Scene(),stand={x:0,z:3,yaw:Math.PI};
  const actor=avatar(T,scene,stand),tail=actor.tail;tail.name='tail';tail.position.set(.27,.27,-.245);
  delete actor.tail; // Also cover rigs using the named-child fallback.
  const cue=createCueRig(actor,scene),rig=g.shotRig({x:0,z:0},-Math.PI/2,[],stand);
  assert.ok(cue.frame({rig,pull:0},.1,0).aimed);
  assert.ok(tail.parent===actor.chest.parent&&tail.parent!==actor.bodyPivot);
  near(tail.getWorldPosition(new T.Vector3()).distanceTo(actor.chest.localToWorld(new T.Vector3(.27,.27,-.245))),0);
  cue.close();assert.ok(tail.parent===actor.bodyPivot);
});
