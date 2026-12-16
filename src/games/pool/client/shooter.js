import * as T from '../../../client/vendor/three.module.js';
import {createPoolCue} from '../../../client/roomArt.js';
import {angleBetween,CUE_LENGTH,tipAt} from './geometry.mjs';

const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const up=v(0,1,0), clamp=T.MathUtils.clamp;
const ARM_HIDE_WEIGHT=.12, CUE_GAP=.065, CUE_RADIUS=.047;

// Slices of the jacket and ellipsoids for the skull, muzzle and ears.
// They are expressed in the production avatar's local units, so the world
// transform below accounts for its actual scale, lean and turning pose.
const chestHull=[[-.43,.09,-.38,.43,.62,.40],[-.36,.62,-.32,.36,.91,.36]];
const headHull=[
  [0,.015,0,.59,.46,.47], [0,-.15,.35,.39,.19,.24],
  [-.25,.47,.015,.28,.39,.18], [.25,.47,.015,.28,.39,.18]
];
function minOnSide(node,hull,normal,origin,sign,ellipsoids=false){
  if(!node)return Infinity;
  const e=node.matrixWorld.elements;
  const lx=sign*(normal.x*e[0]+normal.z*e[2]);
  const ly=sign*(normal.x*e[4]+normal.z*e[6]);
  const lz=sign*(normal.x*e[8]+normal.z*e[10]);
  const start=sign*((e[12]-origin.x)*normal.x+(e[14]-origin.z)*normal.z);
  let lowest=Infinity;
  for(const h of hull){
    const bound=ellipsoids?lx*h[0]+ly*h[1]+lz*h[2]-Math.hypot(lx*h[3],ly*h[4],lz*h[5]):
      lx*h[lx>=0?0:3]+ly*h[ly>=0?1:4]+lz*h[lz>=0?2:5];
    lowest=Math.min(lowest,start+bound);
  }
  return lowest;
}

// A single rack-style cue on the already-existing walker. Walking uses the
// native right arm and its pose, not a second actor, mesh arm, or animation clock.
export function createCueRig(actor,scene){
  const {root,bodyPivot,headGroup,chest,arms,legs=[]}=actor;
  const stance=new T.Group();stance.name='Cue stance pose';bodyPivot.add(stance);
  const pivot=new T.Group();pivot.name='Cue upper-body pose';stance.add(pivot);
  const tail=actor.tail??bodyPivot.getObjectByName('tail');
  const upper=[chest,headGroup,tail].filter(part=>part?.parent===bodyPivot);
  const lower=legs.filter(part=>part.parent===bodyPivot);
  for(const part of upper)pivot.add(part);
  for(const leg of lower)stance.add(leg);
  const armVisibility=arms.map(arm=>arm.visible);
  const rightArm=arms[0];
  const cue=createPoolCue();
  cue.scale.y=CUE_LENGTH/Math.max(.01,new T.Box3().setFromObject(cue).max.y);
  scene.add(cue);
  const cueRotation=new T.Quaternion(),sceneInverse=new T.Quaternion();
  const bodyRotation=new T.Quaternion(),handRotation=new T.Quaternion();
  const stanceYaw=new T.Quaternion(),stanceOffset=v();
  let blend=0,yaw=0,aimSide=null,lastAim=null,closed=false,lastPresentation=null;

  function clearTorso(rig){
    const normal=v(rig.dz,0,-rig.dx);
    const gap=(sign)=>({chest:minOnSide(chest,chestHull,normal,rig,sign)-CUE_RADIUS,
      head:minOnSide(headGroup,headHull,normal,rig,sign,true)-CUE_RADIUS});
    const needed=sign=>{const g=gap(sign);return Math.max(0,CUE_GAP-Math.min(g.chest,g.head));};
    const left=needed(1),right=needed(-1);
    // Pick the natural side of the stance once. Do not flip across the cue
    // because of slight mouse motion; only reconsider if the player's actual
    // stance has moved far enough across the line to avoid a stretched waist.
    if(aimSide===null)aimSide=left<=right+.06?1:-1;
    if(aimSide===1&&left>1.15&&right+.65<left)aimSide=-1;
    else if(aimSide===-1&&right>1.15&&left+.65<right)aimSide=1;
    const offset=aimSide===1?left:right;
    stanceOffset.copy(normal).multiplyScalar(aimSide*offset);
    applyStanceOffset();
    const current=gap(aimSide);
    return {side:aimSide,gap:Math.min(current.chest,current.head),chestGap:current.chest,headGap:current.head};
  }

  function applyStanceOffset(){
    // Store the offset in world coordinates so it stays horizontal while the
    // native walk pivot changes pitch/roll during the return to carry.
    const origin=bodyPivot.getWorldPosition(v());
    stance.position.copy(bodyPivot.worldToLocal(origin.add(stanceOffset)));
    stance.updateWorldMatrix(true,true);
  }

  function carry({swing=false,windup=0,strike=0}={}){
    const paw=rightArm.localToWorld(v(0,-.307,.112));
    const ground=root.getWorldPosition(v()).y;
    const gesture=swing===true?clamp(Math.max(Number(windup)||0,Number(strike)||0),0,1):0;
    const axis=v(-.18,.978,.104).applyQuaternion(bodyPivot.getWorldQuaternion(bodyRotation)).normalize();
    if(gesture>0){
      // The existing walk animation already rotates the arm. Tilt the object
      // with it during a virtual swing while keeping the hand as the anchor.
      const swingAxis=v(-.18,.94,.31).applyQuaternion(rightArm.getWorldQuaternion(handRotation)).normalize();
      axis.lerp(swingAxis,.88*gesture).normalize();
    }
    const gripFromButt=clamp((paw.y-ground-.055)/Math.max(.20,axis.y),.11,.66);
    const lengthAhead=CUE_LENGTH-gripFromButt;
    const minimumUp=-Math.max(0,paw.y-ground-.055)/lengthAhead;
    if(axis.y<minimumUp){
      const planar=Math.hypot(axis.x,axis.z)||1;
      const width=Math.sqrt(Math.max(0,1-minimumUp**2));
      axis.set(axis.x/planar*width,minimumUp,axis.z/planar*width);
    }
    return {paw,axis,butt:paw.clone().addScaledVector(axis,-gripFromButt)};
  }
  function frame(pose,dt,now,gesture){
    if(closed)return null;
    const aiming=pose?.rig?.reachable===true;
    if(aiming)lastAim=pose;
    const step=clamp(Number(dt)||0,0,.1);
    const alpha=1-Math.exp(-step*(aiming&&pose.stroke?44:16));
    blend=T.MathUtils.lerp(blend,Number(aiming),alpha);
    if(blend<.001){blend=0;lastAim=null;aimSide=null;stanceOffset.set(0,0,0);}else if(blend>.999)blend=1;
    const rig=lastAim?.rig;
    const forward=bodyPivot.getWorldDirection(v());
    const targetYaw=rig?angleBetween(Math.atan2(rig.dx,rig.dz),Math.atan2(forward.x,forward.z)):0;
    yaw+=angleBetween(targetYaw,yaw)*alpha;
    // Turn the whole stance about world Y so both shoes stay at the same
    // height, even if the native walk body pivot is tilted this frame.
    bodyPivot.getWorldQuaternion(bodyRotation);
    stanceYaw.setFromAxisAngle(up,yaw*blend);
    stance.quaternion.copy(bodyRotation).invert().multiply(stanceYaw).multiply(bodyRotation);
    // +Z is forward; positive roll leans only the jacket and head right.
    pivot.rotation.set((.45-(rig?.slope??0)*.21)*blend,0,.32*blend,'YXZ');
    const hideArms=blend>ARM_HIDE_WEIGHT;
    arms.forEach((arm,index)=>{arm.visible=!hideArms&&armVisibility[index];});
    if(aiming){
      stance.position.set(0,0,0);
      stance.updateWorldMatrix(true,true);
    }else{
      stanceOffset.multiplyScalar(1-alpha);
      applyStanceOffset();
    }
    const separation=rig&&aiming?clearTorso(rig):null;

    const held=carry(gesture);
    let butt=held.butt,axis=held.axis;
    const aimed=!!rig&&aiming&&hideArms;
    if(rig&&(aimed||!aiming&&blend>0)){
      const tip=tipAt(rig,lastAim.pull);
      const shotAxis=v(rig.dx,-rig.slope,rig.dz).normalize();
      const shotButt=v().copy(tip).addScaledVector(shotAxis,-CUE_LENGTH);
      // During aim the rod goes on the actual cue line, including a very
      // tight pocket. Only the return to the hand blends between two lines.
      if(aimed){axis=shotAxis;butt=shotButt;}
      else{
        const towardShot=T.MathUtils.smoothstep(blend,0,.65);
        butt=butt.lerp(shotButt,towardShot);
        axis=axis.lerp(shotAxis,towardShot).normalize();
      }
    }
    // A locally occluded walker may still be aiming exactly at a visible
    // ball. Otherwise hide the cue with its walker, never leave it floating.
    cue.visible=root.visible||aimed;
    cue.position.copy(scene.worldToLocal(butt.clone()));
    cueRotation.setFromUnitVectors(up,axis);
    cue.quaternion.copy(scene.getWorldQuaternion(sceneInverse).invert()).multiply(cueRotation);
    const presentation={aiming,aimed,blend,armsHidden:hideArms,visible:cue.visible,butt,tip:butt.clone().addScaledVector(axis,CUE_LENGTH),
      paw:held.paw,bodyGap:separation?.gap??null,chestGap:separation?.chestGap??null,headGap:separation?.headGap??null,
      bodySide:separation?.side??null,bodyOffset:stanceOffset.length()};
    lastPresentation=aimed?presentation:null;
    return presentation;
  }
  return {frame,presentation:()=>lastPresentation,close(){
    if(closed)return;closed=true;lastAim=lastPresentation=null;
    for(const part of [...upper,...lower])bodyPivot.add(part);
    arms.forEach((arm,index)=>{arm.visible=armVisibility[index];});
    stance.removeFromParent();cue.removeFromParent();
    cue.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  }};
}
