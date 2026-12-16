import * as T from '../../../client/vendor/three.module.js';
import {CENTER_SCORE_MIN_HEIGHT, METER_PIXELS, centerGlyphHeight, makeCenterMeter} from './centerMeter.js';
import { createFelt } from './felt.js';
import { form, tileArt } from './mahjongTable3d.js';
import {CENTER_METER_SIZE,DIRECT_TILE_SCALE,RIICHI_STICK_LANE,TILE_DEPTH,TILE_WIDTH,absoluteSeat,concealedLayout,directExposedLayout,riverLayout,winningLayout} from './tileLayout.js';
import {makeMahjongTimeline,riichiStickPose,winningTilePose} from './presentation.js';
import {isDoraTile,makeDoraGlow,publicDoraTargets,winnerDoraTargets} from './doraHighlights.js';

export function configureDirectMahjongCamera(camera,w,h){
  // A slightly shallower, raised composition keeps the 1:1 tile lanes
  // between the toolbar and the near hand, even when a tile is lifted.
  camera.position.set(0,8.75,8.25);camera.lookAt(0,1,0);
  camera.aspect=w/h;
  camera.fov=2*Math.atan(.258*Math.max(1,1.4/camera.aspect))*180/Math.PI;
  camera.setViewOffset(w,h,0,Math.round(h*.106),w,h);
  camera.updateProjectionMatrix();camera.updateMatrixWorld();
}

// The lounge uses the physical table. This closer view only needs public tiles.
export function makeScene(mount) {
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.setPixelRatio(Math.min(2,Math.max(1.35,devicePixelRatio)));
  mount.append(renderer.domElement);
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(33,1,.1,35);
  camera.position.set(0,9,5);camera.lookAt(0,1,0);
  const felt=createFelt(T);scene.add(felt.root);
  scene.add(new T.HemisphereLight(0xfff7ef,0x8392ac,1.95));
  const key=new T.DirectionalLight(0xfff4dc,1.42);key.position.set(-4,7,-3);scene.add(key);
  const fill=new T.DirectionalLight(0xcadfff,.66);fill.position.set(3,4,4);scene.add(fill);
  const resources=new Set(), keep=o=>(resources.add(o),o);
  const material=color=>keep(new T.MeshStandardMaterial({color,roughness:.34}));
  const ivory=material(0xfff8e9),honey=material(0xff9f32),brass=material(0xaf8957),rim=material(0x17273d);
  const mesh=(parent,geometry,m,x,y,z)=>{
    const o=new T.Mesh(geometry,m);o.position.set(x,y,z);parent.add(o);return o;
  };
  const plane=keep(new T.PlaneGeometry(1,1));
  function flat(parent,m,w,h,x,y,z){
    const o=mesh(parent,plane,m,x,y,z);o.rotation.x=-Math.PI/2;o.scale.set(w,h,1);return o;
  }
  function surface(canvas){
    const map=keep(new T.CanvasTexture(canvas));map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;
    return keep(new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}));
  }
  function canvas(size){const c=document.createElement('canvas');c.width=c.height=size;return c;}
  const display=canvas(METER_PIXELS), screen=surface(display);screen.map.anisotropy=8;
  const shade=canvas(128),ctx=shade.getContext('2d');
  ctx.shadowBlur=9;ctx.shadowColor='#030b22';ctx.fillStyle='#030b22';
  ctx.beginPath();ctx.roundRect(17,17,94,94,12);ctx.fill();
  const shadow=surface(shade);shadow.opacity=.55;
  flat(scene,shadow,2.23,2.23,0,1.032,.04);
  for(const [w,y,m] of [[1.642,1.035,rim],[1.63,1.064,brass],[1.622,1.08,rim]])
    mesh(scene,keep(form(w,w,.13,.022,.009,true)),m,0,y,0);
  const centerDisplay=flat(scene,screen,CENTER_METER_SIZE,CENTER_METER_SIZE,0,1.115,0);
  const center=makeCenterMeter(display,screen.map);
  let emittedCenterScores=null;
  const cap=keep(form(TILE_WIDTH-.012,TILE_DEPTH-.012,.019,.091,.006)),base=keep(form(TILE_WIDTH-.008,TILE_DEPTH-.008,.021,.031,.004));
  const faces=new Map(), highlight=keep(new T.MeshBasicMaterial({color:0x6dffed}));
  let game;
  const sides=Array.from({length:4},(_,i)=>{const g=new T.Group();g.rotation.y=i*Math.PI/2;scene.add(g);return g;});
  const motion=[],publicTiles=[],reveals=[],stickModels=[],timeline=makeMahjongTimeline();
  const stickBody=keep(new T.BoxGeometry(.41,.024,.043)),stickDot=keep(new T.BoxGeometry(.034,.009,.031));
  const stickRed=material(0xa42b36),victory=keep(new T.MeshBasicMaterial({color:0xffcf63,transparent:true,opacity:.7,depthWrite:false}));
  const doraGlow=makeDoraGlow(T);keep(doraGlow.material);
  let riverScale=DIRECT_TILE_SCALE,exposedScale=DIRECT_TILE_SCALE,doraCount=0,selfExposedCount=0;
  // Unlike the physical clubhouse table, direct entry has no wall meshes.
  function tile(parent,p,x,z,scale,{side=false,last=false,slide=false,standing=false,height=0,gold=false,dora=false}={}){
    const g=new T.Group();parent.add(g);
    g.position.set(x,1.045+height,z);g.scale.setScalar(scale);
    if(side)g.rotation.y=Math.PI/2;
    flat(g,shadow,.29,standing?.23:.35,.009,-.009,.02);
    if(last)flat(g,highlight,.236,.312,0,-.004,0);
    const glow=gold?flat(g,victory,.254,.344,0,.001,0):null;
    if(glow)glow.visible=false;
    const model=new T.Group();g.add(model);
    if(standing){model.rotation.x=1.51;model.position.set(0,.154,-.068);}
    mesh(model,base,honey,0,.002,0);mesh(model,cap,standing?honey:ivory,0,.047,0);
    if(!p&&!standing){model.rotation.x=Math.PI;model.position.y=.15;}
    if(p){
      const key=game==='shanghai'?`shanghai:${p}`:p;
      if(!faces.has(key))faces.set(key,surface(tileArt(p,game)));
      flat(model,faces.get(key),TILE_WIDTH-.012,TILE_DEPTH-.016,0,.15,0);
      publicTiles.push({p,model});
      if(dora){
        const glint=flat(model,doraGlow.material,TILE_WIDTH-.012,TILE_DEPTH-.016,0,.153,0);
        glint.renderOrder=2;doraCount++;
      }
    }
    if(slide&&!matchMedia('(prefers-reduced-motion: reduce)').matches)motion.push({model,start:performance.now(),side});
    return {model,glow};
  }
  function pose(now){
    const effects=timeline.frame(now);
    for(const {seat,group} of stickModels){
      const p=riichiStickPose(effects.sticks.find(s=>s.seat===seat)?.progress??1,RIICHI_STICK_LANE,2.47);
      group.position.set(0,1.055+p.lift,p.z);group.rotation.y=p.twist;
    }
    for(const reveal of reveals){
      const effect=effects.winners.find(w=>w.seat===reveal.seat);
      if(!effect)continue;
      if(reveal.flower){reveal.glow.visible=effect.progress>=.48;continue;}
      const p=winningTilePose(effect.progress,reveal.index,reveal.winning);
      reveal.model.position.set(0,p.lift,0);reveal.model.rotation.x=p.angle;
      if(reveal.glow)reveal.glow.visible=p.gold;
    }
    return effects;
  }
  let raf=0,view,previous,closed=false,lastDiscard=null;
  function draw(now){
    raf=0;if(closed)return;
    for(let i=motion.length-1;i>=0;i--){
      const {model,start,side}=motion[i],t=Math.min(1,Math.max(0,(now-start)/225)),u=(1-t)**3;
      model.position.set(side?-.5*u:0,.31*u,side?0:.5*u);model.rotation.x=.38*u;
      if(t===1)motion.splice(i,1);
    }
    const effects=pose(now),doraAnimated=doraCount>0&&doraGlow.update(now);
    renderer.render(scene,camera);
    if(view){
      mount.dataset.renderer='direct';
      mount.dataset.renderedRevision=String(view.revision);
      mount.dataset.wallCount='0';
      mount.dataset.riverScale=String(riverScale);
      mount.dataset.exposedScale=String(exposedScale);
      mount.dataset.selfExposedCount=String(selfExposedCount);
      mount.dataset.doraCount=String(doraCount);
      mount.dataset.doraAnimated=String(doraAnimated);
      mount.dataset.stickCount=String(effects.sticks.length);
      mount.dataset.winningSeats=effects.winners.map(w=>w.seat).join(',');
      mount.dataset.winningProgress=effects.winners.map(w=>w.progress.toFixed(3)).join(',');
      mount.dataset.winningRaised=effects.winners.filter(w=>w.tileRaised).map(w=>w.seat).join(',');
      const centerState=center.state();
      mount.dataset.centerScoresVisible=String(centerState.centerScoresVisible);
      mount.dataset.centerScoreSeats=centerState.centerScores.map(s=>s.seat).join(',');
      mount.dataset.centerWinds=centerState.centerWinds.map(s=>s.wind).join(',');
      mount.dataset.centerFacingSeat=String(centerState.centerFacingSeat);
      if(emittedCenterScores!==centerState.centerScoresVisible){
        emittedCenterScores=centerState.centerScoresVisible;
        mount.dispatchEvent(new CustomEvent('mahjong-center-change',{detail:centerState}));
      }
    }
    if(motion.length||effects.moving||doraAnimated)refresh();
  }
  function refresh(){if(!raf&&!closed)raf=requestAnimationFrame(draw);}
  doraGlow.preference?.addEventListener('change',refresh);
  function arrange(){
    if(!view)return;
    const s=view,self=Math.max(s.selfSeat,0);
    const sameHand=previous&&!s.reconnected&&previous.roundId===s.roundId&&previous.handNumber===s.handNumber&&s.remaining<=previous.remaining&&s.phase==='playing';
    if(!sameHand)lastDiscard=null;
    if(s.lastDiscard)lastDiscard=s.lastDiscard;
    game=s.game;
    const readable=centerGlyphHeight(camera,centerDisplay,1,mount.clientWidth,mount.clientHeight)>=CENTER_SCORE_MIN_HEIGHT;
    center.update(s,self,readable);timeline.update(s);
    const effects=timeline.frame(),doraTargets=publicDoraTargets(s);
    riverScale=exposedScale=DIRECT_TILE_SCALE;doraCount=selfExposedCount=0;
    motion.length=publicTiles.length=reveals.length=stickModels.length=0;
    for(let i=0;i<4;i++){
      const g=sides[i],index=absoluteSeat(i,self),seat=s.seats[index];
      g.clear();

      if(!seat?.uid&&!seat?.bot)continue;
      const river=seat.riverSlots||seat.river;
      const slotsBefore=previous?.seats[index]?.riverSlots??previous?.seats[index]?.river??[];
      riverLayout(river).forEach(({code,x,z,scale,side},j)=>{
        if(!code)return;
        const last=lastDiscard?.seat===index&&lastDiscard.slot===j;
        const slide=sameHand&&previous!==s&&slotsBefore.length<=j;
        riverScale=Math.min(riverScale,scale*DIRECT_TILE_SCALE);
        tile(g,code,x,z,scale*DIRECT_TILE_SCALE,{side,last,slide,dora:isDoraTile(code,doraTargets)});
      });
      const winner=effects.winners.find(w=>w.seat===index);
      const flowers=game==='shanghai'?seat.flowers||[]:[];
      const own=i===0&&s.selfSeat>=0;
      const exposedDora=winner?winnerDoraTargets(s,winner.result):doraTargets;
      const exposed=directExposedLayout(flowers,seat.melds||[],own);
      if(own)selfExposedCount=exposed.length;
      for(const p of exposed){
        const gold=Boolean(winner?.flowers&&p.flower);
        exposedScale=Math.min(exposedScale,p.scale*DIRECT_TILE_SCALE);
        const model=tile(g,p.code,p.x,p.z,p.scale*DIRECT_TILE_SCALE,{side:p.side,gold,dora:isDoraTile(p.code,exposedDora)});
        if(gold)reveals.push({...model,seat:index,flower:true});
      }
      if(winner){
        for(const p of winningLayout(winner.tiles)){
          const model=tile(g,p.code,p.x,p.z,p.scale*DIRECT_TILE_SCALE,{gold:p.winning,dora:isDoraTile(p.code,exposedDora)});
          reveals.push({...model,seat:index,index:p.index,winning:p.winning});
        }
      }else if((i||s.selfSeat<0)&&s.phase==='playing'){
        for(const {x,z,scale} of concealedLayout(seat.count))tile(g,null,x,z,scale*DIRECT_TILE_SCALE,{standing:true});
      }
      if(effects.sticks.some(p=>p.seat===index)){
        const group=new T.Group();g.add(group);stickModels.push({seat:index,group});
        mesh(group,stickBody,ivory,0,0,0);mesh(group,stickDot,stickRed,0,.014,0);
      }
    }
    pose();
    previous=s;refresh();
  }
  function resize(){
    const w=mount.clientWidth,h=mount.clientHeight;if(!w||!h)return;
    renderer.setSize(w,h,false);configureDirectMahjongCamera(camera,w,h);arrange();refresh();
  }
  const observer=new ResizeObserver(resize);observer.observe(mount);resize();
  const tint=keep(new T.MeshBasicMaterial({color:0x54dfd9,transparent:true,opacity:.33,depthWrite:false}));
  return {
    render(s){view=s;arrange();},
    centerState(){return center.state();},
    highlight(p){
      for(const t of publicTiles){
        if(t.p.replace('0','5')===p?.replace('0','5')){
          if(!t.mark)t.mark=flat(t.model,tint,TILE_WIDTH-.012,TILE_DEPTH-.016,0,.154,0);
        }else if(t.mark){t.mark.removeFromParent();t.mark=null;}
      }
      refresh();
    },
    close(){
      closed=true;observer.disconnect();cancelAnimationFrame(raf);felt.close();
      doraGlow.preference?.removeEventListener('change',refresh);
      resources.forEach(r=>r.dispose());renderer.domElement.remove();renderer.dispose();renderer.forceContextLoss();
      for(const key of ['renderer','renderedRevision','wallCount','stickCount','winningSeats','winningProgress','winningRaised','centerScoresVisible','centerScoreSeats','centerWinds','centerFacingSeat','riverScale','exposedScale','selfExposedCount','doraCount','doraAnimated'])delete mount.dataset[key];
    }
  };
}
