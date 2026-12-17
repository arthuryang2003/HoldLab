'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const model=import('../src/games/mahjong/client/tileLayout.js');
const timing=import('../src/games/mahjong/client/presentation.js');

const seat=(i,extra={})=>({uid:i===2?'self':null,bot:i!==2,wind:i,name:`${i}`,points:25000,
  count:i===2?14:13,river:[],riverSlots:[],melds:[],flowers:[],riichi:false,...extra});
const view=(extra={})=>({floorId:17,game:'riichi',config:{},phase:'playing',roundId:4,handNumber:2,honba:0,
  revision:10,selfSeat:2,turn:0,remaining:91,settling:false,paused:false,
  seats:[0,1,2,3].map(i=>seat(i)),dora:[],result:[],...extra});

function rect(piece,side=0){
  const {x,z,width:w,depth:d}=piece;
  if(side===1)return rect({x:z,z:-x,width:d,depth:w});
  if(side===2)return rect({x:-x,z:-z,width:w,depth:d});
  if(side===3)return rect({x:-z,z:x,width:d,depth:w});
  return {l:x-w/2,r:x+w/2,b:z-d/2,t:z+d/2};
}
const overlap=(a,b)=>a.l<b.r-1e-7&&b.l<a.r-1e-7&&a.b<b.t-1e-7&&b.b<a.t-1e-7;

test('all four exposed groups lie on the actual right at maximal flower and kong load',async()=>{
  const {exposedLayout,riverLayout,wallLayout,concealedLayout,TILE_WIDTH,TILE_DEPTH}=await model;
  const flowers=['f5','f1','f2','f3','f4','f6','f7','f8'];
  const groups=exposedLayout(flowers,['z5555','p2222-','s3333=','m1111+']);
  assert.equal(groups.length,24);
  assert.deepEqual(groups.filter(p=>p.flower).map(p=>p.code),flowers);
  assert.deepEqual(groups.slice(8,12).map(p=>p.code),[null,'z5','z5',null]);
  assert.equal(groups.filter(p=>p.side).length,3);
  assert.deepEqual([...new Set(groups.map(p=>p.row))],[0,1,2,3,4]);
  assert.ok(groups.every(p=>p.scale===1));
  for(const [row,right] of [2.79,2.515,2.085,2.085,2.085].entries())assert.ok(Math.abs(Math.max(...groups.filter(p=>p.row===row).map(p=>rect(p).r))-right)<1e-7);
  const rivers=riverLayout(Array.from({length:29},(_,i)=>i===6?'m1*':'s3'));
  const walls=wallLayout(view({game:'shanghai',remaining:144})).filter(p=>p.seat===0&&p.layer===0);
  const wallFootprint=walls.map(p=>({...p,width:TILE_WIDTH*p.scale,depth:TILE_DEPTH*p.scale}));
  const hand=concealedLayout(14).map(p=>({...p,width:TILE_WIDTH,depth:TILE_DEPTH}));
  for(let side=0;side<4;side++){
    for(const [i,p] of groups.entries()){
      assert.ok(rect(p).l>.90);
      for(const q of groups.slice(i+1))assert.equal(overlap(rect(p,side),rect(q,side)),false);
      for(let k=0;k<4;k++){
        for(const q of rivers.concat(wallFootprint,hand))assert.equal(overlap(rect(p,side),rect(q,k)),false,`seat ${side} row ${p.row} reaches seat ${k}`);
        if(k!==side)for(const q of groups)assert.equal(overlap(rect(p,side),rect(q,k)),false);
      }
    }
  }
});

test('Shanghai wall uses a fixed anonymous slot prefix, Japanese dead wall retains dora',async()=>{
  const {wallLayout}=await model;
  for(const variant of ['qiao','qing']){
    const make=(remaining,phase='playing')=>wallLayout(view({game:'shanghai',config:{variant},remaining,phase,dora:['p3']}));
    const init=make(91),next=make(90), afterFlowers=make(88);
    assert.equal(init.length,91);assert.equal(next.length,90);assert.equal(afterFlowers.length,88);
    assert.deepEqual(next,init.slice(0,-1));assert.deepEqual(afterFlowers,init.slice(0,-3));
    assert.ok(init.every(p=>p.code===null));
    assert.equal(init.at(-1).layer,0);
    assert.equal(next.at(-1).layer,1);
    assert.equal(make(1)[0].layer,0);
    assert.deepEqual(make(0),[]);
    assert.deepEqual(make(91,'waiting'),[]);
  }
  const riichi=wallLayout(view({remaining:1,dora:['p3','z6']}));
  assert.equal(riichi.length,15);
  assert.deepEqual(riichi.filter(p=>p.code).map(p=>p.code),['p3','z6']);
});

test('sole physical riichi stick animates once, persists, and never appears for Shanghai',async()=>{
  const {makeMahjongTimeline,STICK_MS,riichiStickPose}=await timing;
  let at=1000;
  const flow=makeMahjongTimeline({now:()=>at,reduced:()=>false});
  const initial=view();flow.update(initial);assert.equal(flow.frame().sticks.length,0);
  const declared=view({revision:11,cue:{action:'riichi',seat:0,id:11},seats:[seat(0,{riichi:true,points:24000}),...initial.seats.slice(1)]});
  flow.update(declared);assert.deepEqual(flow.frame().sticks,[{seat:0,progress:0}]);
  at+=STICK_MS/2;
  flow.update({...declared,revision:12,selfSeat:-1});
  assert.deepEqual(flow.frame().sticks,[{seat:0,progress:.5}]);
  const {RIICHI_STICK_LANE}=await model;
  assert.ok(riichiStickPose(.5,RIICHI_STICK_LANE,2.47).z<2.47);
  at+=STICK_MS;
  assert.deepEqual(flow.frame().sticks,[{seat:0,progress:1}]);
  flow.update({...initial,revision:15,handNumber:3});assert.equal(flow.frame().sticks.length,0);
  flow.update({...declared,revision:16,game:'shanghai',handNumber:3});assert.equal(flow.frame().sticks.length,0);
});

test('shared winner time uses the public hand plus one raised tile and deduplicates repeats',async()=>{
  const {makeMahjongTimeline,winningTilePose,REVEAL_MS}=await timing;
  let at=3000;
  const boards=Array.from({length:2},()=>makeMahjongTimeline({now:()=>at,reduced:()=>false}));
  const initial=view({hand:['z7','z7']});
  boards.forEach(t=>t.update(initial));
  const one={winner:0,from:null,hand:['m0','p4','z5','z5'],winTile:'m0',melds:['s1111'],yaku:['自摸']};
  const first={...initial,revision:11,settling:true,result:[one]};
  boards[0].update(first);at+=50;boards[1].update(first);
  assert.deepEqual(boards[0].frame(),boards[1].frame());
  assert.equal(boards[0].frame().delay,REVEAL_MS-50);
  let winner=boards[0].frame().winners[0];
  assert.deepEqual(winner.tiles.map(t=>t.code),['m0','p4','z5','z5','m0']);
  assert.deepEqual(winner.tiles.filter(t=>t.winning).map(t=>t.code),['m0']);
  assert.ok(winningTilePose(winner.progress,0,false).angle>0);
  at+=910;
  const double={...first,revision:12,result:[one,{winner:1,from:2,hand:['s5'],winTile:'p2'}]};
  boards[0].update(double);
  const [a,b]=boards[0].frame().winners;
  assert.ok(a.tileRaised);assert.equal(b.tileRaised,false);assert.equal(b.progress,0);
  assert.ok(winningTilePose(a.progress,4,true).lift>0);
  at+=REVEAL_MS;
  boards[0].update({...double,selfSeat:-1});
  assert.equal(boards[0].frame().delay,0);
  assert.deepEqual(boards[0].frame().winners.map(w=>w.seat),[0,1]);
  assert.ok(boards[0].frame().winners.every(w=>w.tileRaised&&w.progress===1));
});

test('reconnect and reduced motion snap to public terminal state; flowers and draws reveal no concealed tiles',async()=>{
  const {makeMahjongTimeline}=await timing;
  let reduced=false;
  const flow=makeMahjongTimeline({now:()=>0,reduced:()=>reduced});
  const initial=view();flow.update(initial);
  const eight={...initial,game:'shanghai',revision:11,settling:true,reconnected:true,
    result:[{winner:0,from:null,winTile:null,hand:[],yaku:['八花齐']}]};
  flow.update(eight);
  assert.deepEqual(flow.frame().winners.map(w=>[w.progress,w.flowers,w.tiles,w.tileRaised]),[[1,true,[],false]]);
  assert.equal(flow.frame().delay,0);
  flow.update({...eight,revision:13,handNumber:3,result:[{winner:null,name:'荒庄'}]});
  assert.deepEqual(flow.frame().winners,[]);
  const other=makeMahjongTimeline({now:()=>0,reduced:()=>reduced});other.update(initial);
  other.update({...initial,revision:16,settling:true,result:[{winner:1,hand:['z5'],winTile:'r99'}]});
  assert.ok(other.frame().moving);
  reduced=true;
  assert.equal(other.frame().delay,0);
  assert.equal(other.frame().winners[0].tileRaised,false);
});

test('actual physical table handles exposure, static world seats, and replay without DOM or hidden tile data',async t=>{
  const original=global.document;
  t.after(()=>{if(original===undefined)delete global.document;else global.document=original;});
  global.document={createElement(){
    const calls=[];
    const ctx=new Proxy({fillStyle:'#000',strokeStyle:'#000',font:'10px sans-serif',lineWidth:1,
      createRadialGradient:()=>({addColorStop(){}}),
      measureText:()=>({actualBoundingBoxAscent:40,actualBoundingBoxDescent:0})},
      {get(target,key){return target[key]??((...args)=>calls.push([key,args,ctx.fillStyle,ctx.strokeStyle,ctx.font,ctx.lineWidth]));}});
    return {getContext:()=>ctx,calls};
  }};
  const {SRGBColorSpace}=await import('../src/client/vendor/three.module.js');
  const {createMahjongTable,tileArt}=await import('../src/games/mahjong/client/mahjongTable3d.js');
  const meshesFor=(code,game)=>meshesForRaster(tileArt(code,game,{supersample:true}));
  function meshesForRaster(raster){
    const meshes=[];
    table.root.traverse(mesh=>{if(mesh.material?.map?.image===raster)meshes.push(mesh);});
    return meshes;
  }
  const table=createMahjongTable();t.after(()=>table.close());
  const riichi=view({dora:['z4'],hand:['m0','z1','m9'],seats:[seat(0,{riichi:true,points:24000}),
    seat(1,{river:['m0','m5','z1'],riverSlots:['m0','m5','z1']}),seat(2,{melds:['m123-']}),seat(3,{hand:['p9']})]});
  table.update(riichi,{privateSeat:true});table.frame(performance.now());
  const seated=table.presentation();
  assert.deepEqual(seated.sticks,[{seat:0,progress:1}]);
  assert.equal(seated.doraCount,2,'public red five and z1 only: ordinary m5, indicator, and private hand must not add marks');
  for(const code of ['m0','m5','z1','m1','m2','m3']){
    const faces=meshesFor(code,'riichi');
    assert.equal(faces.length,1,'each public discard or meld tile uses its standard face');
    const {map,toneMapped}=faces[0].material;
    assert.deepEqual([map.image.width,map.image.height],[384,512]);
    assert.equal(map.colorSpace,SRGBColorSpace);
    assert.equal(map.anisotropy,8);
    assert.equal(toneMapped,false);
  }
  assert.equal(meshesFor('m9','riichi').length,0,'the local hand stays off the physical table');
  assert.equal(meshesFor('p9','riichi').length,0,'an opponent hand cannot supply a world face');
  for(const [game,codes] of [['riichi',['m5','m0','z5','s1','s8','p9']],['shanghai',['z5','z7','f1']]]){
    for(const code of codes){
      const standard=tileArt(code,game), detailed=tileArt(code,game,{supersample:true});
      assert.deepEqual(detailed.calls[0].slice(0,2),['scale',[2,2]]);
      assert.deepEqual(detailed.calls.slice(1),standard.calls,'both rasters use identical fonts, strokes, colors and geometry');
    }
  }
  assert.deepEqual(seated.exposed.find(s=>s.seat===2),{seat:2,count:3,rows:1,rightAligned:true});
  table.update({...riichi,selfSeat:-1},{privateSeat:false});
  assert.deepEqual(table.presentation().sticks,seated.sticks);
  assert.deepEqual(table.presentation().exposed,seated.exposed);
  const shanghai=view({game:'shanghai',config:{variant:'qiao'},roundId:5,revision:21,remaining:91,
    seats:[seat(0,{flowers:['f5','f1'],riichi:true}),seat(1,{river:['z5'],riverSlots:['z5']}),seat(2),seat(3)]});
  table.update(shanghai,{privateSeat:true});
  for(const code of ['f5','f1','z5'])assert.equal(meshesFor(code,'shanghai').length,1);
  assert.equal(meshesFor('z5','riichi').length,0,'Shanghai red dragon uses its game-specific standard artwork');
  assert.equal(table.presentation().wallCount,91);
  assert.deepEqual(table.presentation().sticks,[]);
  assert.equal(table.presentation().doraCount,0);
  table.update({...shanghai,revision:22,remaining:89});
  assert.equal(table.presentation().wallCount,89);
  table.update({...shanghai,settling:true,reconnected:true,revision:23,result:[{winner:2,hand:['p3'],winTile:'m5'}]});
  assert.deepEqual(table.presentation().winners,[{seat:2,progress:1,tileRaised:true,count:2}]);
});


test('three normal river rows, public reveals and exposed groups use the uniform tile footprint',async()=>{
  const {TILE_WIDTH,TILE_DEPTH,DIRECT_TILE_SCALE,WALL_TILE_SCALE,riverLayout,winningLayout,concealedLayout,exposedLayout,wallLayout}=await model;
  assert.deepEqual([TILE_WIDTH,TILE_DEPTH,DIRECT_TILE_SCALE,WALL_TILE_SCALE],[.224,.300,1,.70]);
  for(const length of [1,6,12,18]){
    const river=riverLayout(Array.from({length},(_,i)=>i===0?'m3*':'m9'));
    assert.ok(river.every(t=>t.scale===1));
    assert.deepEqual([river[0].width,river[0].depth],[.312,.236]);
    if(length>1)assert.deepEqual([river[1].width,river[1].depth],[.236,.312]);
  }
  const win=winningLayout(Array.from({length:14},(_,i)=>({code:'s4',winning:i===13})));
  assert.ok(win.every(t=>t.scale===1));
  assert.ok(concealedLayout(14).every(t=>t.scale===1));
  assert.ok(win[13].x-win[12].x>.236);
  assert.ok(exposedLayout(['f5','f1'],['p111=']).every(t=>t.scale===1));
  assert.ok(wallLayout(view({game:'shanghai',remaining:91})).every(t=>t.scale===.70));
});


test('no-wall direct view keeps full near and far concealed rows and the center on screen',async()=>{
  const T=await import('../src/client/vendor/three.module.js');
  const {configureDirectMahjongCamera}=await import('../src/games/mahjong/client/seated.js');
  const {concealedLayout,wallLayout}=await model;
  assert.equal(wallLayout(view({game:'shanghai',remaining:91})).length,91,'the physical table still receives a wall');
  const camera=new T.PerspectiveCamera(33,1,.1,35);
  for(const [w,h] of [[1024,700],[1280,820],[1920,1080]]){
    configureDirectMahjongCamera(camera,w,h);
    const meter=new T.Vector3(0,1.115,0).project(camera);
    // Leave more room below the table for the hand tray than for the top bar.
    assert.ok(meter.y>-.05&&meter.y<.30);
    for(let side=0;side<4;side++)for(const {x,z} of concealedLayout(14)){
      const local=new T.Vector3(x,1.225,z).applyAxisAngle(new T.Vector3(0,1,0),side*Math.PI/2).project(camera);
      assert.ok(Math.abs(local.x)<.98&&Math.abs(local.y)<.98,`direct ${w}x${h} seat ${side}`);
    }
  }
});
