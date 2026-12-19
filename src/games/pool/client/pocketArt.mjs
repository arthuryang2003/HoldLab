import * as T from '../../../client/vendor/three.module.js';

const SHELF_D=.027, WELL_JOIN_D=.035, OUTER_ROUND=.03;
const BED_Y=-.039, WELL_FLOOR=-.1255;
const point=(x,z)=>({x,z});
const halfAt=p=>p.halfMouth;
const at=(p,u,v)=>point(p.x+p.ox*u+p.vx*v,p.z+p.oz*u+p.vz*v);
const jaw=(p,u,side)=>at(p,u,side*(halfAt(p)-(u-p.mouthU)*p.slope));

function jawNormal(p,side){
  const nose=jaw(p,p.mouthU,side);
  return p.corner&&Math.abs(nose.x-p.x)<1e-8 ? point(Math.sign(p.x),0) : point(0,Math.sign(p.z));
}
function jawU(p,side,d){
  const n=jawNormal(p,side);
  const du=n.x*(p.ox-side*p.slope*p.vx)+n.z*(p.oz-side*p.slope*p.vz);
  return p.mouthU+d/du;
}
const jawOffset=(p,side,d)=>jaw(p,jawU(p,side,d),side);

export function createPocketLayout(width,depth,halfX,halfZ){
  // Clockwise from overhead, such that the local -v shelf enters each pocket.
  return [[-width,-depth],[0,-depth],[width,-depth],[width,depth],[0,depth],[-width,depth]].map(([x,z])=>{
    const corner=x!==0,k=corner?Math.SQRT1_2:1,ox=Math.sign(x)*k,oz=Math.sign(z)*k;
    const p={x,z,corner,ox,oz,vx:-oz,vz:ox,halfX,halfZ,
      halfMouth:corner?.058:.0645,mouthU:corner?-.058:0,
      fallU:corner?-.024:.004,sinkU:corner?.032:.044,
      slope:Math.tan((corner?7:14)*Math.PI/180),
    };
    const shelfU=jawU(p,1,SHELF_D),shelfV=halfAt(p)-(shelfU-p.mouthU)*p.slope;
    p.shelf=Array.from({length:25},(_,i)=>{
      const t=i/12-1;
      return at(p,p.fallU+(shelfU-p.fallU)*t*t,shelfV*t);
    });
    const joinU=jawU(p,1,WELL_JOIN_D),joinV=halfAt(p)-(joinU-p.mouthU)*p.slope;
    const backU=corner?.111:.094;
    p.back=Array.from({length:33},(_,i)=>{
      const a=i*Math.PI/32,du=(backU-joinU)*Math.sin(a);
      return at(p,joinU+du,(joinV-p.slope*du*.55)*Math.cos(a));
    });
    p.loop=[...p.shelf,...p.back];
    return p;
  });
}

function trace(shape,points){
  for(const [i,{x,z}] of points.entries())shape[i?'lineTo':'moveTo'](x,-z);
  shape.closePath();return shape;
}
function bedOutline(a,b,r){
  const shape=new T.Shape();
  shape.moveTo(-a+r,-b);shape.lineTo(a-r,-b);shape.quadraticCurveTo(a,-b,a,-b+r);
  shape.lineTo(a,b-r);shape.quadraticCurveTo(a,b,a-r,b);shape.lineTo(-a+r,b);
  shape.quadraticCurveTo(-a,b,-a,b-r);shape.lineTo(-a,-b+r);shape.quadraticCurveTo(-a,-b,-a+r,-b);
  return shape;
}
function floorGeometry(points){
  return new T.ShapeGeometry(trace(new T.Shape(),points)).rotateX(-Math.PI/2);
}
function extrude(shape,thickness){
  return new T.ExtrudeGeometry(shape,{depth:thickness,bevelEnabled:false,curveSegments:12}).rotateX(-Math.PI/2);
}

function rearShell(p,width,depth,railTop){
  const radius=.003,bevel=.004;
  const cx=p.x+p.ox*p.sinkU,cz=p.z+p.oz*p.sinkU;
  function outline(inner,outer){
    const end=(side)=>{
      const n=jawNormal(p,side);
      return jawOffset(p,side,(n.x?p.halfX-width:p.halfZ-depth)-outer);
    };
    const qm=end(-1),qp=end(1);
    // Round only the inside of the leather. Taper to zero at the wood joints.
    const points=p.back.map((q,i)=>{
      const t=Math.min(i,p.back.length-1-i,5)/5;
      const k=inner*t*t*(3-2*t)/Math.hypot(q.x-cx,q.z-cz);
      return point(q.x+(q.x-cx)*k,q.z+(q.z-cz)*k);
    });
    points.push(qm);
    if(p.corner){
      const x=Math.sign(p.x)*(p.halfX-outer),z=Math.sign(p.z)*(p.halfZ-outer);
      const xr=x-Math.sign(x)*OUTER_ROUND,zr=z-Math.sign(z)*OUTER_ROUND;
      const onEnd=(q)=>Math.abs(q.x-x)<1e-8?point(x,zr):point(xr,z);
      const a=onEnd(qm),b=onEnd(qp);
      for(let i=0;i<=12;i++){
        const t=i/12,r=1-t;
        points.push(point(r*r*a.x+2*r*t*x+t*t*b.x,r*r*a.z+2*r*t*z+t*t*b.z));
      }
    }
    points.push(qp);return points;
  }
  // The outer edge shares the wood's 4 mm top bevel. The inner edge is a
  // small quarter-round, not a raised lip or a separate decorative band.
  const rings=[[BED_Y,0],[railTop-bevel,0],[railTop-radius,0]];
  for(let i=1;i<=4;i++){
    const a=i*Math.PI/8;
    rings.push([railTop-radius+radius*Math.sin(a),radius*(1-Math.cos(a))]);
  }
  const outlines=rings.map(([y,inner])=>outline(inner,Math.max(0,y-(railTop-bevel))));
  const pos=[],idx=[],n=outlines[0].length;
  const reverse=T.ShapeUtils.area(outlines[0].map(q=>new T.Vector2(q.x,q.z)))<0;
  const tri=(a,b,c,flip=false)=>idx.push(a,flip?c:b,flip?b:c);
  for(const [i,points] of outlines.entries())for(const [j,q] of points.entries()){
    pos.push(q.x,rings[i][0],q.z);
    if(i===outlines.length-1)continue;
    const a=i*n+j,b=a+n,c=i*n+(j+1)%n;
    tri(a,b,c,reverse);tri(c,b,c+n,reverse);
  }
  for(const [i,flip] of [[0,true],[outlines.length-1,false]]){
    const cap=floorGeometry(outlines[i]),v=cap.getAttribute('position'),base=pos.length/3;
    for(let j=0;j<v.count;j++)pos.push(v.getX(j),rings[i][0],v.getZ(j));
    for(let j=0;j<cap.index.count;j+=3)tri(base+cap.index.getX(j),base+cap.index.getX(j+1),base+cap.index.getX(j+2),flip);
    cap.dispose();
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geometry.setIndex(idx);geometry.computeVertexNormals();return geometry;
}

function pocketWell(p){
  const cx=p.x+p.ox*p.sinkU,cz=p.z+p.oz*p.sinkU;
  const rings=[[0,1],[-.011,.997],[-.037,.97],[-.093,.825],[WELL_FLOOR,.75]];
  const shades=[0x174638,0x112521,0x171613,0x10100f,0x080909].map(c=>new T.Color(c));
  const leather=new T.Color(0x23201d),pos=[],rgb=[],idx=[],n=p.loop.length;
  for(const [i,[y,f]] of rings.entries()){
    for(const [j,q] of p.loop.entries()){
      const color=i===0&&(j===0||j>=p.shelf.length-1)?leather:shades[i];
      pos.push(cx+(q.x-cx)*f,y,cz+(q.z-cz)*f);rgb.push(color.r,color.g,color.b);
      if(i===rings.length-1)continue;
      const a=i*n+j,b=a+n,c=i*n+(j+1)%n;
      idx.push(a,c,b,b,c,c+n);
    }
  }
  const wall=new T.BufferGeometry();
  wall.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  wall.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
  wall.setIndex(idx);wall.computeVertexNormals();
  const f=rings[rings.length-1][1];
  const floor=floorGeometry(p.loop.map(q=>point(cx+(q.x-cx)*f,cz+(q.z-cz)*f)));
  return {wall,floor};
}

// Form the long straight wooden and cloth profiles between the same two facing
// planes. Each planar facet has independent normals, including the nose bevels.
function railPrism(a,b,n,profile){
  const sideAt=p=>Math.sign((b.x-a.x)*p.vx+(b.z-a.z)*p.vz)*(a===p?1:-1);
  const sideA=sideAt(a),sideB=sideAt(b);
  const ends=[a,b].map((p,j)=>profile.map(([d,y])=>{
    const q=jawOffset(p,j?sideB:sideA,d);
    return new T.Vector3(q.x,y,q.z);
  }));
  const profile2=profile.map(([d,y])=>new T.Vector2(d,y));
  const orient=T.ShapeUtils.area(profile2)>0?1:-1;
  const triangles=T.ShapeUtils.triangulateShape(profile2,[]);
  const positions=[],uv=[];
  function tri(a,b,c,normal){
    if(b.clone().sub(a).cross(c.clone().sub(a)).dot(normal)<0)[b,c]=[c,b];
    for(const v of [a,b,c]){
      positions.push(v.x,v.y,v.z);
      uv.push(.5+(n.x?v.z:v.x)*.42,.5+(v.y+n.x*v.x+n.z*v.z)*3.2);
    }
  }
  for(let i=0;i<profile.length;i++){
    const j=(i+1)%profile.length,[d1,y1]=profile[i],[d2,y2]=profile[j];
    const normal=new T.Vector3(n.x*(y2-y1),d1-d2,n.z*(y2-y1)).multiplyScalar(orient);
    tri(ends[0][i],ends[0][j],ends[1][i],normal);
    tri(ends[0][j],ends[1][j],ends[1][i],normal);
  }
  const axis=new T.Vector3(n.x?0:b.x-a.x,0,n.x?b.z-a.z:0);
  for(const [i,j,k] of triangles){
    tri(ends[1][i],ends[1][j],ends[1][k],axis);
    tri(ends[0][i],ends[0][j],ends[0][k],axis.clone().negate());
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geo.computeVertexNormals();return geo;
}

export function buildPocketTable({mesh,pockets,width,depth,railTop,felt,wood,cushion,dark,leather,liner,backing}){
  const {halfX,halfZ}=pockets[0];
  const cloth=floorGeometry(pockets.flatMap(p=>p.shelf));
  const xyz=cloth.getAttribute('position'),uv=cloth.getAttribute('uv');
  for(let i=0;i<uv.count;i++)uv.setXY(i,.5+xyz.getX(i)/(2*(width+SHELF_D)),.5-xyz.getZ(i)/(2*(depth+SHELF_D)));
  mesh(cloth,felt).name='pool-table-felt';
  const bed=bedOutline(halfX,halfZ,OUTER_ROUND);
  for(const p of pockets)bed.holes.push(trace(new T.Path(),p.loop));
  mesh(extrude(bed,.09),dark,0,BED_Y-.09,0).name='pool-table-bed';
  for(const p of pockets){
    const {wall,floor}=pocketWell(p);
    mesh(wall,liner).name='pool-table-pocket-liner';
    mesh(floor,backing,0,WELL_FLOOR,0).name='pool-table-pocket-bottom';
    mesh(rearShell(p,width,depth,railTop),leather).name='pool-table-pocket-back';
  }
  const links=[[0,1],[1,2],[2,3],[3,4],[4,5],[5,0]];
  for(const [i,j] of links){
    const a=pockets[i],b=pockets[j],n=a.z===b.z?point(0,Math.sign(a.z)):point(Math.sign(a.x),0);
    const d=n.x?halfX-width:halfZ-depth;
    // Share the exact wood/rubber boundary through the angled jaw face: a
    // point on either end cap belongs to only one of the two materials.
    const join=[[.029,.024],[.033,railTop-.002],[.036,railTop]];
    const woodProfile=[[.029,BED_Y],[d,BED_Y],[d,railTop-.004],[d-.004,railTop],...join.slice().reverse()];
    const rubberProfile=[[.011,-.006],[.029,-.006],...join,[.023,railTop-.001],[.009,.039],[.003,.0385],[0,.0363],[.002,.032],[.006,.020],[.011,.007]];
    mesh(railPrism(a,b,n,woodProfile),wood).name='pool-table-rail';
    mesh(railPrism(a,b,n,rubberProfile),cushion).name='pool-table-cushion';
  }
}
