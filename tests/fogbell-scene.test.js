'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const imports=()=>Promise.all([import('../src/client/fogbellScene.js'),import('../src/client/vendor/three.module.js')]);

function fixture(T){
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(50,1,.1,100);
  camera.position.set(0,2,12);camera.lookAt(0,2,0);camera.updateMatrixWorld();
  const rect={left:40,top:18,width:800,height:800};
  const model=(x,z)=>{
    const body=new T.Group();body.position.set(x,2,z);
    const mesh=new T.Mesh(new T.BoxGeometry(.7,1.1,.55),new T.MeshBasicMaterial());body.add(mesh);scene.add(body);return body;
  };
  const point=actor=>{
    const p=actor.getWorldPosition(new T.Vector3()).project(camera);
    return {x:rect.left+(p.x+1)*rect.width/2,y:rect.top+(1-p.y)*rect.height/2};
  };
  return {scene,camera,rect,model,point};
}

test('scene exposes public identities for occupied nine-seat positions, with no team or chat data',async()=>{
  const [{projectFogSeats}]=await imports();
  const view=[{uid:'a',name:'松风',avatar:'bear',team:'fog',role:'drifter',messages:[{text:'选我'}]},
    {uid:null,connected:false}, {uid:'bot2',name:'陪练',bot:true}, {uid:'gone',away:true},
    null,{seatIndex:6,name:'后座',occupied:true},{seatIndex:8,uid:'nine'},{seatIndex:9,uid:'out'}];
  const seats=projectFogSeats(view);
  assert.deepEqual([...seats.keys()],[0,2,6,8]);
  assert.deepEqual(seats.get(0),{seat:0,uid:'a',name:'松风',avatar:'bear'});
  assert.ok(!JSON.stringify([...seats]).includes('选我'));
});

test('raycasts the nearest visible character, not a chair, empty space or the viewer',async()=>{
  const [{pickFogSeat},T]=await imports(); const f=fixture(T);
  const behind=f.model(-2,-2),front=f.model(-1.43,2),peer=f.model(2,0);
  const units=new Map([[2,behind],[0,front],[7,peer]]);
  const q=f.point(peer),p=f.point(behind);
  const pick=(x,y,self)=>pickFogSeat(f.camera,units,f.rect,x,y,self);
  assert.equal(pick(q.x,q.y,0),7);
  assert.equal(pick(p.x,p.y,0),null,'foreground self blocks a target behind their body');
  assert.equal(pick(p.x,p.y,7),0);
  front.visible=false;
  assert.equal(pick(p.x,p.y,0),2);
  peer.parent.visible=false;
  assert.equal(pick(q.x,q.y,0),null);
  peer.parent.visible=true;
  assert.equal(pick(f.rect.left-1,q.y,0),null);
  assert.equal(pick(f.rect.left+f.rect.width/2,f.rect.top+4,0),null);
});

test('a primary seat tap fires once; drag, pointer lock, floor change and teardown do not',async()=>{
  const [{bindFogSeatPointer},T]=await imports(); const f=fixture(T);
  const a=f.model(-1,0),b=f.model(1,0),p=f.point(b),events=[],handlers=new Map(), doc={pointerLockElement:null};
  const canvas={getBoundingClientRect:()=>f.rect,addEventListener:(e,h)=>handlers.set(e,h),removeEventListener:e=>handlers.delete(e)};
  let context={token:'floor 1',camera:f.camera,units:new Map([[0,a],[2,b]]),selfSeat:0};
  const off=bindFogSeatPointer(canvas,doc,()=>context,seat=>events.push(seat));
  const fire=(type,more={})=>handlers.get(type)?.({button:0,pointerId:12,isPrimary:true,clientX:p.x,clientY:p.y,...more});
  fire('pointerdown');fire('pointerup');assert.deepEqual(events,[2]);
  fire('pointerdown');fire('pointermove',{clientX:p.x+9});fire('pointerup');
  doc.pointerLockElement=canvas;fire('pointerdown');fire('pointerup');doc.pointerLockElement=null;
  fire('pointerdown');context={...context,token:'floor 2'};fire('pointerup');
  fire('pointerdown',{button:2});fire('pointerup');
  fire('pointerdown');fire('pointercancel');fire('pointerup');
  context=null;fire('pointerdown');fire('pointerup');
  off();assert.equal(handlers.size,0);assert.deepEqual(events,[2]);
});

test('seated avatars stay in the same oval slots until vacated and release all nodes on close',async()=>{
  const [{createFogbellSeats},T]=await imports();
  const scene=new T.Scene(),disposed=[];
  const units=createFogbellSeats(scene,{angles:Array.from({length:9},(_,i)=>i*Math.PI*2/9),seatPosition:a=>new T.Vector3(6*Math.cos(a),0,5*Math.sin(a)),
    chairTemplate:new T.Group(),avatars:['bear','fox'],cushionY:.61,
    makeActor(type){const root=new T.Group(),bodyPivot=new T.Group();root.add(bodyPivot);return {type,root,bodyPivot};},
    dispose:obj=>disposed.push(obj)});
  assert.equal(units.chairs.length,9);
  const seats=[{uid:'a',name:'松风',avatar:'bear'},null,{uid:'b',name:'海棠',avatar:'fox'}];
  assert.deepEqual([...units.update(seats)],['a','b']);
  const actor=units.records.get(2);
  assert.equal(actor.label,undefined,'HTML seat cards replace all scene labels');
  assert.equal(units.records.get(0).label,undefined);
  assert.equal(actor.root.parent,units.chairs[2]);
  units.update(seats);
  assert.equal(units.records.get(2),actor);
  units.update([seats[0]]);
  assert.equal(units.units.has(2),false);
  assert.ok(disposed.includes(actor.root));
  units.close();assert.equal(scene.children.length,0);
});

test('all storyteller seats keep the poker viewpoint, circular order and walking positions',async()=>{
  const {ovalSeatLayout}=await import('../src/client/scene3d.js');
  const {SEAT_ANGLE_TEMPLATES}=require('../src/shared/protocol');
  const dealer=-Math.PI/2;
  for(const angles of Object.values(SEAT_ANGLE_TEMPLATES)){
    const original=[...angles,dealer].sort((a,b)=>(a+1.5*Math.PI)%(2*Math.PI)-(b+1.5*Math.PI)%(2*Math.PI));
    for(let i=0;i<angles.length;i++){
      const layout=ovalSeatLayout(angles,i);
      assert.equal(layout.seats[i],Math.PI/2);
      const slots=original.map(a=>a===dealer?layout.dealer:layout.seats[angles.indexOf(a)]);
      const first=original.indexOf(angles[i]);
      assert.deepEqual([...slots.slice(first),...slots.slice(0,first)],original);
      const x=Math.cos(angles[i])*6.92,z=Math.sin(angles[i])*5.62;
      assert.ok(Math.abs(x*Math.cos(layout.roomYaw)+z*Math.sin(layout.roomYaw))<1e-10);
      assert.ok(z*Math.cos(layout.roomYaw)-x*Math.sin(layout.roomYaw)>0);
    }
    assert.deepEqual(ovalSeatLayout(angles,-1),{seats:angles,dealer,roomYaw:0});
  }
});
