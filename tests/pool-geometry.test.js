'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PoolTable}=require('../src/games/pool/table');
const geometry=import('../src/games/pool/client/geometry.mjs');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);

test('pool walk slides around all four rails without crossing table, rack or walls',async()=>{
  const {moveStand,walkBlocked,HALF_X,HALF_Z,BODY_R}=await geometry;
  const start={x:-5,z:0,yaw:Math.PI/2};
  const against=moveStand(start,12,0);assert.ok(against.x<=-HALF_X-BODY_R);near(against.z,0);
  let foot=start;
  for(const [dx,dz] of [[0,-3],[10,0],[0,6],[-10,0],[0,-3]]){
    foot=moveStand(foot,dx,dz);assert.equal(walkBlocked(foot.x,foot.z),false);
  }
  near(foot.x,start.x);near(foot.z,start.z);near(foot.yaw,start.yaw);
  const south=moveStand({x:1.2,z:3.1,yaw:0},0,-2);
  assert.ok(south.z>=HALF_Z+BODY_R);
  const {poolCueRack}=require('../src/shared/protocol').CLUB_LAYOUT;
  const racket=moveStand({x:poolCueRack.x,z:5.6,yaw:Math.PI},0,-1.8);
  assert.ok(racket.z>=poolCueRack.z+poolCueRack.halfDepth+BODY_R);
  assert.equal(walkBlocked(0,4.35),false);
  const wall=moveStand({x:10,z:-8,yaw:0},16,-16);
  assert.ok(wall.x<=12&&wall.z>=-11);
  const peer=moveStand({x:-8,z:0,yaw:0},3,0,[{x:-6,z:0,y:0}]);
  assert.ok(peer.x<=-6.96+1e-7);
});

test('near cushion, long reach, corner and opposite side keep shaft and camera clear',async()=>{
  const {POOL_SCALE,HALF_X,HALF_Z,BODY_R,FELT_Y,RAIL_Y,WORLD_R,CUE_LENGTH,aimFromStand,shotRig,tipAt,clearEye,walkBlocked}=await geometry;
  const examples=[
    [{x:-4.89,z:0,yaw:Math.PI/2},{x:-1.235,z:0},true],
    [{x:-5.1,z:0,yaw:Math.PI/2},{x:1.19,z:0},false],
    [{x:5.04,z:-2.82,yaw:-.8},{x:1.216,z:-.592},true],
    [{x:0,z:2.86,yaw:Math.PI},{x:0,z:0},true],
    [{x:0,z:3.35,yaw:Math.PI},{x:0,z:-.52},false],
    [{x:10.8,z:10.8,yaw:-2.5},{x:-.74,z:-.39},false],
  ];
  for(const [foot,ball,reachable] of examples){
    assert.equal(walkBlocked(foot.x,foot.z),false);
    const aim=aimFromStand(foot,ball),rig=shotRig(ball,aim,[],foot);
    assert.equal(rig.reachable,reachable,rig.reason);
    assert.deepEqual(rig.hip,{x:foot.x,z:foot.z});
    assert.ok(Math.abs(rig.hip.x)>=HALF_X+BODY_R||Math.abs(rig.hip.z)>=HALF_Z+BODY_R);
    near(rig.run*Math.hypot(1,rig.slope),CUE_LENGTH);
    const center={x:ball.x*POOL_SCALE,y:FELT_Y+WORLD_R,z:ball.z*POOL_SCALE};
    const t=tipAt(rig,0),charged=tipAt(rig,3);
    near(charged.setback-t.setback,rig.maxPull);
    near(tipAt(rig,-1).setback,t.setback);
    near(Math.hypot(t.x-center.x,t.y-center.y,t.z-center.z),WORLD_R);
    for(const tip of [t,charged]){
      const reach=rig.run+tip.setback;
      if(reachable){
        assert.ok(reach<=rig.safeBack+1e-7);
        assert.ok(center.y+rig.slope*reach<=4.18+1e-7);
      }
      near(tip.x+rig.dx*tip.setback,center.x);
      near(tip.y-rig.slope*tip.setback,center.y);
      near(tip.z+rig.dz*tip.setback,center.z);
      assert.ok((tip.setback>rig.rail||reach<rig.rail)||center.y+rig.rail*rig.slope>=RAIL_Y);
    }
    const eye=clearEye({x:foot.x,z:foot.z,y:1.85},{x:foot.x-rig.dx*3.5,z:foot.z-rig.dz*3.5,y:3.1});
    assert.ok(Math.abs(eye.x)<=11.72&&Math.abs(eye.z)<=10.72&&eye.y>=1.85);
  }
  const eye=clearEye({x:0,z:2.91,y:1.6},{x:0,z:1.23,y:.43});
  assert.ok(eye.y>=RAIL_Y+.2||eye.z>=HALF_Z+.23);
});

test('all four corners allow aim adjustments with shallow cue lift and real stance limits',async()=>{
  const {CUE_LENGTH,HALF_X,HALF_Z,aimFromStand,shotRig}=await geometry;
  for(const sx of [-1,1])for(const sz of [-1,1]){
    const stand={x:sx*(HALF_X+.52),z:sz*(HALF_Z+.49),yaw:Math.atan2(-sx,-sz)};
    for(const b of [{x:sx*1.216,z:sz*.592},{x:sx*1.235,z:sz*.627}]){
      const direction=aimFromStand(stand,b);
      for(const offset of [-.23,-.12,0,.12,.23]){
        const rig=shotRig(b,direction+offset,[],stand);
        assert.equal(rig.reachable,true,`${JSON.stringify({b,stand,offset})} ${rig.reason}`);
        assert.ok(rig.slope>=.034&&rig.slope<=.58&&rig.maxPull>=.30);
        near(rig.run*Math.hypot(1,rig.slope),CUE_LENGTH);
      }
    }
  }
  const steep=shotRig({x:0,z:.634},-Math.PI/2,[],{x:0,z:2.9,yaw:Math.PI});
  assert.ok(steep.requiredSlope>.84);assert.equal(steep.slope,.58);assert.equal(steep.reachable,true);
  const ball={x:0,z:0},stand={x:0,z:-4.17,yaw:0};
  assert.equal(shotRig(ball,Math.PI/2,[],stand).reachable,true);
  assert.equal(shotRig(ball,Math.PI/2,[],{...stand,z:-5.6}).reason,'distance');
  for(const side of [-1,1]){
    assert.equal(shotRig(ball,Math.PI/2,[],{...stand,x:side*1.345}).reachable,true);
    assert.equal(shotRig(ball,Math.PI/2,[],{...stand,x:side*1.351}).reason,'align');
  }
});

test('origin-aligned +X break preserves rules coordinates and hits ball 1 first',async()=>{
  const {aimFromStand,shotRig}=await geometry;
  const table=new PoolTable(()=>{},true);
  assert.equal(table.pause(true),false);
  assert.equal(table.enter({clientUid:'a'},0),true);
  assert.equal(table.pause(true),false);
  assert.equal(table.start(),true);
  const cue=table.balls[0];near(cue.x,-.64);near(cue.z,0);
  const stand={x:-4.89,z:0,yaw:Math.PI/2};
  const aim=aimFromStand(stand,cue),rig=shotRig(cue,aim,table.balls,stand);
  assert.equal(rig.reachable,true,rig.reason);
  near(rig.dx,1);near(rig.dz,0);
  assert.equal(table.act('a',{action:'shoot',revision:table.revision,roundId:table.roundId,dx:rig.dx,dz:rig.dz,power:1}),true);
  clearInterval(table.timer);table.advance(4000);
  assert.equal(table.stroke.first,1);assert.equal(table.shots,1);assert.equal(table.moving,false);
});
