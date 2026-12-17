'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');

const overlap=(a,b)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
function inside(rect,bounds){
  assert.ok(rect);
  assert.ok(rect.x>=bounds.left&&rect.y>=bounds.top&&rect.x+rect.width<=bounds.right&&rect.y+rect.height<=bounds.bottom);
}

test('the local name at walls, behind the camera or up close stays in a safe readable region',async()=>{
  const {placeClubNameplate}=await import('../src/client/scene3d.js');
  for(const [w,h] of [[640,360],[1024,700],[1280,820],[1920,1080]]){
    const bounds={left:14,right:w-14,top:h*.065+22,bottom:h-22};
    const crosshair={x:w/2-17,y:h/2-16,width:34,height:32};
    for(const anchor of [{x:-98,y:-75},{x:w+98,y:h+75},{x:w/2,y:h/2},null]){
      const rect=placeClubNameplate(anchor,{width:143,height:29},bounds,[crosshair]);
      inside(rect,bounds);assert.equal(overlap(rect,crosshair),false);
      assert.ok(rect.width>=100&&rect.height>=20);
    }
  }
});

test('the compact cabin name keeps its position and fades over a lift panel, but moves for the crosshair',async()=>{
  const {placeClubNameplate,clubNameOpacity}=await import('../src/client/scene3d.js');
  const bounds={left:14,right:626,top:55,bottom:338};
  const liftKeys=Array.from({length:8},(_,i)=>({x:212,y:67+i*28,width:221,height:24}));
  const crosshair={x:303,y:164,width:34,height:32};
  for(const anchor of [{x:321,y:135},{x:350,y:265},{x:11,y:21},{x:650,y:-20}]){
    const rect=placeClubNameplate(anchor,{width:143,height:27},bounds,[crosshair]);
    inside(rect,bounds);
    assert.ok(rect.width>=100&&rect.height>=20);
    assert.equal(overlap(rect,crosshair),false);
    assert.equal(clubNameOpacity(rect,liftKeys),liftKeys.some(key=>overlap(rect,key)) ? .28 : 1);
    assert.equal(clubNameOpacity(rect,[]),1);
  }
});


test('a long walking name fades across real projected door buttons and avoids E in both cabins',async t=>{
  const T=await import('../src/client/vendor/three.module.js');
  const { placeClubNameplate,projectClubLiftKeys,clubNameOpacity }=await import('../src/client/scene3d.js');
  const { createRoomArt,liftFrameVisual }=await import('../src/client/roomArt.js');
  const originalDocument=global.document,originalProtocol=global.HoldLabProtocol;
  t.after(()=>{global.document=originalDocument;global.HoldLabProtocol=originalProtocol;});
  const protocol=global.HoldLabProtocol=require('../src/shared/protocol');
  const L=protocol.CLUB_LAYOUT;
  const gradient={addColorStop(){}};
  const drawn=new Map(), lettering=new Map();
  global.document={createElement(){
    const canvas={};
    const context=new Proxy({createLinearGradient:()=>gradient,createRadialGradient:()=>gradient,
      measureText(text){return {width:text.length*(parseInt(this.font?.split(' ')[1],10)||0)};},
      fillText(...args){drawn.set(canvas,args[0]);lettering.set(canvas,{args,font:this.font});}
    }, {get:(o,k)=>o[k]??(()=>{})});
    canvas.getContext=()=>context;return canvas;
  },createElementNS:()=>({addEventListener(){},removeEventListener(){}})};
  const parent=new T.Group(), art=createRoomArt(parent);
  const floors=Array.from({length:8},(_,i)=>({id:i+10,number:i+1,label:'日麻'}));
  const camera=new T.PerspectiveCamera(60,1,.1,180);
  const terminal=parent.getObjectByName('Table settings display');
  const screen=terminal.material.map.image;
  assert.ok(Math.abs(screen.width/screen.height-.68/.33)<.004,'display raster uses the terminal’s real aspect');
  const car=parent.getObjectByName('Elevator 0');
  const doors=()=>car.children.filter(o=>o.name==='Lift sliding door').map(o=>o.position.x);
  const arrive={phase:'open',here:true,carFloor:10,carFloorNumber:2};
  const away={phase:'away',here:false,carFloor:1,carFloorNumber:1};
  const carDisplay=car.getObjectByName('Lift car number 0').material.map.image;
  art.update(camera,[],true,10,[away],false,'riichi',{floors,lift:0,atCall:true});
  const closed=doors();
  assert.equal(drawn.get(carDisplay),'1F');
  assert.ok(art.liftKeys(0).find(k=>k.id==='call').cap.userData.active);
  art.update(camera,[],true,10,[{...away,phase:'open'}],false,'riichi',{floors,lift:0});
  assert.deepEqual(doors(),closed,'a remotely open car does not open local doors');
  assert.ok(!art.liftKeys(0).some(k=>k.cap.userData.active));
  art.update(camera,[],true,10,[arrive],true,'riichi',{floors,lift:0});
  assert.equal(drawn.get(carDisplay),'2F');
  assert.ok(doors().some((x,i)=>Math.abs(x)>Math.abs(closed[i])));
  art.update(camera,[],true,10,[away],false,'riichi',{floors,lift:0});
  assert.deepEqual(doors(),closed,'a floor change closes its remote door immediately');
  assert.deepEqual(liftFrameVisual({phase:'moving',here:false,carFloor:1,carFloorNumber:1},2),{here:false,open:false,callable:false,number:1});
  assert.equal(liftFrameVisual({phase:'open'},2).open,true,'legacy frames continue to open normally');
  for(const [width,height] of [[640,360],[1024,700],[1280,820],[1920,1080]]){
    camera.aspect=width/height;camera.updateProjectionMatrix();
    for(let i=0;i<2;i++){
      const x=L.lifts[i];
      camera.position.set(x,3.1,14.7);
      camera.lookAt(x,2.28,L.cabinBack);camera.updateMatrixWorld();
      art.update(camera,[],true,10,[{phase:'open'},{phase:'open'}],true,'riichi',{floors,lift:i,floorNumber:1});
      const keys=projectClubLiftKeys(art.liftKeys(i),camera,width,height);
      assert.equal(keys.length,8,'visible keys include the inactive current floor');
      const hint={x:width/2-107,y:height/2+23,width:214,height:40};
      const bounds={left:14,right:width-14,top:Math.max(22,height*.065),bottom:height-22};
      const name=placeClubNameplate({x:width/2,y:height/2+30},{width:185,height:29},bounds,[hint]);
      inside(name,bounds);
      assert.equal(overlap(name,hint),false);
      assert.ok(keys.some(k=>overlap(name,k)));
      assert.equal(clubNameOpacity(name,keys),.28);
      assert.equal(clubNameOpacity(name,[]),1);
      const callX=L.liftCalls[i];
      camera.position.set(callX,2.55,7);camera.lookAt(callX,1.67,L.doorZ);camera.updateMatrixWorld();
      art.update(camera,[],true,10,[],false,'riichi',{floors,lift:i,atCall:true});
      const call=projectClubLiftKeys(art.liftKeys(i),camera,width,height,true);
      assert.equal(call.length,1);assert.equal(call[0].id,'call');
      const r=placeClubNameplate({x:width/2,y:height/2},{width:185,height:29},bounds,[hint]);
      inside(r,bounds);assert.ok(!overlap(r,hint)&&overlap(r,call[0]));
      assert.equal(clubNameOpacity(r,call),.28);
    }
  }
  const longFloors=floors.map(floor=>({...floor,label:'很长的楼层名称很长的楼层名称很长的楼层名称'}));
  const row=art.liftKeys(0).find(k=>k.row===0);
  let previous;
  for(const count of [1,3,5,8]){
    const panel={floors:longFloors.slice(0,count),lift:0,floorNumber:12};
    art.update(camera,[],true,10,[arrive],true,'riichi',panel);
    const map=row.label.mesh.material.map, raster=map.image;
    const {args,font}=lettering.get(raster);
    assert.ok(Math.abs(raster.width/raster.height-2.74/row.label.mesh.scale.y)<.003);
    assert.deepEqual(args.slice(1),[raster.width/2,raster.height/2],'centered text uses its natural glyph proportions');
    assert.ok(Number(font.match(/(\d+)px/)[1])<108,'long floor text fits with a smaller uniform font');
    assert.equal(row.id,10);
    assert.equal(row.cap.userData.active,false,'the current floor remains disabled');
    const version=map.version;
    art.update(camera,[],true,10,[arrive],true,'riichi',{...panel,focus:11});
    assert.equal(row.label.mesh.material.map,map);
    assert.equal(map.version,version,'aiming leaves the same texture untouched');
    if(previous){
      if(previous.image.width===raster.width)assert.equal(map,previous,'the capped pitch shares texture storage');
      else assert.notEqual(map,previous,'a new physical aspect uses new texture storage');
    }
    previous=map;
  }
  assert.deepEqual(lettering.get(carDisplay).args.slice(1),[carDisplay.width/2,carDisplay.height/2]);
  const lobbySign=car.children.find(o=>drawn.get(o.material?.map?.image)==='12');
  assert.ok(lobbySign,'lobby sign uses the provided display floor number');
  const signImage=lobbySign.material.map.image;
  assert.deepEqual(lettering.get(signImage).args.slice(1),[signImage.width/2,signImage.height/2]);
  assert.equal(lettering.get(screen).args.length,4,'the terminal retains its existing text rendering');

  const cue=parent.getObjectByName('Billiard cue stand');
  const room=parent.getObjectByName('HoldLab club lounge'), bats=room.children.filter(o=>o.name==='Baseball bat stand');
  assert.equal(bats.length,2);
  art.update(camera,[],true,10,[],false,'pool',{}, {slots:[1],returning:true});
  assert.deepEqual([cue.position.x,cue.position.z],[-9,4]);
  assert.equal(cue.visible,true);
  assert.ok(bats.every(rack=>!rack.visible));
  assert.deepEqual(cue.children.filter(o=>o.name==='Billiard cue').map(o=>o.visible),[false,true]);
  art.update(camera,[],true,10,[],false,'riichi');
  assert.equal(cue.visible,false);
  assert.ok(bats.every(rack=>rack.visible));
});


test('nameplate measurement selects the paint font first and fitting preserves its natural aspect',async()=>{
  const {measureNameplate,placeClubNameplate}=await import('../src/client/scene3d.js');
  const lines=[];
  const ctx={font:'10px sans-serif',measureText(value){
    lines.push(this.font);
    const width=Array.from(value).length*44;
    return {width,actualBoundingBoxLeft:2,actualBoundingBoxRight:width+1};
  }};
  const short=measureNameplate(ctx,'松风');
  ctx.font='10px sans-serif';
  const long=measureNameplate(ctx,'临江长亭听松风白云山夜花');
  assert.ok(lines.every(font=>font.startsWith('600 44px')));
  assert.ok(long.width>short.width*3);
  assert.equal(short.height,long.height);
  const bounds={left:10,right:300,top:45,bottom:190};
  for(const size of [short,long])for(const anchor of [{x:160,y:100},{x:-30,y:-50},{x:500,y:320}]){
    const r=placeClubNameplate(anchor,size,bounds);
    inside(r,bounds);
    assert.ok(Math.abs(r.width/r.height-size.width/size.height)<1e-10,'fitting an edge does not squash glyphs');
  }
});


test('the larger self nameplate respects 38–54 CSS px and scales only when the name is too long',async()=>{
  const { ownClubNameSize }=await import('../src/client/scene3d.js');
  assert.deepEqual(ownClubNameSize(640,580,3),{width:114,height:38});
  assert.deepEqual(ownClubNameSize(1920,1080,3),{width:162,height:54});
  const mid=ownClubNameSize(1024,700,3);
  assert.ok(Math.abs(mid.height-40.6)<1e-8);
  const long=ownClubNameSize(640,580,12);
  assert.ok(Math.abs(long.width-345.6)<1e-8&&long.width/long.height===12);
});

test('the cabin name uses projected ears, shrinks above them, then moves beside a crowded head',async()=>{
  const T=await import('../src/client/vendor/three.module.js');
  const {projectClubHead,placeClubLiftNameplate}=await import('../src/client/scene3d.js');
  const camera=new T.PerspectiveCamera(60,640/360,.1,180);
  camera.position.set(0,0,4);camera.updateMatrixWorld();
  const actor=new T.Group(), head=new T.Mesh(new T.BoxGeometry(1,1,1));
  const ear=new T.Mesh(new T.BoxGeometry(.2,.8,.3));
  actor.add(head,ear);ear.position.set(.35,.65,0);ear.rotation.z=-.2;
  const bounds={left:14,right:626,top:24,bottom:338};
  const size={width:165,height:44}, anchor={x:320,y:180};
  const hint={x:230,y:200,width:180,height:40};
  const face=projectClubHead([head],camera,640,360);
  const ears=projectClubHead([head,ear],camera,640,360);
  assert.ok(ears.y<face.y);
  const above=placeClubLiftNameplate(anchor,size,bounds,[hint],ears);
  inside(above,bounds);
  assert.equal(above.height,44);
  assert.ok(above.y+above.height<=ears.y-6);

  const tight={...ears,y:bounds.top+6+size.height*.8};
  const shrunk=placeClubLiftNameplate(anchor,size,bounds,[hint],tight);
  inside(shrunk,bounds);
  assert.ok(shrunk.height>=size.height*.7&&shrunk.height<size.height);
  assert.ok(Math.abs(shrunk.width/shrunk.height-size.width/size.height)<1e-8);
  assert.ok(shrunk.y+shrunk.height<=tight.y-6);

  const crowded={...ears,y:bounds.top-10};
  const side=placeClubLiftNameplate(anchor,size,bounds,[hint],crowded);
  inside(side,bounds);
  assert.ok(side.x+side.width<=crowded.x-6||side.x>=crowded.x+crowded.width+6);
  assert.ok(!overlap(side,hint));
  assert.equal(placeClubLiftNameplate(anchor,size,bounds,[hint],{...crowded,x:0,width:640}),null);

  actor.position.z=3.7;
  const near=projectClubHead([head,ear],camera,640,360);
  assert.ok(near.width>ears.width&&near.y<ears.y,'model transforms and near-plane clipping expand the protected area');
});
