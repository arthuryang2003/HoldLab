import * as T from '../../../client/vendor/three.module.js';
import {BALL_R, POOL_SCALE, FELT_Y, HALF_X, HALF_Z, RAIL_Y} from './geometry.mjs';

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

function roundedRail(w,h,d){
  const a=w/2,b=d/2,r=Math.min(w,d)*.24;
  const outline=new T.Shape();
  outline.moveTo(-a+r,-b);outline.lineTo(a-r,-b);outline.quadraticCurveTo(a,-b,a,-b+r);
  outline.lineTo(a,b-r);outline.quadraticCurveTo(a,b,a-r,b);outline.lineTo(-a+r,b);
  outline.quadraticCurveTo(-a,b,-a,b-r);outline.lineTo(-a,-b+r);outline.quadraticCurveTo(-a,-b,-a+r,-b);
  const geometry=new T.ExtrudeGeometry(outline,{depth:h-.012,bevelEnabled:true,bevelThickness:.006,bevelSize:.006,bevelSegments:3,curveSegments:7});
  geometry.rotateX(-Math.PI/2);geometry.translate(0,-h/2+.006,0);
  return geometry;
}

export function createPoolArt(){
  const root=new T.Group();root.scale.setScalar(POOL_SCALE);root.position.y=FELT_Y;
  const material=(color,roughness=.64,opts={})=>new T.MeshStandardMaterial({color,roughness,...opts});
  const rail=material(0xffffff,.46,{map:walnutTexture()}), brass=material(0x996d39,.51,{metalness:.35});
  const cushion=material(0x204b40,.93), dark=material(0x090f13), leather=material(0x241b17,.82);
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
  const pockets=[[-width,-depth],[0,-depth],[width,-depth],[-width,depth],[0,depth],[width,depth]];
  // The cloth uses transparent pixels to leave smooth pocket openings at the shared physics coordinates.
  ctx.globalCompositeOperation='destination-out';ctx.fillStyle='#000';
  const fw=(width+.033)*2,fd=(depth+.034)*2;
  for(const [x,z] of pockets){
    ctx.beginPath();ctx.ellipse((x/fw+.5)*512,(z/fd+.5)*256,pocketRadius/fw*512,pocketRadius/fd*256,0,0,Math.PI*2);ctx.fill();
  }
  const felt=mesh(new T.PlaneGeometry(fw,fd),material(0xffffff,.99,{map:feltTex,alphaTest:.65}));
  felt.rotation.x=-Math.PI/2;
  mesh(roundedRail(2*(HALF_X/POOL_SCALE-.006),.09,2*(HALF_Z/POOL_SCALE-.006)),dark,0,-.084,0);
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
  const railCenter=(RAIL_Y-FELT_Y)/POOL_SCALE-.063/2, railMark=(RAIL_Y-FELT_Y)/POOL_SCALE+.001;
  for(const z of [-1,1])for(const x of [-.65,.65]){
    mesh(roundedRail(1.172,.063,.100),rail,x,railCenter,z*.688);
    mesh(roundedRail(1.125,.023,.036),cushion,x,.012,z*.655);
    box(1.09,.004,.003,brass,x,.012,z*.737);
    for(const off of [-.355,0,.355]){
      const m=box(.012,.002,.012,brass,x+off,railMark,z*.712);m.rotation.y=Math.PI/4;
    }
  }
  for(const x of [-1,1]){
    mesh(roundedRail(.101,.063,1.138),rail,x*1.331,railCenter,0);
    mesh(roundedRail(.032,.023,1.086),cushion,x*1.289,.012,0);
    box(.003,.004,1.06,brass,x*1.389,.012,0);
    for(const z of [-.33,0,.33]){
      const m=box(.012,.002,.012,brass,x*1.343,railMark,z);m.rotation.y=Math.PI/4;
    }
  }
  const liner=material(0x0b0b0b,.95,{side:T.DoubleSide}), backing=material(0x090807);
  for(const [x,z] of pockets){
    const outer=x===0?.101:.107;
    mesh(new T.CylinderGeometry(outer,outer-.012,.11,48,1,true),leather,x,-.039,z);
    const plate=mesh(new T.RingGeometry(.066,outer,48),brass,x,.016,z);
    plate.rotation.x=-Math.PI/2;
    const trim=mesh(new T.TorusGeometry(.073,.012,12,48),leather,x,.025,z);
    trim.rotation.x=Math.PI/2;
    mesh(new T.CylinderGeometry(.067,.045,.083,32,1,true),liner,x,-.023,z);
    mesh(new T.CylinderGeometry(.048,.041,.011,24),backing,x,-.066,z);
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
    return {m,shade,potted:true,fall:1};
  });
  let rack;
  const rollAxis=new T.Vector3();
  function update(s,smooth=false,dt=0,age=0){
    const reset=rack!==s?.roundId;rack=s?.roundId;
    const incoming=new Map((s?.balls||[]).map(b=>[b.id,b]));
    for(const [i,{m,shade}] of balls.entries()){
      const b=incoming.get(i),ball=balls[i];
      if(!b){m.visible=shade.visible=false;continue;}
      if(b.pocketed){
        if(!ball.potted&&smooth&&!reset){ball.fall=0;ball.sink=pockets.reduce((best,p)=>Math.hypot(m.position.x-p[0],m.position.z-p[1])<Math.hypot(m.position.x-best[0],m.position.z-best[1])?p:best);}
        if(ball.sink&&ball.fall<1&&smooth&&!reset){
          ball.fall=Math.min(1,ball.fall+dt*4.8);
          const [x,z]=ball.sink;m.position.x=T.MathUtils.lerp(m.position.x,x,.33);m.position.z=T.MathUtils.lerp(m.position.z,z,.33);
          m.position.y=radius-.13*ball.fall**2;
        }else ball.fall=1;
        m.visible=ball.fall<1;shade.visible=false;ball.potted=true;continue;
      }
      const dx=(b.vx||0)*age,dz=(b.vz||0)*age;
      const x=T.MathUtils.clamp(b.x+dx,-width,width),z=T.MathUtils.clamp(b.z+dz,-depth,depth);
      const snap=reset||ball.potted||!m.visible||!smooth,a=snap?1:1-Math.exp(-dt*42);
      const moveX=(x-m.position.x)*a,moveZ=(z-m.position.z)*a;
      const distance=Math.hypot(moveX,moveZ);
      if(!snap&&distance>1e-5)m.rotateOnWorldAxis(rollAxis.set(moveZ,0,-moveX).normalize(),distance/radius);
      m.position.set(m.position.x+moveX,radius,m.position.z+moveZ);
      m.visible=shade.visible=true;shade.position.set(m.position.x+.013,.0006,m.position.z+.009);ball.potted=false;ball.fall=1;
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
  return {root,update,close,hideStools(){},ballPosition:id=>balls[id].m.position};
}
