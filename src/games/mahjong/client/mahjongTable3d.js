import * as T from '../../../client/vendor/three.module.js';

import {tileArt, tileName, winds} from './tileArt.js';
import {CENTER_METER_SIZE, RIICHI_STICK_LANE, TILE_DEPTH, TILE_WIDTH, concealedLayout, exposedLayout, meldTiles, riverLayout, wallLayout, winningLayout} from './tileLayout.js';
import {makeMahjongTimeline, riichiStickPose, winningTilePose} from './presentation.js';
import {isDoraTile,makeDoraGlow,publicDoraTargets,winnerDoraTargets} from './doraHighlights.js';
import {CENTER_SCORE_MIN_HEIGHT, METER_PIXELS, centerGlyphHeight, makeCenterMeter} from './centerMeter.js';
export {tileArt, tileName, winds, meldTiles};

function roundedPath(s,w,d,r,clip=false){
  const x=w/2, z=d/2;
  s.moveTo(-x+r,-z); s.lineTo(x-r,-z);
  const corner=(a,b,c,e)=>clip?s.lineTo(c,e):s.quadraticCurveTo(a,b,c,e);
  corner(x,-z,x,-z+r);s.lineTo(x,z-r);corner(x,z,x-r,z);s.lineTo(-x+r,z);corner(-x,z,-x,z-r);s.lineTo(-x,-z+r);corner(-x,-z,-x+r,-z);
  return s;
}
export function form(w,d,r,h,bevel=.03,clip=false,hole=0){
  const s=roundedPath(new T.Shape(),w,d,r,clip);
  if(hole)s.holes.push(roundedPath(new T.Path(),hole,hole,r*.75));
  const g=new T.ExtrudeGeometry(s,{depth:h,bevelEnabled:bevel>0,bevelThickness:bevel,bevelSize:bevel,bevelSegments:2,curveSegments:5});g.rotateX(-Math.PI/2);return g;
}

export function createMahjongTable(){
  const root=new T.Group(), geometries=new Set(), materials=new Set(), textures=new Set();root.name='Northlight automatic riichi table';
  const geom=g=>(geometries.add(g),g), mat=(color,roughness=.52,metalness=0,other={})=>{const m=new T.MeshStandardMaterial({color,roughness,metalness,...other});materials.add(m);return m;};
  const use=(parent,g,m,x=0,y=0,z=0)=>{const o=new T.Mesh(g,m);o.position.set(x,y,z);o.castShadow=true;o.receiveShadow=true;parent.add(o);return o;};
  const gx=(w,h,d)=>geom(new T.BoxGeometry(w,h,d));const box=(p,m,w,h,d,x,y,z)=>use(p,gx(w,h,d),m,x,y,z);
  const enamel=mat(0x2a2525,.31,.33), rail=mat(0x42312a,.36,.24), gold=mat(0xc2a574,.36,.67), dark=mat(0x111c22,.47,.30), velvet=mat(0x1d324e,.92), ivory=mat(0xfff3df,.26), back=mat(0xf29f36,.37), nickel=mat(0x777d76,.35,.65);
  const c=document.createElement('canvas');c.width=c.height=256;const cc=c.getContext('2d');cc.fillStyle='#214469';cc.fillRect(0,0,256,256);
  let seed=17;for(let i=0;i<16000;i++){seed=(seed*16807)%2147483647;const x=seed%256;seed=(seed*16807)%2147483647;const y=seed%256;cc.fillStyle=i%2?'#bfd9ff1c':'#06132b24';cc.fillRect(x,y,.9,1.7);}
  cc.strokeStyle='#c4d9f419';cc.lineWidth=.8;
  for(let y=0;y<256;y+=8){cc.beginPath();cc.moveTo(0,y+.5);cc.lineTo(256,y+.5);cc.stroke();}
  const cloth=new T.CanvasTexture(c);cloth.wrapS=cloth.wrapT=T.RepeatWrapping;cloth.repeat.set(1.4,1.4);cloth.colorSpace=T.SRGBColorSpace;textures.add(cloth);
  const felt=mat(0xffffff,.93,0,{map:cloth,bumpMap:cloth,bumpScale:.013});
  const layout=globalThis.HoldLabProtocol?.CLUB_LAYOUT;
  const tableScale=layout?.mahjongTable?.scale??1.22, chair=layout?.chair??3.82;
  function layered(w,d,r,h,y,m,b=.03,hole=0){return use(root,geom(form(w*tableScale,d*tableScale,r*tableScale,h,b,false,hole*tableScale)),m,0,y,0);}
  layered(2.53,2.53,.55,.085,.045,dark,.035);
  layered(2.34,2.34,.47,.037,.148,gold,.016);
  layered(1.61,1.61,.46,.56,.18,enamel,.060);
  layered(2.20,2.20,.46,.082,.55,dark,.036);
  layered(4.77,4.77,.45,.16,.65,enamel,.060);
  layered(4.96,4.96,.48,.022,.823,gold,.014);
  const outer=((layout?.mahjongTable?.halfWidth??3.07)*2-.102)/tableScale;
  layered(outer,outer,.54,.125,.870,rail,.051,4.66).name='Mahjong outer rail';
  layered(4.83,4.83,.46,.007,1.005,nickel,.006,4.61);
  layered(4.71,4.71,.41,.012,1.013,dark,.006,4.55);
  layered(4.62,4.62,.36,.002,1.030,felt,.002);
  const shadowCan=document.createElement('canvas');shadowCan.width=128;shadowCan.height=128;const sh=shadowCan.getContext('2d');const grad=sh.createRadialGradient(64,64,10,64,64,63);grad.addColorStop(0,'#0009');grad.addColorStop(1,'#0000');sh.fillStyle=grad;sh.fillRect(0,0,128,128);
  const shadowTex=new T.CanvasTexture(shadowCan);textures.add(shadowTex);
  const shadowMat=new T.MeshBasicMaterial({map:shadowTex,transparent:true,depthWrite:false});materials.add(shadowMat);
  use(root,geom(new T.PlaneGeometry(7,7)),shadowMat,0,.008,0).rotation.x=-Math.PI/2;
  const stages=[], trays=[], indicators=[], labels=[];
  const active=new T.MeshBasicMaterial({color:0xf9d392}), inactive=new T.MeshBasicMaterial({color:0x3b5774});materials.add(active);materials.add(inactive);
  function screen(parent,w,d,x,y,z,wide=256,tall=128){
    const cv=document.createElement('canvas');cv.width=wide;cv.height=tall;const map=new T.CanvasTexture(cv);map.colorSpace=T.SRGBColorSpace;textures.add(map);
    const m=new T.MeshBasicMaterial({map});materials.add(m);const mesh=use(parent,geom(new T.PlaneGeometry(w,d)),m,x,y,z);mesh.rotation.x=-Math.PI/2;
    return {cv,map,mesh};
  }
  for(let i=0;i<4;i++){
    const g=new T.Group();g.rotation.y=i*Math.PI/2;root.add(g);
    use(g,geom(form(1.06,.82,.18,.095,.036)),enamel,0,.45,chair);
    use(g,geom(form(1.01,.77,.21,.12,.06)),velvet,0,.56,chair);
    for(const x of [-.37,.37])for(const d of [-.27,.29]){
      const leg=box(g,rail,.075,.48,.075,x,.24,chair+d);leg.rotation.z=Math.sign(x)*.1;
      box(g,gold,.077,.055,.075,x*1.06,.045,chair+d);
    }
    for(const x of [-.37,.37])box(g,enamel,.059,.51,.063,x,.80,chair+.38);
    const backrest=use(g,geom(form(1.13,.17,.08,.39,.085)),velvet,0,.80,chair+.44);backrest.rotation.x=.10;
    box(g,dark,1.41,.014,.158,0,1.034,2.91);box(g,gold,.93,.017,.015,0,1.046,2.995);
    use(g,geom(form(.78,.174,.055,.021,.010)),enamel,1.72,1.046,2.89);
    box(g,gold,.59,.011,.018,1.72,1.075,2.90);
    for(const x of [-1,1])box(g,gold,.42,.010,.016,x*2.07,1.037,2.84);
    indicators.push(box(g,inactive,.34,.015,.024,0,1.04,2.81));
    labels.push(screen(g,1.37,.143,0,1.047,2.911,384,56));
    const stage=new T.Group();g.add(stage);stages.push(stage);
    const tray=new T.Group();g.add(tray);trays.push(tray);
  }
  const meterSize=CENTER_METER_SIZE;
  layered((meterSize+.022)/tableScale,(meterSize+.022)/tableScale,.20,.016,1.034,gold,.006);
  layered((meterSize+.010)/tableScale,(meterSize+.010)/tableScale,.18,.007,1.050,dark,.004);
  const meter=screen(root,1,1,0,1.063,0,METER_PIXELS,METER_PIXELS);
  meter.mesh.name='Mahjong center meter';meter.mesh.rotation.order='YXZ';meter.map.anisotropy=8;
  meter.mesh.material.alphaTest=.45;
  meter.mesh.scale.setScalar(meterSize);
  const center=makeCenterMeter(meter.cv,meter.map);
  let centerOrigin=0, centerSeated=false, centerReadable=false;
  const markGeometry=geom(new T.PlaneGeometry(.235,.311));
  const lightPuck=geom(form(TILE_WIDTH-.012,TILE_DEPTH-.012,.018,.059,.006));
  const backing=geom(form(TILE_WIDTH-.008,TILE_DEPTH-.008,.017,.026,.004));
  const faceGeom=geom(new T.PlaneGeometry(TILE_WIDTH-.014,TILE_DEPTH-.016));
  const faceInk=geom(new T.PlaneGeometry(TILE_WIDTH*.94,TILE_DEPTH*.89));
  const tileIvory=mat(0xfff8eb,.26);
  const tileMats=new Map(),publicTiles=[],reveals=[],stickModels=[];
  const timeline=makeMahjongTimeline(),doraGlow=makeDoraGlow(T);
  materials.add(doraGlow.material);
  let doraCount=0,doraAnimated=false;
  const victory=new T.MeshBasicMaterial({color:0xffcf63,transparent:true,opacity:.68,depthWrite:false});materials.add(victory);
  const tint=new T.MeshBasicMaterial({color:0x61e4d9,transparent:true,opacity:.32,depthWrite:false});materials.add(tint);
  let motions=[], signature='', game, focus;
  const rank=code=>code?.replace('0','5');
  function highlight(code){
    focus=rank(code);
    for(const t of publicTiles){
      if(t.rank===focus){
        if(!t.tint){t.tint=use(t.root,faceGeom,tint,0,.102,0);t.tint.rotation.x=-Math.PI/2;}
      }else if(t.tint){t.tint.removeFromParent();t.tint=null;}
    }
  }
  function tile(parent,p,x,z,{height=0,standing=false,side=false,motion=0,scale=1,dora=false}={}){
    const o=new T.Group();parent.add(o);o.position.set(x,1.034+height+(standing?.075:0),z);o.scale.setScalar(scale);
    o.rotation.order='YXZ';
    if(side)o.rotation.y=Math.PI/2;
    if(standing)o.rotation.x=1.06;
    else if(!p){o.rotation.x=Math.PI;o.position.y+=.09*scale;}
    use(o,backing,back);use(o,lightPuck,standing?back:tileIvory,0,.029,0);
    if(p){
      const key=game==='shanghai'?`shanghai:${p}`:p;
      if(!tileMats.has(key)){
        const tex=new T.CanvasTexture(tileArt(p,game,{supersample:true}));
        tex.colorSpace=T.SRGBColorSpace;tex.anisotropy=8;textures.add(tex);
        // Face ink is independent of room lights; mipmaps plus anisotropy keep
        // distant glyphs readable at a shallow angle without rotating a seat.
        const m=new T.MeshBasicMaterial({map:tex,transparent:true,depthWrite:false,toneMapped:false});
        materials.add(m);tileMats.set(key,m);
      }
      const face=use(o,faceInk,tileMats.get(key),0,.100,TILE_DEPTH*.015);face.rotation.x=-Math.PI/2;
      publicTiles.push({rank:rank(p),root:o});
      if(dora){
        const glow=new T.Mesh(faceGeom,doraGlow.material);glow.position.y=.103;glow.rotation.x=-Math.PI/2;
        glow.renderOrder=2;o.add(glow);doraCount++;
      }
    }
    if(motion){motions.push({o,x,y:o.position.y,z,time:performance.now(),amount:motion});o.position.y+=.16;o.position.z+=motion;}
    return o;
  }
  function lcd(screen,background,draw){const cv=screen.cv,c=cv.getContext('2d');c.fillStyle=background;c.fillRect(0,0,cv.width,cv.height);draw(c,cv);screen.map.needsUpdate=true;}
  const stickGeometry=gx(.42,.021,.041),stickMark=gx(.032,.012,.032),redStick=mat(0xa62836,.42);
  let previous,lastDiscard,wallCount=0,riverScale=1,exposedScale=1,exposed=[],visual={sticks:[],winners:[],moving:false};
  function pose(time){
    const current=visual=timeline.frame(time);
    for(const {seat,group} of stickModels){
      const item=current.sticks.find(s=>s.seat===seat);
      if(!item)continue;
      const p=riichiStickPose(item.progress,RIICHI_STICK_LANE,2.47);
      group.position.set(0,1.053+p.lift,p.z);group.rotation.y=p.twist;
    }
    for(const item of reveals){
      const winner=current.winners.find(w=>w.seat===item.seat);
      if(!winner)continue;
      if(item.flower){item.glow.visible=winner.progress>=.48;continue;}
      const p=winningTilePose(winner.progress,item.index,item.winning);
      item.tile.position.y=1.035+p.lift;
      item.tile.rotation.x=p.angle;
      if(item.glow)item.glow.visible=p.gold;
    }
    return current;
  }
  return {root, highlight,
    centerState(){return center.state();},
    presentation(){
      return {wallCount,riverScale,exposedScale,doraCount,doraAnimated,sticks:visual.sticks,winners:visual.winners.map(w=>({seat:w.seat,progress:w.progress,tileRaised:w.tileRaised,count:w.tiles.length})),exposed,...center.state()};
    },
    setCenterViewport(camera,width,height){
      const wasVisible=center.state().centerScoresVisible;
      const readable=centerSeated&&game!=='shanghai'&&centerGlyphHeight(camera,meter.mesh,1,width,height)>=CENTER_SCORE_MIN_HEIGHT-(centerReadable ? .65 : 0);
      if(readable!==centerReadable){centerReadable=readable;center.update(previous,centerOrigin,centerReadable);}
      return wasVisible!==center.state().centerScoresVisible;
    },
    update(view,{privateSeat=false}={}){
      if(!view)return;
      const key=JSON.stringify([view.game,view.revision,view.roundId,view.handNumber,view.selfSeat,view.phase,view.paused,view.turn,view.seats,view.remaining,view.dora,view.lastDiscard,view.result,privateSeat]);
      if(key===signature)return;signature=key;
      game=view?.game;
      const origin=privateSeat&&Number.isInteger(view.selfSeat)&&view.selfSeat>=0&&view.selfSeat<4?view.selfSeat:0;
      if(origin!==centerOrigin||privateSeat!==centerSeated)centerReadable=false;
      centerOrigin=origin;centerSeated=privateSeat;
      meter.mesh.rotation.y=centerOrigin*Math.PI/2;
      center.update(view,centerOrigin,centerReadable);
      timeline.update(view);
      const effects=timeline.frame(),wall=wallLayout(view),doraTargets=publicDoraTargets(view);
      doraCount=0;doraAnimated=false;
      wallCount=wall.length;riverScale=exposedScale=1;exposed=[];reveals.length=stickModels.length=0;
      const sameHand=view.phase==='playing'&&!view.reconnected&&previous&&previous.roundId===view.roundId&&previous.handNumber===view.handNumber
        &&previous.selfSeat===view.selfSeat&&view.remaining<=previous.remaining;
      if(!sameHand)lastDiscard=null;
      if(view?.lastDiscard)lastDiscard=view.lastDiscard;
      publicTiles.length=motions.length=0;
      // The room and its physical table stay on absolute axes as the camera moves.
      for(let index=0;index<4;index++){
        const rel=index,s=view.seats[index],g=stages[index],tray=trays[index];
        const occupied=!!(s?.uid||s?.bot), lit=view?.turn===index&&!view.paused&&occupied;
        g.clear();tray.clear();indicators[rel].material=lit?active:inactive;
        // The seated HUD already provides names and scores; leave the physical
        // inset labels to the walking view, where there is no such HUD.
        labels[rel].mesh.visible=!privateSeat;
        if(!privateSeat)lcd(labels[rel],lit?'#3d465a':'#102238',(c,cv)=>{
          c.fillStyle=lit?'#ffe0a1':'#c4d8ed';c.font='bold 28px sans-serif';c.textBaseline='middle';c.textAlign='left';
          const name=String(s?.name??'空位');
          c.fillText((s?.bot&&/^AI\s*·\s*[东南西北]$/.test(name)?'AI':name).slice(0,14),12,28,247);
          c.textAlign='right';c.fillText(occupied?s.points.toLocaleString('zh-CN'):'—',cv.width-12,28);
        });
        for(const p of wall)if(p.seat===index)tile(g,p.code,p.x,p.z,{height:p.layer*.058,scale:p.scale});
        if(!occupied)continue;
        const river=s.riverSlots||s.river||[], lastSlots=previous?.seats[index]?.riverSlots??previous?.seats[index]?.river??[];
        const riverTiles=riverLayout(river);
        riverTiles.forEach(({code,side,scale,x,z},i)=>{
          if(!code)return;
          riverScale=Math.min(riverScale,scale);
          const mark=lastDiscard?.seat===index&&lastDiscard.slot===i;
          const added=sameHand&&i===river.length-1&&river.length>lastSlots.length&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
          if(mark){
            const marker=use(g,markGeometry,active,x,1.035,z);
            marker.rotation.x=-Math.PI/2;if(side)marker.rotation.z=Math.PI/2;
            marker.scale.setScalar(scale);
          }
          tile(g,code,x,z,{side,scale,motion:added ? .26 : 0,dora:isDoraTile(code,doraTargets)});
        });
        const flowers=game==='shanghai'?s.flowers||[]:[], mine=privateSeat&&view.selfSeat===index;
        const winner=effects.winners.find(w=>w.seat===index);
        const exposedDora=winner?winnerDoraTargets(view,winner.result):doraTargets;
        const open=exposedLayout(flowers,s.melds||[]);
        exposed.push({seat:index,count:open.length,rows:new Set(open.map(p=>p.row)).size,rightAligned:open.every(p=>p.x>0)});
        for(const p of open){
          exposedScale=Math.min(exposedScale,p.scale);
          tile(tray,p.code,p.x,p.z,{side:p.side,scale:p.scale,dora:isDoraTile(p.code,exposedDora)});
          if(winner?.flowers&&p.flower)reveals.push({seat:index,flower:true,glow:winGlow(tray,p)});
        }
        if(winner){
          for(const p of winningLayout(winner.tiles)){
            reveals.push({seat:index,index:p.index,winning:p.winning,tile:tile(g,p.code,p.x,p.z,{scale:p.scale,dora:isDoraTile(p.code,exposedDora)}),glow:p.winning?winGlow(g,p):null});
          }
        }else if(!mine&&view.phase==='playing'){
          for(const {x,z,scale} of concealedLayout(s.count))tile(g,null,x,z,{standing:true,scale});
        }
        if(effects.sticks.some(p=>p.seat===index)){
          const group=new T.Group();tray.add(group);
          boxRiichi(group);stickModels.push({seat:index,group});
        }
      }
      previous=view;
      highlight(focus);pose();

    },
    frame(now){
      const hadMotion=motions.length>0;
      motions=motions.filter(m=>{const t=Math.min(1,Math.max(0,(now-m.time)/270)),k=(1-t)**3;m.o.position.set(m.x,m.y+.16*k,m.z+m.amount*k);return t<1;});
      doraAnimated=doraCount>0&&doraGlow.update(now);
      return pose(now).moving||hadMotion||doraAnimated;
    },
    close(){root.removeFromParent();for(const o of [...geometries,...materials,...textures])o.dispose();root.clear();}
  };
  function boxRiichi(parent){
    use(parent,stickGeometry,ivory,0,0,0);
    use(parent,stickMark,redStick,0,.015,0);
  }
  function winGlow(parent,p){
    const glow=use(parent,markGeometry,victory,p.x,1.04,p.z);
    glow.rotation.x=-Math.PI/2;glow.scale.setScalar(p.scale*1.17);glow.visible=false;
    return glow;
  }
}
