import * as T from '../../../client/vendor/three.module.js';
import {depth,radius,width} from './art.js';
import {predictContact} from './pointer.mjs';

const rules={depth,radius,width};
const trailMs=380, maxSampleGap=140, maxStep=.24, minStep=.001;
const maxSegments=18, maxVertices=2*2*maxSegments;
const onCloth=b=>!b?.pocketed&&Number.isFinite(b?.x)&&Number.isFinite(b?.z);
const ball=(view,id)=>view.balls[id]?.id===id?view.balls[id]:view.balls.find(b=>b.id===id);
const position=count=>new T.Float32BufferAttribute(count*3,3).setUsage(T.DynamicDrawUsage);
const geometry=p=>new T.BufferGeometry().setAttribute('position',p);

export function createRemotePaths(tableRoot){
  const root=new T.Group(), guide=new T.Group();
  root.name='Pool remote paths';guide.name='Pool remote aiming guide';guide.visible=false;
  const green=new T.Line(geometry(position(2)),new T.LineBasicMaterial({color:0xcaffdf,opacity:.68,transparent:true,depthWrite:false}));
  const gold=new T.Line(geometry(position(2)),new T.LineDashedMaterial({color:0xffcc74,dashSize:.024,gapSize:.018,transparent:true,opacity:.72,depthWrite:false}));
  const ring=new T.Mesh(new T.RingGeometry(radius*.83,radius,36),new T.MeshBasicMaterial({color:0xe9ffde,transparent:true,opacity:.77,side:T.DoubleSide,depthWrite:false}));
  green.name='Pool remote cue aim';gold.name='Pool remote object aim';ring.name='Pool remote contact ring';
  const distances=new T.Float32BufferAttribute(2,1).setUsage(T.DynamicDrawUsage);
  gold.geometry.setAttribute('lineDistance',distances);
  green.frustumCulled=gold.frustumCulled=false;ring.rotation.x=-Math.PI/2;
  guide.add(green,gold,ring);

  const motionPositions=position(maxVertices), motionColors=new T.Float32BufferAttribute(maxVertices*4,4).setUsage(T.DynamicDrawUsage);
  const trail=new T.LineSegments(geometry(motionPositions).setAttribute('color',motionColors),new T.LineBasicMaterial({vertexColors:true,transparent:true,depthWrite:false}));
  trail.name='Pool remote shot trail';trail.frustumCulled=false;trail.visible=false;trail.geometry.setDrawRange(0,0);
  root.add(guide,trail);tableRoot.add(root);

  const cueSegments=[], objectSegments=[];
  const cueColor=new T.Color(0xf1fff4), objectColor=new T.Color(0xffcc74);
  let closed=false, floor, round, mode, self;
  let aimView=null, aimDx=0, aimDz=0, previous=null, previousTime=0, shotUid=null, shotNumber=null, targetId=null;

  function setLine(line,x1,z1,x2,z2,y){
    const p=line.geometry.attributes.position;
    p.setXYZ(0,x1,y,z1);p.setXYZ(1,x2,y,z2);p.needsUpdate=true;
  }
  function updateGuide(view,aim){
    guide.visible=false;
    if(view.phase!=='playing'||view.moving||!aim?.uid||aim.uid===self||aim.uid!==view.seats?.[view.turn]?.uid)return;
    const cue=ball(view,0), length=Math.hypot(aim.dx,aim.dz);
    if(!onCloth(cue)||!Number.isFinite(length)||length<1e-6)return;
    const dx=aim.dx/length,dz=aim.dz/length;
    guide.visible=true;
    if(view===aimView&&dx===aimDx&&dz===aimDz)return;
    aimView=view;aimDx=dx;aimDz=dz;
    const {x,z,target}=predictContact(cue,{dx,dz},view.balls,rules);
    setLine(green,cue.x,cue.z,x,z,.004);
    ring.position.set(x,.004,z);
    gold.visible=false;
    if(target){
      const ox=target.x-x,oz=target.z-z, distance=Math.hypot(ox,oz);
      // Match the local guide length, but stop its tangent at the first rail.
      const wall=predictContact(target,{dx:ox/distance,dz:oz/distance},[],rules);
      const length=Math.min(distance*6,Math.hypot(wall.x-target.x,wall.z-target.z));
      if(length>0){
        setLine(gold,target.x,target.z,target.x+ox/distance*length,target.z+oz/distance*length,.005);
        distances.setX(1,length);distances.needsUpdate=true;gold.visible=true;
      }
    }
  }
  function clearShot(){
    shotUid=shotNumber=targetId=previous=null;
    cueSegments.length=objectSegments.length=0;
    trail.visible=false;trail.geometry.setDrawRange(0,0);
  }
  function movement(view,id){
    const from=ball(previous,id),to=ball(view,id);
    if(!onCloth(from)||!onCloth(to))return null;
    const length=Math.hypot(to.x-from.x,to.z-from.z);
    return length>=minStep&&length<=maxStep?{from,to,length}:null;
  }
  function addSegment(segments,move,now){
    if(!move)return;
    const {from,to,length}=move;
    segments.push({x0:from.x,z0:from.z,x1:to.x,z1:to.z,t0:previousTime,t1:now,length});
    if(segments.length>maxSegments)segments.shift();
  }
  function acceptSample(view,now){
    if(view===previous)return;
    // Finishing may respot a ball straight from the pocket. Never join final,
    // resumed, or distant positions to an old sample.
    if(previous?.moving&&view.moving&&now-previousTime<=maxSampleGap){
      addSegment(cueSegments,movement(view,0),now);
      const hit=view.shot.first;
      if(Number.isInteger(hit)&&hit>0&&targetId!==hit){
        targetId=hit;objectSegments.length=0;
      }
      let move=null;
      if(targetId==null){
        // Older senders may omit the first-hit ID. Follow just one ball, chosen
        // from this sample's measured movement, not from an aim projection.
        for(const b of view.balls){
          if(!b.id)continue;
          const candidate=movement(view,b.id);
          if(candidate&&(!move||candidate.length>move.length))move=candidate;
        }
        if(move)targetId=move.to.id;
      }else move=movement(view,targetId);
      addSegment(objectSegments,move,now);
    }
    previous=view;previousTime=now;
  }
  function drawTrail(now){
    let offset=0;
    const alpha=(time,opacity)=>opacity*Math.max(0,1-(now-time)/trailMs)**1.5;
    function draw(segments,maxLength,color,opacity){
      while(segments.length&&now-segments[0].t1>=trailMs)segments.shift();
      for(let i=segments.length-1;i>=0&&maxLength>0;i--){
        const {x0,z0,x1,z1,t0,t1,length}=segments[i];
        const trim=Math.max(0,1-maxLength/length);
        motionPositions.setXYZ(offset,x0+(x1-x0)*trim,.008,z0+(z1-z0)*trim);
        motionColors.setXYZW(offset++,color.r,color.g,color.b,alpha(t0+(t1-t0)*trim,opacity));
        motionPositions.setXYZ(offset,x1,.008,z1);
        motionColors.setXYZW(offset++,color.r,color.g,color.b,alpha(t1,opacity));
        maxLength-=length;
      }
    }
    draw(cueSegments,.48,cueColor,.75);
    draw(objectSegments,.36,objectColor,.65);
    trail.visible=offset>0;trail.geometry.setDrawRange(0,offset);
    if(offset){motionPositions.needsUpdate=true;motionColors.needsUpdate=true;}
  }
  function update(view,aim,now){
    if(closed)return;
    if(!Number.isFinite(now))now=performance.now();
    if(!view?.balls?.length||view.paused||(view.phase!=='playing'&&view.phase!=='finished')){
      guide.visible=false;aimView=null;clearShot();return;
    }
    const viewer=view.seats?.[view.selfSeat]?.uid;
    if(view.floorId!==floor||view.roundId!==round||view.config?.mode!==mode||viewer!==self){
      floor=view.floorId;round=view.roundId;mode=view.config?.mode;self=viewer;
      clearShot();
    }
    updateGuide(view,aim);
    const uid=view.shot?.uid;
    if(!uid||uid===self){if(shotUid)clearShot();return;}
    if(shotUid!==uid||shotNumber!==view.shots){
      clearShot();shotUid=uid;shotNumber=view.shots;
    }
    acceptSample(view,now);
    if(cueSegments.length||objectSegments.length)drawTrail(now);
  }
  function close(){
    if(closed)return;
    closed=true;aimView=null;clearShot();root.removeFromParent();
    root.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  }
  return {update,close};
}
