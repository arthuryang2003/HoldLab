import * as T from '../../../client/vendor/three.module.js';
import {BALL_R, POOL_SCALE, FELT_Y, HALF_X, HALF_Z, RAIL_Y} from './geometry.mjs';
import {buildPocketTable,createPocketLayout} from './pocketArt.mjs';
import {beginPocketRoll,advancePocketRoll} from './pocketMotion.mjs';

export const radius=BALL_R, width=1.27, depth=.635, pocketRadius=.061;
export const colors=['#ece9df','#e2a924','#2363ba','#d53236','#79468d','#e28527','#218346','#9a2939','#131521'];
const hex=(n)=>colors[n>8?n-8:n];

export function walnutTexture(){
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=256;
  const ctx=canvas.getContext('2d'), image=ctx.createImageData(1024,256);
  let seed=1801;
  for(let y=0;y<256;y++)for(let x=0;x<1024;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const wave=y+6*Math.sin(x*.008+y*.054)+2*Math.sin(x*.022-y*.07);
    const grain=6*Math.sin(wave*.43)+3*Math.sin(wave*1.25)+3*Math.sin(wave*.12)+(seed>>>29)*.55;
    const i=(y*1024+x)*4;
    image.data[i]=69+grain;image.data[i+1]=39+grain*.65;image.data[i+2]=27+grain*.45;image.data[i+3]=255;
  }
  ctx.putImageData(image,0,0);
  const texture=new T.CanvasTexture(canvas);
  texture.colorSpace=T.SRGBColorSpace;texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.anisotropy=8;
  return texture;
}

function roundedOutline(a,b,r){
  const outline=new T.Shape();
  outline.moveTo(-a+r,-b);outline.lineTo(a-r,-b);outline.quadraticCurveTo(a,-b,a,-b+r);
  outline.lineTo(a,b-r);outline.quadraticCurveTo(a,b,a-r,b);outline.lineTo(-a+r,b);
  outline.quadraticCurveTo(-a,b,-a,b-r);outline.lineTo(-a,-b+r);outline.quadraticCurveTo(-a,-b,-a+r,-b);
  return outline;
}

function roundedRail(w,h,d){
  const outline=roundedOutline(w/2,d/2,Math.min(w,d)*.24);
  const geometry=new T.ExtrudeGeometry(outline,{depth:h-.012,bevelEnabled:true,bevelThickness:.006,bevelSize:.006,bevelSegments:3,curveSegments:7});
  geometry.rotateX(-Math.PI/2);geometry.translate(0,-h/2+.006,0);
  return geometry;
}

export function createPoolArt(){
  const root=new T.Group();root.scale.setScalar(POOL_SCALE);root.position.y=FELT_Y;
  const material=(color,roughness=.64,opts={})=>new T.MeshStandardMaterial({color,roughness,...opts});
  const rail=material(0xffffff,.46,{map:walnutTexture()}), brass=material(0x996d39,.51,{metalness:.35});
  const cushion=material(0x235a46,.91),dark=material(0x090f13),leather=material(0x262320,.82);
  function mesh(geo,mat,x=0,y=0,z=0){
    const m=new T.Mesh(geo,mat);m.position.set(x,y,z);root.add(m);return m;
  }
  function box(w,h,d,mat,x,y,z){return mesh(new T.BoxGeometry(w,h,d),mat,x,y,z);}
  const tex=document.createElement('canvas');tex.width=512;tex.height=256;
  const ctx=tex.getContext('2d');
  const light=ctx.createRadialGradient(240,125,2,256,128,290);
  light.addColorStop(0,'#25775e');light.addColorStop(1,'#174638');
  ctx.fillStyle=light;ctx.fillRect(0,0,512,256);
  let seed=31;
  for(let i=0;i<18000;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    ctx.fillStyle=seed%3?'#fafff409':'#08110c12';
    ctx.fillRect((seed>>>8)%512,(seed>>>21)%256,1,2);
  }
  const feltTex=new T.CanvasTexture(tex);feltTex.colorSpace=T.SRGBColorSpace;feltTex.anisotropy=8;
  const pocketLayout=createPocketLayout(width,depth,HALF_X/POOL_SCALE,HALF_Z/POOL_SCALE);
  const railTop=(RAIL_Y-FELT_Y)/POOL_SCALE,railMark=railTop+.001;
  buildPocketTable({mesh,pockets:pocketLayout,width,depth,railTop,wood:rail,cushion,dark,leather,
    felt:material(0xffffff,.99,{map:feltTex}),liner:material(0xffffff,.95,{vertexColors:true}),backing:material(0x080909),
  });
  mesh(roundedRail(2.73,.08,1.45),rail,0,-.166,0);
  mesh(roundedRail(2.68,.014,1.4),brass,0,-.212,0);
  // The plan view grows; keep the feet at world y=0 and the rail top at the
  // measured height used by the walk collision and cue shaft clearance.
  const floor=-FELT_Y/POOL_SCALE,foot=.015,legBase=floor+foot,legTop=-.219;
  for(const x of [-1.02,1.02])for(const z of [-.47,.47]){
    mesh(new T.CylinderGeometry(.094,.063,legTop-legBase,16),rail,x,(legTop+legBase)/2,z);
    const base=mesh(new T.CylinderGeometry(.065,.069,foot,16),brass,x,floor+foot/2,z);
    base.name='pool-table-foot';
  }
  for(const z of [-1,1])for(const side of [-1,1]){
    box(1.09,.004,.003,brass,side*width/2,.012,z*.737);
    for(const off of [-.355,0,.355]){
      const m=box(.012,.002,.012,brass,side*.65+off,railMark,z*.712);m.rotation.y=Math.PI/4;
    }
  }
  for(const x of [-1,1]){
    box(.003,.004,1.06,brass,x*1.389,.012,0);
    for(const z of [-.33,0,.33]){
      const m=box(.012,.002,.012,brass,x*1.343,railMark,z);m.rotation.y=Math.PI/4;
    }
  }
  const sphere=new T.SphereGeometry(radius,32,20);
  const ballShade=document.createElement('canvas');ballShade.width=64;ballShade.height=64;
  const bc=ballShade.getContext('2d'),gradient=bc.createRadialGradient(32,29,7,32,32,31);
  gradient.addColorStop(0,'#00140fd9');gradient.addColorStop(1,'#00140f00');bc.fillStyle=gradient;bc.fillRect(0,0,64,64);
  const shadeMat=new T.MeshBasicMaterial({map:new T.CanvasTexture(ballShade),transparent:true,depthWrite:false});
  const shadeGeo=new T.PlaneGeometry(.105,.09);
  function ballTexture(id){
    const c=document.createElement('canvas');c.width=512;c.height=256;
    const cc=c.getContext('2d');cc.fillStyle=id>8?colors[0]:hex(id);cc.fillRect(0,0,c.width,c.height);
    if(id>8){cc.fillStyle=hex(id);cc.fillRect(0,83,512,90);}
    if(id>0)for(const x of [128,384]){
      cc.fillStyle='#fffaee';cc.beginPath();cc.ellipse(x,128,33,34,0,0,Math.PI*2);cc.fill();
      cc.fillStyle='#15141b';cc.font='bold 40px Arial';cc.textAlign='center';cc.textBaseline='middle';cc.fillText(String(id),x,130);
    }
    const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.anisotropy=8;return t;
  }
  const balls=Array.from({length:16},(_,id)=>{
    const m=mesh(sphere,material(0xffffff,.21,{map:ballTexture(id)}));
    m.rotation.set(-.3,1.42+id*.29,.3);
    const shade=mesh(shadeGeo,shadeMat);shade.rotation.x=-Math.PI/2;
    m.visible=shade.visible=false;
    return {m,shade,potted:true,roll:null,speed:0};
  });
  let rack;
  const rollAxis=new T.Vector3();
  function rotateBall(m,dx,dz){
    const distance=Math.hypot(dx,dz);
    if(distance>1e-5)m.rotateOnWorldAxis(rollAxis.set(dz,0,-dx).normalize(),distance/radius);
  }
  function update(s,smooth=false,dt=0,age=0){
    const reset=rack!==s?.roundId;rack=s?.roundId;
    const incoming=new Map((s?.balls||[]).map(b=>[b.id,b]));
    for(const [i,{m,shade}] of balls.entries()){
      const b=incoming.get(i),ball=balls[i];
      if(!b){m.visible=shade.visible=false;ball.roll=null;ball.potted=true;continue;}
      if(b.pocketed){
        if(!smooth||reset)ball.roll=null;
        else if(!ball.potted)ball.roll=beginPocketRoll(pocketLayout,b,m.position,ball.speed);
        ball.potted=true;
        const {x,z}=m.position;
        m.visible=!!ball.roll&&advancePocketRoll(ball.roll,dt,m.position);
        if(m.visible)rotateBall(m,m.position.x-x,m.position.z-z);
        else ball.roll=null;
        shade.visible=m.visible&&m.position.y===radius;
        if(shade.visible)shade.position.set(m.position.x+.013,.0006,m.position.z+.009);
        continue;
      }
      const dx=(b.vx||0)*age,dz=(b.vz||0)*age;
      const x=T.MathUtils.clamp(b.x+dx,-width,width),z=T.MathUtils.clamp(b.z+dz,-depth,depth);
      const snap=reset||ball.potted||!m.visible||!smooth,a=snap?1:1-Math.exp(-dt*42);
      const moveX=(x-m.position.x)*a,moveZ=(z-m.position.z)*a;
      if(!snap)rotateBall(m,moveX,moveZ);
      ball.speed=Math.hypot(b.vx||0,b.vz||0);
      m.position.set(m.position.x+moveX,radius,m.position.z+moveZ);
      m.visible=shade.visible=true;shade.position.set(m.position.x+.013,.0006,m.position.z+.009);ball.potted=false;ball.roll=null;
    }
  }
  function close(){
    root.removeFromParent();const resources=new Set();
    root.traverse(o=>{
      if(o.geometry)resources.add(o.geometry);
      if(o.material){resources.add(o.material);if(o.material.map)resources.add(o.material.map);}
    });
    for(const r of resources)r.dispose();
  }
  return {root,update,close,hideStools(){},ballPosition:id=>balls[id].m.position,ballVisible:id=>balls[id].m.visible};
}
