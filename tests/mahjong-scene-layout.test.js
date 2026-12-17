'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const three=import('three');
const model=import('../src/games/mahjong/client/tileLayout.js');
const cameraModel=import('../src/games/mahjong/client/clubCamera.js');
const hud=import('../src/games/mahjong/client/mahjong.js');

function bounds(t){return {left:t.x-t.width/2,right:t.x+t.width/2,front:t.z-t.depth/2,back:t.z+t.depth/2};}
function overlaps(a,b){return a.left < b.right-1e-9&&a.right > b.left+1e-9&&a.front < b.back-1e-9&&a.back > b.front+1e-9;}
function assertSeparated(tiles){
  tiles.forEach((tile,i)=>tiles.slice(i+1).forEach(other=>assert.equal(overlaps(bounds(tile),bounds(other)),false)));
}

test('near, right, opposite, left always map to absolute seat order and spectator has no private seat',async()=>{
  const {absoluteSeat,relativeSeat}=await model;
  assert.deepEqual([0,1,2,3].map(rel=>absoluteSeat(rel,2)),[2,3,0,1]);
  assert.deepEqual([2,3,0,1].map(seat=>relativeSeat(seat,2)),[0,1,2,3]);
  assert.deepEqual([0,1,2,3].map(rel=>absoluteSeat(rel,-1)),[0,1,2,3]);
});

test('multirow rivers retain claim gaps, rotations, and clearance from the other three lanes',async()=>{
  const {riverLayout,immersiveRiverBounds}=await model;
  const slots=Array.from({length:38},(_,i)=>i===4?null:i%5===2?'m4*':'p3');
  const river=riverLayout(slots);
  const threeRows=riverLayout(slots.slice(0,18));
  assert.ok(threeRows.every(tile=>tile.scale===1),'normal river rows should use full-size tiles');
  assert.equal(river[4].code,null);
  assert.equal(river[2].side,true);
  assert.equal(river[2].code,'m4');
  assert.ok(river[2].width>river[2].depth);
  assert.ok(river[12].z>river[6].z);
  for(const tile of river){
    const {left,right,front,back}=bounds(tile);
    assert.ok(left>=-immersiveRiverBounds.halfWidth-1e-9&&right<=immersiveRiverBounds.halfWidth+1e-9);
    assert.ok(front>=immersiveRiverBounds.inner&&back<=immersiveRiverBounds.outer+1e-9);
    assert.ok(front>immersiveRiverBounds.halfWidth);
  }
  assertSeparated(river);
});

test('eight flowers and mixed melds stay separate from rivers and concealed racks',async()=>{
  const {exposedLayout,concealedLayout,immersiveRiverBounds}=await model;
  const flowers=['f5','f1','f2','f3','f4','f6','f7','f8'];
  const exposed=exposedLayout(flowers,['m1111','p2222-','s3333=','z5555+']);
  assert.deepEqual(exposed.filter(t=>t.flower).map(t=>t.code),flowers);
  assert.deepEqual(exposed.slice(8,12).map(t=>t.code),[null,'m1','m1',null]);
  assert.equal(exposed.filter(t=>t.side).length,3);
  const rack=concealedLayout(14);
  assert.equal(rack.length,14);
  assert.equal(rack[0].code,undefined);
  assert.ok(rack.every(t=>Math.abs(t.x)<1.56&&t.z===2.66&&t.scale===1));
  assert.ok(exposed.every(t=>t.scale===1),'physical melds may not be shrunk compared with normal rivers');
  const laneRights=[2.79,2.515,2.085,2.085,2.085];
  assert.equal(new Set(exposed.map(t=>t.row)).size,laneRights.length);
  for(const [row,edge] of laneRights.entries()){
    assert.ok(Math.abs(Math.max(...exposed.filter(t=>t.row===row).map(t=>bounds(t).right))-edge)<1e-9);
  }
  for(const tile of exposed){
    const {left,back}=bounds(tile);
    assert.ok(left>immersiveRiverBounds.halfWidth);
    assert.ok(back<rack[0].z-.10);
  }
  const rotateTiles=seat=>exposed.map(t=>{
    const [x,z]=[[t.x,t.z],[t.z,-t.x],[-t.x,-t.z],[-t.z,t.x]][seat];
    return {...t,x,z,width:seat%2?t.depth:t.width,depth:seat%2?t.width:t.depth};
  });
  assertSeparated([0,1,2,3].flatMap(rotateTiles));
});

test('self exposed tray balances wide groups without splitting a meld',async()=>{
  const {exposedTrayRows,trayTileRatio}=await hud;
  assert.equal(trayTileRatio(1),.70);
  assert.equal(trayTileRatio(2),.58);
  const flowers=[{codes:['f1','f2','f3','f4']},{codes:['f5','f6','f7','f8']}];
  const melds=[{meld:'m1111',codes:Array(4).fill('m1')},...['p2','s3','z5'].map(code=>({codes:Array(4).fill(code),side:true}))];
  const total=[...melds,...flowers];
  assert.deepEqual(exposedTrayRows(13,[{codes:['f5','f1']}]),[[{codes:['f5','f1']}]]);
  assert.deepEqual(exposedTrayRows(14,flowers),[[flowers[0]],[flowers[1]]]);
  const rows=exposedTrayRows(2,total);
  assert.equal(rows.length,2);
  assert.deepEqual(rows.flat(),total,'no group or hidden-kong slot can be lost or reordered');
  const width=row=>row.reduce((n,g)=>n+g.codes.length+(g.side ? .42 : 0)+.2,0);
  assert.ok(Math.abs(width(rows[0])-width(rows[1]))<1.5,'wide rows should balance');
});

test('Shanghai uses fixed anonymous double-layer wall slots at 91, 90, 89, 1 and 0',async()=>{
  const {wallLayout}=await model;
  for(const variant of ['qiao','qing']){
    const config={variant};
    const wall=(remaining,phase='playing')=>wallLayout({game:'shanghai',config,phase,remaining,dora:[]});
    assert.deepEqual(wall(91,'waiting'),[]);
    const full=wall(91);
    assert.equal(full.length,91);
    assert.equal(full.at(-1).layer,0);
    for(const remaining of [90,89,1,0])assert.deepEqual(wall(remaining),full.slice(0,remaining));
    assert.equal(full.filter(x=>x.layer===1).length,45);
    assert.ok(full.every(p=>p.code===null));
    assert.deepEqual(full.slice(0,2).map(({seat,column,layer})=>[seat,column,layer]),[[0,0,0],[0,0,1]]);
  }
});

test('all seats use a centered close view with the near wall clear of the local head',async()=>{
  const {fitClubMahjongCamera}=await cameraModel;
  const {PerspectiveCamera,Vector3}=await three;
  const rotate=(x,z,i)=>[[x,z],[z,-x],[-x,-z],[-z,x]][i];
  for(const [w,h] of [[1280,820],[1024,700],[1100,600],[800,720],[640,580],[1920,1080]]){
    for(const seat of [0,1,2,3]){
      const camera=new PerspectiveCamera(44,1,.08,145), label=`${w}x${h} seat=${seat}`;
      fitClubMahjongCamera(camera,w,h,seat);
      const project=(x,y,z)=>{const [px,pz]=rotate(x,z,seat);return new Vector3(px,y,pz).project(camera);};
      const [cx,cz]=rotate(0,1,seat);
      assert.ok(camera.position.x*cx+camera.position.z*cz>0,`${label} stands behind local chair`);
      assert.ok(Math.abs(camera.position.x*cz-camera.position.z*cx)<1e-9,`${label} no lateral offset`);
      assert.deepEqual(camera.up.toArray(),[0,1,0],`${label} world-up view`);
      const left=project(-3.82,2.68,0),right=project(3.82,2.68,0);
      assert.ok(left.x>-.93&&left.x<-.25&&right.x>.25&&right.x<.93,`${label} side occupants`);
      assert.ok(Math.abs(left.x+right.x)<1e-9&&Math.abs(left.y-right.y)<1e-9,`${label} symmetric opponents`);
      const far=project(0,2.12,-3.82), farLabel=project(0,3.112,-3.82);
      assert.ok(far.y<.91&&far.y>.35&&(1-farLabel.y)*h/2>49,`${label} opposite head and name`);
      const chair=project(0,2.15,3.82), center=project(0,1.1,0);
      assert.ok(Math.abs(chair.x)<1e-9&&Math.abs(center.x)<1e-9,`${label} actor and table align dead center`);
      const rails=[-3.07,3.07].map(x=>project(x,1.035,3.07));
      const minTableWidth=h<680&&w/h>1.55?.72:.75;
      for(const near of rails)assert.ok(Math.abs(near.x)>=minTableWidth&&Math.abs(near.x)<=.85&&near.y>-.85,`${label} keep the rail in view with short-screen toolbar clearance`);
      assert.ok(Math.abs(rails[0].x+rails[1].x)<1e-9&&Math.abs(rails[0].y-rails[1].y)<1e-9,`${label} horizontal near rail`);
    }
  }
});

test('actual full-size avatar ears keep clear of the near wall, including during seated recoil',async t=>{
  const {createSeatedAnimalSet}=await import('../src/client/scene3d.js');
  const T=await import('../src/client/vendor/three.module.js');
  const {fitClubMahjongCamera}=await cameraModel;
  const oldDocument=global.document;
  t.after(()=>{if(oldDocument===undefined)delete global.document;else global.document=oldDocument;});
  const context=new Proxy({createRadialGradient:()=>({addColorStop(){}}),createLinearGradient:()=>({addColorStop(){}}),
    measureText:()=>({width:180})},{get:(target,key)=>target[key]??(()=>{})});
  global.document={createElement:()=>({getContext:()=>context})};
  const avatars=createSeatedAnimalSet();t.after(()=>avatars.close());
  const cameras=[[1024,700],[1280,820],[1920,1080]].map(([w,h])=>{
    const camera=new T.PerspectiveCamera();fitClubMahjongCamera(camera,w,h,0);
    const wall=new T.Vector3(0,1.27,2.24).project(camera).y;
    return {w,h,camera,wall};
  });
  for(const kind of ['bear','shark','lion','shiba','fox','rabbit']){
    avatars.set(0,kind,kind);
    const actor=avatars.get(0);
    assert.equal(actor.root.scale.x,.90);
    for(const recoilMs of [0,85,170,260]){
      avatars.animateHits(new Map([[0,recoilMs]]),0);
      actor.root.updateMatrixWorld(true);
      const crowns=Array(cameras.length).fill(-Infinity),point=new T.Vector3();
      actor.headGroup.traverse(mesh=>{
        const position=mesh.geometry?.getAttribute('position');if(!position)return;
        for(let i=0;i<position.count;i++){
          point.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
          for(const [j,{camera}] of cameras.entries())crowns[j]=Math.max(crowns[j],point.clone().project(camera).y);
        }
      });
      for(const [i,{w,h,wall}] of cameras.entries()){
        assert.ok(crowns[i]>-.89&&crowns[i]<wall-56/h,
          `${kind} at ${w}x${h} / recoil ${recoilMs} must keep 28 px between near wall and visible head (NDC ${crowns[i].toFixed(3)})`);
      }
    }
  }
});

test('full-size direct tiles fit all four exposures, with only the local row tucked inward',async()=>{
  const {PerspectiveCamera,Vector3}=await three;
  const {configureDirectMahjongCamera}=await import('../src/games/mahjong/client/seated.js');
  const {DIRECT_TILE_SCALE,DIRECT_SELF_EXPOSED_INSET,directExposedLayout,exposedLayout,riverLayout,concealedLayout}=await model;
  assert.equal(DIRECT_TILE_SCALE,1);
  assert.equal(DIRECT_SELF_EXPOSED_INSET,.28);
  const flowers=['f5','f1','f2','f3','f4','f6','f7','f8'];
  const melds=['m1111','p2222-','s3333=','z5555+'];
  assert.deepEqual(directExposedLayout(flowers,melds),exposedLayout(flowers,melds));
  assert.deepEqual(directExposedLayout(flowers,melds,true),exposedLayout(flowers,melds).map(p=>({...p,z:p.z-.28})));
  for(const [w,h] of [[1024,700],[1280,820],[1920,1080],[640,580]]){
    const camera=new PerspectiveCamera(33,1,.1,35);configureDirectMahjongCamera(camera,w,h);
    // Production HUD: 42px toolbar, bottom 2.25vh, tiles min(6.04vw,
    // 11.8vh)*1.39, plus up to 24px for the selected hand tile.
    const raisedHandTop=h-h*.0225-Math.min(w*.0604,h*.118)*1.39-24;
    for(let side=0;side<4;side++){
      const tiles=[...directExposedLayout(flowers,melds,side===0),...riverLayout(Array(22).fill('m2'))];
      if(side)tiles.push(...concealedLayout(14).map(p=>({...p,width:.236,depth:.20,standing:true})));
      for(const t of tiles){
        for(const x of [t.x-t.width/2,t.x+t.width/2])for(const z of [t.z-t.depth/2,t.z+t.depth/2]){
          const [a,b]=[[x,z],[z,-x],[-x,-z],[-z,x]][side];
          for(const y of [1.035,t.standing?1.36:1.20]){
            const p=new Vector3(a,y,b).project(camera),screenY=(1-p.y)*h/2;
            assert.ok(Math.abs(p.x)<.99&&screenY>=52&&screenY<=raisedHandTop-12,
              `${w}x${h} side=${side}: x=${p.x.toFixed(3)}, y=${screenY.toFixed(1)}, lifted hand=${raisedHandTop.toFixed(1)}`);
          }
        }
      }
    }
  }
});

test('Dora follows each suit or honor cycle, including red-five equivalents',async()=>{
  const {nextDora,publicDoraTargets,isDoraTile}=await import('../src/games/mahjong/client/doraHighlights.js');
  assert.deepEqual(['m4','m9','m0','z4','z7','p9','s9','f1','z0',null].map(nextDora),
    ['m5','m1','m6','z1','z5','p1','s1',null,null,null]);
  const targets=publicDoraTargets({dora:['m4','z4','z7']});
  assert.deepEqual([...targets],['m5','z1','z5']);
  for(const code of ['m0','m5','z1','z5'])assert.equal(isDoraTile(code,targets),true);
  for(const code of ['m4','m6','z4','z7',null])assert.equal(isDoraTile(code,targets),false);
  const different=publicDoraTargets({dora:['m0','p1']});
  assert.deepEqual([...different],['m6','p2']);
  assert.equal(isDoraTile('m0',different),true);
  assert.equal(isDoraTile('p0',different),true);
  assert.equal(isDoraTile('s0',publicDoraTargets({dora:[]})),true);
  assert.equal(isDoraTile('m5',different),false);
  assert.equal(isDoraTile('m0',publicDoraTargets(null)),false);
  const shanghai=publicDoraTargets({game:'shanghai',dora:['m4']});
  assert.equal(shanghai.size,0);assert.equal(isDoraTile('m0',shanghai),false);
});

test('only the published Riichi winner uses their ura indicators',async()=>{
  const {winnerDoraTargets,isDoraTile}=await import('../src/games/mahjong/client/doraHighlights.js');
  const win={winner:0,ura:['p9']}, other={winner:2,ura:['s9']};
  const normal={settling:true,dora:['m4'],result:[win,other],seats:[{riichi:true},{},{riichi:true},{}]};
  assert.equal(isDoraTile('p1',winnerDoraTargets(normal,win)),true);
  assert.equal(isDoraTile('s1',winnerDoraTargets(normal,win)),false);
  assert.equal(isDoraTile('p1',winnerDoraTargets(normal,other)),false);
  assert.equal(isDoraTile('s1',winnerDoraTargets(normal,other)),true);
  assert.deepEqual([...winnerDoraTargets({...normal,settling:false},win)],['m5']);
  assert.deepEqual([...winnerDoraTargets(normal,{...win})],['m5']);
  assert.deepEqual([...winnerDoraTargets({...normal,seats:[{},...normal.seats.slice(1)]},win)],['m5']);
  assert.equal(winnerDoraTargets({...normal,game:'shanghai'},win).size,0);
});

test('Dora material keeps a neutral white rim when reduced motion is requested',async()=>{
  const T=await three,{makeDoraGlow}=await import('../src/games/mahjong/client/doraHighlights.js');
  const preference={matches:false},glow=makeDoraGlow(T,preference);
  assert.match(glow.material.fragmentShader,/gl_FragColor=vec4\(vec3\(0\.94\+0\.06\*band\)/,'RGB shares one neutral intensity');
  assert.equal(glow.update(590),true);
  const first=glow.material.uniforms.phase.value;
  assert.equal(glow.update(790),true);
  assert.notEqual(glow.material.uniforms.phase.value,first);
  preference.matches=true;assert.equal(glow.update(1000),false);
  assert.equal(glow.material.uniforms.animated.value,0);
  assert.equal(glow.material.uniforms.phase.value,-1);
  glow.material.dispose();
});

test('club scores clear the far-edge reading threshold',async()=>{
  const {centerGlyphHeight,CENTER_SCORE_MIN_HEIGHT}=await import('../src/games/mahjong/client/centerMeter.js');
  const {PerspectiveCamera,Object3D}=await three,{fitClubMahjongCamera}=await cameraModel;
  const {CENTER_METER_SIZE}=await model;
  const meter=new Object3D();meter.scale.setScalar(CENTER_METER_SIZE);meter.rotation.x=-Math.PI/2;meter.position.y=1.04;
  for(const [w,h] of [[1024,700],[1280,820],[1920,1080]]){
    const camera=new PerspectiveCamera();fitClubMahjongCamera(camera,w,h);
    const pixels=centerGlyphHeight(camera,meter,1,w,h);
    assert.ok(pixels>=CENTER_SCORE_MIN_HEIGHT,w+' score height '+pixels);
  }
});
