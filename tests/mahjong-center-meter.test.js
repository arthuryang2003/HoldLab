'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');

const seats=()=>[2,3,0,1].map((wind,i)=>({uid:`member-${i}`,wind,name:`家${i}`,points:24000+i*1000,count:0,river:[],melds:[],flowers:[]}));
const view=(changes={})=>({game:'riichi',roundId:1,handNumber:1,selfSeat:2,revision:1,remaining:70,turn:1,phase:'playing',seats:seats(),...changes});
const asset=()=>import('../src/games/mahjong/client/centerMeter.js');

test('the center meter retains all four relative winds with the active one highlighted',async()=>{
  const {planCenterMeter}=await asset();
  for(let selfSeat=0;selfSeat<4;selfSeat++){
    const m=planCenterMeter(view({selfSeat}),selfSeat,true);
    assert.equal(m.centerHeading,'东一局');
    assert.equal(m.centerRemaining,70);
    assert.equal(m.centerFacingSeat,selfSeat);
    assert.deepEqual(m.centerWinds.map(item=>item.seat),[0,1,2,3].map(i=>(selfSeat+i)%4));
    assert.equal(m.centerWinds[0].wind,seats()[selfSeat].wind);
    assert.deepEqual(m.centerWinds.filter(item=>item.active).map(i=>i.seat),[1]);
    assert.equal(m.centerScoresVisible,true);
  }
  const paused=planCenterMeter(view({paused:true}),2,true);
  assert.equal(paused.centerWinds.some(item=>item.active),false);
});

test('a tight camera or a long score uses names for all points; Shanghai never hides points from its names',async()=>{
  const {planCenterMeter}=await asset();
  const {formatClubSeatName}=await import('../src/client/scene3d.js');
  const s=seats();s[1].points=-146000;
  for(const center of [planCenterMeter(view({seats:s}),2,true),planCenterMeter(view(),2,false),planCenterMeter(view({game:'shanghai'}),2,true)]){
    assert.equal(center.centerScoresVisible,false);
    assert.deepEqual(center.centerScores,[]);
    assert.equal(center.centerWinds.length,4);
    assert.match(formatClubSeatName(s[0],false,{showPoints:!center.centerScoresVisible}),/24,000/);
  }
  const enough=planCenterMeter(view(),2,true);
  assert.equal(formatClubSeatName(s[0],true,{showPoints:!enough.centerScoresVisible}),'◖ 家0 · 西');
});

test('actual scene meter turns toward each chair, uses projected CSS sizes, and keeps riichi sticks off the bezel',async t=>{
  const was=global.document,records=[];
  t.after(()=>{if(was===undefined)delete global.document;else global.document=was;});
  global.document={createElement(){
    const canvas={};
    const c=new Proxy({canvas,createRadialGradient:()=>({addColorStop(){}}),fillText:(text,x,y)=>records.push({canvas,text,x,y})},{get:(o,k)=>o[k]??(()=>{})});
    canvas.getContext=()=>c;return canvas;
  }};
  const T=await import('../src/client/vendor/three.module.js');
  const {fitClubMahjongCamera}=await import('../src/games/mahjong/client/clubCamera.js');
  const {createMahjongTable}=await import('../src/games/mahjong/client/mahjongTable3d.js');
  const {centerGlyphHeight,CENTER_SCORE_MIN_HEIGHT}=await asset();
  const {CENTER_METER_SIZE,RIICHI_STICK_LANE,immersiveRiverBounds}=await import('../src/games/mahjong/client/tileLayout.js');
  const board=createMahjongTable(),camera=new T.PerspectiveCamera(44,1,.1,160),root=board.root;
  t.after(()=>board.close());
  const meter=root.getObjectByName('Mahjong center meter');
  const meterYaw=new T.Quaternion(),front=new T.Vector3(0,1,0);
  for(const [w,h] of [[1024,700],[1280,820],[1920,1080]]){
    for(let direct=0;direct<4;direct++){
      board.update(view({selfSeat:direct}),{privateSeat:true});
      fitClubMahjongCamera(camera,w,h,direct);
      board.setCenterViewport(camera,w,h);
      assert.equal(root.rotation.y,0);
      const p=board.presentation();
      assert.equal(p.centerFacingSeat,direct);
      assert.equal(p.centerWinds[0].seat,direct);
      const y=direct*Math.PI/2;
      assert.ok(front.clone().applyQuaternion(meter.getWorldQuaternion(meterYaw)).distanceTo(new T.Vector3(-Math.sin(y),0,-Math.cos(y)))<1e-7);
      assert.equal(p.centerScoresVisible,centerGlyphHeight(camera,meter,1,w,h)>=CENTER_SCORE_MIN_HEIGHT);
    }
  }
  fitClubMahjongCamera(camera,640,360,3);
  board.setCenterViewport(camera,640,360);
  assert.equal(board.presentation().centerScoresVisible,false);
  const canvas=meter.material.map.image;
  assert.ok(records.some(r=>r.canvas===canvas&&r.text==='东一局'));
  assert.ok(records.some(r=>r.canvas===canvas&&r.text===70));
  assert.ok(records.some(r=>r.canvas===canvas&&r.text==='24000'));
  const before=records.filter(r=>r.canvas===canvas).length;
  for(let i=0;i<20;i++)board.setCenterViewport(camera,640,360);
  assert.equal(records.filter(r=>r.canvas===canvas).length,before,'stable frames do not repaint the meter texture');
  const railHalf=(CENTER_METER_SIZE+.022)/2+.006, halfDepth=.041/2;
  assert.ok(RIICHI_STICK_LANE-halfDepth>railHalf&&RIICHI_STICK_LANE+halfDepth<immersiveRiverBounds.inner);
  const rail=root.getObjectByName('Mahjong outer rail');
  rail.updateWorldMatrix(true,false);
  const extent=new T.Box3().setFromObject(rail).getSize(new T.Vector3());
  assert.ok(Math.abs(extent.x-6.14)<.01&&Math.abs(extent.z-6.14)<.01);
});
