'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rack}=require('../src/games/pool/table');
const paths=import('../src/games/pool/client/remotePaths.mjs');
const three=import('../src/client/vendor/three.module.js');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
const aim={uid:'A',dx:1,dz:0,power:.5};
const makeView=(extra={})=>({floorId:'pool-1',roundId:2,phase:'playing',turn:0,shots:0,moving:false,paused:false,
  selfSeat:1,seats:[{uid:'A'},{uid:'B'}],config:{mode:'duel'},balls:rack(),...extra});
const move=(view,changes,extra={})=>({...view,...extra,balls:view.balls.map(b=>({...b,...changes[b.id]}))});
const launch=(view,shot={uid:'A'})=>({...view,moving:true,shots:view.shots+1,shot});

async function setup(){
  const [{createRemotePaths},{Group}]=await Promise.all([paths,three]);
  const root=new Group(), {update,close}=createRemotePaths(root);
  const object=name=>root.getObjectByName('Pool remote '+name);
  return {root,update,close,guide:object('aiming guide'),green:object('cue aim'),gold:object('object aim'),
    ring:object('contact ring'),trail:object('shot trail')};
}
function endpoints(object){
  const a=object.geometry.attributes.position;
  const count=object.isLineSegments?object.geometry.drawRange.count:2;
  return Array.from({length:count},(_,i)=>[a.getX(i),a.getZ(i)]);
}
function checkPoints(line,expected){
  const points=endpoints(line);assert.equal(points.length,expected.length);
  expected.forEach(([x,z],i)=>{near(points[i][0],x);near(points[i][1],z);});
}

test('same aim shows the first contact and outgoing direction to opponent and spectator, but not the shooter',async()=>{
  const {update,close,guide,green,gold,ring}=await setup();
  const opponent=makeView(), spectator={...opponent,selfSeat:-1};
  update(opponent,aim,0);assert.equal(guide.visible,true);assert.equal(gold.visible,true);
  checkPoints(green,[[-.64,0],[.635-2*.028575,0]]);
  checkPoints(gold,[[.635,0],[.635+12*.028575,0]]);
  near(ring.position.x,.635-2*.028575);near(ring.position.z,0);
  assert.equal(gold.material.isLineDashedMaterial,true);
  near(gold.geometry.attributes.lineDistance.getX(1),12*.028575);
  update(spectator,aim,16);assert.equal(guide.visible,true);
  update({...opponent,selfSeat:0},aim,32);assert.equal(guide.visible,false);
  update(opponent,{...aim,uid:'B'},48);assert.equal(guide.visible,false);
  update(opponent,aim,64);assert.equal(guide.visible,true);
  update(opponent,null,80);assert.equal(guide.visible,false);
  close();
});

test('remote aim stops at the first rail and clips the object guide at the cushion',async()=>{
  const {update,close,green,gold,ring}=await setup();
  const view=makeView();
  update(view,{...aim,dx:-2},0);
  checkPoints(green,[[-.64,0],[-1.27+.028575,0]]);assert.equal(gold.visible,false);
  near(ring.position.x,-1.27+.028575);
  const edge=move(view,{0:{x:.95},1:{x:1.22}});
  update(edge,aim,16);assert.equal(gold.visible,true);
  checkPoints(gold,[[1.22,0],[1.27-.028575,0]]);
  close();
});

test('motion uses observed white and first-hit ball positions only, then fades without sampling duplicate frames',async()=>{
  const {update,close,guide,trail}=await setup();
  const view=makeView({selfSeat:-1}), shot=launch(view);
  update(view,aim,0);update(shot,aim,16);
  assert.equal(guide.visible,false);assert.equal(trail.visible,false);
  update({...shot},null,60);assert.equal(trail.visible,false); // cue windup
  const frame=move(shot,{0:{x:-.51,z:.01},1:{x:.66,z:.02},2:{x:.96,z:.07}},{shot:{uid:'A',first:1}});
  update(frame,null,93);assert.equal(trail.visible,true);
  checkPoints(trail,[[-.64,0],[-.51,.01],[.635,0],[.66,.02]]);
  const color=trail.geometry.attributes.color;
  near(color.getW(1),.75);near(color.getW(3),.65);
  update(frame,null,200);assert.equal(trail.visible,true);assert.ok(color.getW(1)<.75);
  assert.ok(color.getW(0)<color.getW(1));assert.equal(endpoints(trail).length,4);
  update({...frame,moving:false},null,220);assert.equal(trail.visible,true);
  update({...frame,moving:false},null,474);assert.equal(trail.visible,false);
  close();
});

test('motion has short length and does not join packets across a gap, large jump, or pocket respot',async()=>{
  const {update,close,trail}=await setup();
  let frame=launch(makeView());update(frame,null,0);
  for(let n=1;n<=4;n++){
    frame=move(frame,{0:{x:-.64+.15*n}});update(frame,null,30*n);
  }
  const points=endpoints(trail);
  near(Math.max(...points.map(p=>p[0]))-Math.min(...points.map(p=>p[0])),.48);
  frame=move(frame,{0:{x:.06}});update(frame,null,300); // no long-gap connector from -.04 to .06
  assert.ok(endpoints(trail).every(([x])=>x<=-.039));
  frame=move(frame,{0:{x:1.2}});update(frame,null,330); // no jump connector from .06 to 1.2
  assert.ok(endpoints(trail).every(([x])=>x<=-.039));
  frame=move(frame,{0:{x:1.26,z:.60,pocketed:true}});update(frame,null,360);
  frame=move(frame,{0:{x:-.64,z:0,pocketed:false}},{moving:false,potted:[0]});update(frame,null,390);
  assert.ok(endpoints(trail).every(([x])=>x<=-.039));
  close();
});

test('pause, floor/round changes and own shots clear existing trail; close disposes every owned resource once',async()=>{
  const {root,update,close,guide,trail}=await setup();
  const view=makeView();
  let now=0;
  const show=()=>{
    const shot=launch(view), frame=move(shot,{0:{x:-.54},1:{x:.675}});
    update(view,null,now+=16);update(shot,null,now+=16);update(frame,null,now+=33);
    assert.equal(trail.geometry.drawRange.count,4); // compatibility when first hit ID is absent
    return frame;
  };
  update(view,aim,now);assert.equal(guide.visible,true);
  update({...view,paused:true},aim,now+=16);assert.equal(guide.visible,false);
  let frame=show();update({...frame,paused:true},null,now+=16);assert.equal(trail.visible,false);
  update(move(frame,{0:{x:-.44}}),null,now+=16);assert.equal(trail.visible,false);
  frame=show();update({...frame,roundId:3},null,now+=16);assert.equal(trail.visible,false);
  frame=show();update({...frame,floorId:'pool-2'},null,now+=16);assert.equal(trail.visible,false);
  frame=show();update({...frame,shot:{uid:'B'},shots:2},null,now+=16);assert.equal(trail.visible,false);
  frame=show();update(null,null,now+=16);assert.equal(trail.visible,false);assert.equal(guide.visible,false);
  const resources=[];let disposed=0;
  root.traverse(o=>{for(const r of [o.geometry,o.material])if(r){resources.push(r);r.addEventListener('dispose',()=>disposed++);}});
  assert.equal(resources.length,8);
  close();close();update(view,aim,now+=16);
  assert.equal(disposed,resources.length);assert.equal(root.children.length,0);
});
