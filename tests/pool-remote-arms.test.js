'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const modules=Promise.all([
  import('../src/client/vendor/three.module.js'),
  import('../src/games/pool/client/geometry.mjs'),
  import('../src/games/pool/client/shooter.js'),
  import('../src/client/vendor/GLTFLoader.js')
]);
const near=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
const PAW=[0,-.307,.112];
const remoteCue=import('../src/games/pool/client/remoteCue.mjs');

function fixture(T,stand){
  const scene=new T.Scene(),root=new T.Group(),bodyPivot=new T.Group(),headGroup=new T.Group(),chest=new T.Group();
  const arms=[new T.Group(),new T.Group()],legs=[new T.Group(),new T.Group()];
  scene.add(root);root.scale.setScalar(.9);root.position.set(stand.x,0,stand.z);root.rotation.y=stand.yaw;
  root.add(bodyPivot);bodyPivot.position.y=.51;bodyPivot.add(headGroup,chest,...arms,...legs);headGroup.position.set(0,1.07,.065);
  arms.forEach((arm,i)=>{arm.position.set(i?.33:-.33,.664,.017);arm.rotation.z=i?.25:-.25;});
  legs.forEach((leg,i)=>leg.position.set(i?.177:-.177,.18,-.012));
  return {scene,root,bodyPivot,headGroup,chest,arms,legs};
}

function shaftDistance(T,point,frame){
  return new T.Line3(frame.butt,frame.tip).closestPointToPoint(point,true,new T.Vector3()).distanceTo(point);
}

async function avatarGeometry(GLTFLoader,name='bear'){
  const loader=new GLTFLoader();
  loader.register(parser=>({name:'GeometryOnly',beforeRoot(){
    for(const m of parser.json.materials)if(m.pbrMetallicRoughness)delete m.pbrMetallicRoughness.baseColorTexture;
  }}));
  const bytes=await readFile(`${__dirname}/../src/client/assets/models/avatar-${name}.glb`);
  const {scene}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
  return scene;
}

async function mountBearArms(GLTFLoader,actor){
  const scene=await avatarGeometry(GLTFLoader);
  return ['arm_L','arm_R'].map((name,i)=>{
    const arm=scene.getObjectByName(name);arm.position.set(0,0,0);actor.arms[i].add(arm);return arm;
  });
}

function verifyRealGloves(T,actor,loaded,frame){
  actor.scene.updateMatrixWorld(true);
  const axis=frame.tip.clone().sub(frame.butt).normalize();
  const ray=new T.Raycaster(frame.butt,axis,0,frame.butt.distanceTo(frame.tip));
  for(const arm of loaded){
    const hits=ray.intersectObject(arm,true);
    assert.ok(hits.some(hit=>hit.object.material.name==='velvet'),'cue must make contact with the actual glove, not just a joint');
  }
}

const opening={stand:{x:-4.9,z:0,yaw:Math.PI/2}, ball:{x:-.64,z:0}};

test('remote break plants the bridge hand and moves the visible rear paw with the real cue',async t=>{
  const [T,g,{createCueRig},{GLTFLoader}]=await modules;
  const {stand,ball}=opening,actor=fixture(T,stand),joint=actor.root.position.clone();
  const model=createCueRig(actor,actor.scene);t.after(()=>model.close());
  const rig=g.shotRig(ball,g.aimFromStand(stand,ball),[],stand);
  assert.ok(rig.reachable);
  const first=model.frame({rig,remote:true,aim:true,pull:.25},.05,0);
  assert.ok(first.aimed&&first.tableGap>=-.001);
  assert.ok(first.gaze.dot(first.gazeTarget.clone().sub(first.eyes).normalize())>.9999,
    'a capped slow frame must not show the shot cue before the shooter can see down it');
  let drawn;
  for(let i=0;i<40;i++)drawn=model.frame({rig,remote:true,aim:true,pull:.25},1/60,i*1000/60);
  const loaded=await mountBearArms(GLTFLoader,actor);
  verifyRealGloves(T,actor,loaded,drawn);
  assert.ok(drawn.aimed&&drawn.visible&&!drawn.armsHidden);
  const pivot=actor.root.getObjectByName('Cue upper-body pose');
  assert.ok(pivot.rotation.x>.4);
  near(actor.root.position.distanceTo(joint),0);
  near(shaftDistance(T,drawn.paw,drawn),0,.03);
  near(shaftDistance(T,drawn.bridgePaw,drawn),.052,.025);
  const sample=arm=>arm.localToWorld(new T.Vector3(...PAW));
  near(drawn.paw.distanceTo(sample(actor.arms[0])),0);
  near(drawn.bridgePaw.distanceTo(sample(actor.arms[1])),0);
  assert.ok(drawn.bridgePaw.x>drawn.paw.x+.25);
  const stroke=model.frame({rig,remote:true,stroke:true,pull:0},1/60,700);
  verifyRealGloves(T,actor,loaded,stroke);
  near(stroke.tip.distanceTo(new T.Vector3().copy(g.tipAt(rig,0))),0);
  near(stroke.tip.distanceTo(stroke.butt),g.CUE_LENGTH);
  near(shaftDistance(T,stroke.paw,stroke),0,.03);
  assert.ok(stroke.paw.x>drawn.paw.x+.15,'rear hand should push the cue forward');
  near(stroke.bridgePaw.distanceTo(drawn.bridgePaw),0,.025);
  assert.ok(actor.arms.every(arm=>arm.visible&&arm.parent===actor.bodyPivot));
});

test('remote arms keep native walk transforms and restore on cancel, return and local aim',async t=>{
  const [T,g,{createCueRig}]=await modules;
  const {stand,ball}=opening,actor=fixture(T,stand);
  const model=createCueRig(actor,actor.scene);t.after(()=>model.close());
  const rig=g.shotRig(ball,g.aimFromStand(stand,ball),[],stand);
  actor.arms[0].scale.y=1.17;actor.arms[0].rotation.set(-1.2,.2,-.3);
  model.frame({rig,remote:true,aim:true,pull:.1},.1,0);
  assert.equal(actor.arms[0].scale.y,1.17);
  near(actor.arms[0].rotation.x,-1.2);
  assert.equal(actor.arms[0].matrixAutoUpdate,false);
  const native=new T.Vector3(...PAW).multiply(actor.arms[0].scale).applyQuaternion(actor.arms[0].quaternion).add(actor.arms[0].position);
  let carry;
  for(let i=0;i<45;i++)carry=model.frame(null,1/60,100+i*1000/60,{swing:true,windup:.4,strike:.65});
  near(shaftDistance(T,carry.paw,carry),0);
  near(carry.paw.distanceTo(actor.bodyPivot.localToWorld(native)),0);
  assert.ok(actor.arms.every(arm=>arm.visible&&arm.matrixAutoUpdate));
  const local=model.frame({rig,aim:true,pull:0},.1,900);
  assert.ok(local.aimed&&local.armsHidden&&actor.arms.every(arm=>!arm.visible));
  const remote=model.frame({rig,remote:true,stroke:true,pull:.1},.1,1000);
  assert.ok(remote.aimed&&!remote.armsHidden&&actor.arms.every(arm=>arm.visible));
  actor.root.visible=false;
  assert.equal(model.frame({rig,remote:true,stroke:true,pull:0},.1,1100).visible,false);
  model.close();
  assert.ok(actor.arms.every(arm=>arm.visible&&arm.matrixAutoUpdate&&arm.parent===actor.bodyPivot));
  assert.equal(actor.scene.getObjectByName('Billiard cue'),undefined);
});

test('late-loaded animal sleeves and paws inherit the remote arm pose without detaching at corners',async t=>{
  const [T,g,{createCueRig},{GLTFLoader}]=await modules;
  const actor=fixture(T,{x:4.94,z:2.94,yaw:Math.atan2(-4.94,-2.94)}),stand={x:4.94,z:2.94,yaw:actor.root.rotation.y};
  const model=createCueRig(actor,actor.scene);t.after(()=>model.close());
  const ball={x:1.216,z:.592},rig=g.shotRig(ball,g.aimFromStand(stand,ball)+.19,[],stand);
  assert.ok(rig.reachable);
  model.frame({rig,remote:true,aim:true,pull:.15},.1,0);
  const loaded=await mountBearArms(GLTFLoader,actor);
  for(const pull of [.15,0]){
    const frame=model.frame({rig,remote:true,pull,stroke:pull===0},.1,100);
    near(frame.tip.distanceTo(new T.Vector3().copy(g.tipAt(rig,pull))),0);
    actor.arms.forEach((arm,i)=>{
      const holder=arm.getWorldPosition(new T.Vector3());
      const paw=loaded[i].localToWorld(new T.Vector3(...PAW));
      assert.ok(paw.distanceTo(holder)<.60,'corner aim cannot indefinitely stretch an arm');
      assert.ok(arm.visible&&loaded[i].parent===arm);
    });
  }
  model.close();
  assert.ok(loaded.every((arm,i)=>arm.parent===actor.arms[i]));
});

test('the remote eye ray stays locked after a late eye hierarchy loads under a scaled head',async t=>{
  const [T,g,{createCueRig}]=await modules;
  const {stand,ball}=opening,actor=fixture(T,stand);
  actor.root.scale.set(.81,.90,1.08);
  actor.bodyPivot.rotation.set(.06,-.17,.04);
  actor.headGroup.scale.set(1.12,.84,.93);
  const model=createCueRig(actor,actor.scene);t.after(()=>model.close());
  const rig=g.shotRig(ball,g.aimFromStand(stand,ball),[],stand),pose={rig,remote:true,aim:true,pull:.25};
  const fallback=model.frame(pose,.010,0);
  assert.ok(fallback.aimed);
  assert.ok(fallback.gaze.dot(fallback.gazeTarget.clone().sub(fallback.eyes).normalize())>.99999);
  const insert=new T.Group();insert.position.set(.05,.04,.33);insert.rotation.y=.16;actor.headGroup.add(insert);
  actor.eyes=[-.21,.15].map(x=>{const eye=new T.Group();eye.position.set(x,.06,.05);insert.add(eye);return eye;});
  const detached=new T.Group();detached.position.set(9,4,3);actor.root.add(detached);actor.eyes.push(detached);
  const loaded=model.frame(pose,.010,10);
  const actual=actor.eyes[0].getWorldPosition(new T.Vector3()).lerp(actor.eyes[1].getWorldPosition(new T.Vector3()),.5);
  near(loaded.eyes.distanceTo(actual),0);
  assert.ok(loaded.gaze.dot(loaded.gazeTarget.clone().sub(actual).normalize())>.99999);
});

function verifyTableClearance(T,g,actor){
  actor.scene.updateMatrixWorld(true);
  const all=[actor.chest,...actor.legs,actor.headGroup];
  const p=new T.Vector3();
  for(const part of all)part.traverse(node=>{
    if(!node.isMesh)return;
    const points=node.geometry.attributes.position;
    for(let i=0;i<points.count;i++){
      p.fromBufferAttribute(points,i).applyMatrix4(node.matrixWorld);
      assert.ok(p.y>=g.RAIL_Y||Math.abs(p.x)>=g.HALF_X||Math.abs(p.z)>=g.HALF_Z,
        `${part===actor.chest?'jacket':part===actor.headGroup?'head':'shoe'} enters the rail at ${p.toArray()}`);
    }
  });
}

test('both sides of the long rail tilt toward the cue without moving the eye ray off the ball',async t=>{
  const [T,g,{createCueRig},{GLTFLoader}]=await modules;
  for(const sign of [1,-1]){
    const stand={x:-1.25*sign,z:2.80,yaw:Math.PI},ball={x:-.25*sign,z:.54};
    const rig=g.shotRig(ball,g.aimFromStand(stand,ball)+sign*.34,[],stand);
    const actor=fixture(T,stand);
    const geometry=await avatarGeometry(GLTFLoader);
    const head=geometry.getObjectByName('head');head.position.set(0,0,0);actor.headGroup.add(head);
    actor.eyes=['eye_L','eye_R'].map(name=>head.getObjectByName(name));
    const model=createCueRig(actor,actor.scene);t.after(()=>model.close());
    let frame;
    for(let i=0;i<40;i++)frame=model.frame({rig,remote:true,aim:true,pull:.22},1/60,i*1000/60);
    assert.ok(frame.aimed&&frame.tableGap>=-.001&&frame.headGap>=0);
    assert.ok(frame.headRoll*frame.bodySide>.12,`expected a distinct cue-side tilt, got ${frame.headRoll}`);
    assert.equal(Math.sign(frame.headRoll),-sign);
    assert.ok(frame.headGap<.24,`near cheek should approach the cue, gap=${frame.headGap}`);
    assert.ok(frame.gaze.dot(frame.gazeTarget.clone().sub(frame.eyes).normalize())>.9999);
    verifyTableClearance(T,g,actor);
    const axis=frame.tip.clone().sub(frame.butt).normalize();
    assert.equal(new T.Raycaster(frame.butt,axis,0,g.CUE_LENGTH).intersectObject(head,true).length,0);
    let priorRoll=frame.headRoll,priorEyes=frame.eyes;
    for(let i=0;i<45;i++){
      frame=model.frame(null,1/60,700+i*1000/60);
      assert.ok(Math.abs(frame.headRoll-priorRoll)<.15,'the head eases out of sideways roll');
      if(frame.eyes&&priorEyes)assert.ok(frame.eyes.distanceTo(priorEyes)<.30,'the head returns without a visible jump');
      priorRoll=frame.headRoll;priorEyes=frame.eyes;
    }
    assert.equal(priorRoll,0);
    assert.ok(actor.headGroup.matrixAutoUpdate);
    assert.equal(model.presentation(),null);
  }
});

test('a bot in either seat gets a virtual walker stance, aims and strikes at the original white ball',async t=>{
  const [T,g,{createCueRig},{GLTFLoader}]=await modules;
  const {createRemoteCue,idlePoolAI,poolAISeat}=await remoteCue;
  const {rack}=require('../src/games/pool/table');
  const seat={uid:'@pool-ai',name:'黑八陪练',avatar:'fox',isAI:true};
  for(const turn of [0,1]){
    const seats=turn?[{uid:'human'},seat]:[seat,{uid:'human'}];
    const remote=createRemoteCue(),aim={uid:seat.uid,dx:1,dz:0,power:.7};
    const view={config:{mode:'ai'},floorId:6,roundId:1,phase:'playing',turn,selfSeat:1-turn,shots:0,balls:rack(),aim,seats};
    assert.equal(poolAISeat(view),seat);
    assert.equal(poolAISeat({...view,config:{mode:'duel'}}),null);
    const idle=idlePoolAI({x:1,z:1});
    assert.ok(!g.walkBlocked(idle.x,idle.z));
    remote.receive(view,100);
    const pose=remote.poseAI(120);
    assert.ok(pose?.aim&&pose.remote&&!pose.stroke);
    assert.ok(!g.walkBlocked(pose.stand.x,pose.stand.z),'the rendered stance must be outside the padded rail');
    const actor=fixture(T,pose.stand);
    actor.type=seat.avatar;
    const model=createCueRig(actor,actor.scene);
    t.after(()=>model.close());
    const geometry=await avatarGeometry(GLTFLoader,seat.avatar);
    for(const [name,pivot] of [['head',actor.headGroup],['chest',actor.chest],['arm_L',actor.arms[0]],['arm_R',actor.arms[1]]]){
      const part=geometry.getObjectByName(name);part.position.set(0,0,0);pivot.add(part);
    }
    actor.eyes=['eye_L','eye_R'].map(name=>actor.headGroup.getObjectByName(name));
    for(let i=0;i<28;i++)model.frame(pose,1/60,120+i*1000/60);
    const start=view.balls[0];
    const hit={...view,shots:1,moving:true,aim:null,shot:{...aim,x:start.x,z:start.z},
      balls:view.balls.map(ball=>ball.id?ball:{...ball,x:start.x+.22})};
    remote.receive(hit,650);
    const strike=remote.poseAI(750);
    assert.ok(strike?.stroke&&!strike.aim);
    assert.deepEqual(strike.stand,pose.stand,'the opponent does not chase the white ball after impact');
    const frame=model.frame(strike,1/60,750);
    assert.ok(frame.aimed&&frame.visible&&frame.tableGap>=-.001);
    assert.ok(frame.gaze.dot(frame.gazeTarget.clone().sub(frame.eyes).normalize())>.9999);
    near(frame.tip.distanceTo(new T.Vector3().copy(g.tipAt(strike.rig,0))),0);
    verifyTableClearance(T,g,actor);
    verifyRealGloves(T,actor,actor.arms,frame);
    remote.receive({...hit,config:{mode:'solo'}},800);
    assert.equal(remote.poseAI(810),null);
    model.close();
    assert.equal(actor.scene.getObjectByName('Billiard cue'),undefined);
  }
});

for(const type of ['bear','shark','lion','shiba','fox','rabbit']) test(`${type}: diagonal remote aim clears the rails and sights the white ball`,async t=>{
  const [T,g,{createCueRig},{GLTFLoader}]=await modules;
  const samples=[
    [{x:-4.84,z:-.55},{x:-1.12,z:.10},.28,{x:.22,z:.16}],
    [{x:-1.25,z:2.80},{x:-.25,z:.54},.34,{x:-.15,z:-.17}],
    [{x:4.84,z:2.80},{x:1.216,z:.592},.19,{x:-.23,z:-.21}]
  ];
  for(const [stand,ball,angle,lag] of samples){
    const direction=g.aimFromStand(stand,ball)+angle;
    const rig=g.shotRig(ball,direction,[],stand);
    assert.ok(rig.reachable);
    const actor=fixture(T,{...stand,x:stand.x+lag.x,z:stand.z+lag.z,yaw:-.6});
    actor.type=type;
    const model=createCueRig(actor,actor.scene);t.after(()=>model.close());
    const geometry=await avatarGeometry(GLTFLoader,type);
    for(const [name,pivot] of [['head',actor.headGroup],['chest',actor.chest],['leg_L',actor.legs[0]],['leg_R',actor.legs[1]]]){
      const part=geometry.getObjectByName(name);part.position.set(0,0,0);pivot.add(part);
    }
    actor.eyes=['eye_L','eye_R'].map(name=>actor.headGroup.getObjectByName(name));
    const rootBefore=actor.root.position.clone(), nativeYaw=.13;
    actor.headGroup.rotation.y=nativeYaw;
    let frame;
    for(let i=0;i<35;i++){
      frame=model.frame({rig,remote:true,aim:true,pull:.19},1/60,i*1000/60);
      if(i<5||i===18||i===34)verifyTableClearance(T,g,actor);
    }
    assert.ok(frame.aimed&&frame.tableGap>=-.001);
    near(actor.root.position.distanceTo(rootBefore),0);
    const white=new T.Vector3(rig.x,rig.centerY,rig.z);
    const eyes=actor.eyes[0].getWorldPosition(new T.Vector3()).lerp(actor.eyes[1].getWorldPosition(new T.Vector3()),.5);
    const gaze=actor.headGroup.getWorldDirection(new T.Vector3());
    const whiteDirection=white.sub(eyes).normalize();
    assert.ok(gaze.dot(whiteDirection)>.9999,'the modeled eye pair must face the white ball, not the walk heading');
    near(frame.tip.distanceTo(new T.Vector3().copy(g.tipAt(rig,.19))),0);
    const stroke=model.frame({rig,remote:true,stroke:true,pull:0},1/60,600);
    verifyTableClearance(T,g,actor);
    near(stroke.gaze.distanceTo(frame.gaze),0,.01);
    near(stroke.tip.distanceTo(new T.Vector3().copy(g.tipAt(rig,0))),0);
    for(let i=0;i<45;i++)model.frame(null,1/60,700+i*1000/60);
    assert.ok(actor.headGroup.matrixAutoUpdate);
    near(actor.headGroup.rotation.y,nativeYaw);
    assert.equal(model.presentation(),null);
  }
});
