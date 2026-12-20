import * as T from '../../../client/vendor/three.module.js';
import {createPoolCue} from '../../../client/roomArt.js';
import {angleBetween,CUE_LENGTH,HALF_X,HALF_Z,RAIL_Y,tipAt} from './geometry.mjs';

const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const up=v(0,1,0), forwardAxis=v(0,0,1), clamp=T.MathUtils.clamp;
const ARM_HIDE_WEIGHT=.12, CUE_GAP=.065, CUE_RADIUS=.047, RAIL_GAP=.025;
const HEAD_ROLL=.28, HEAD_REACH=.40, HEAD_DROP=.19;
const PAW=v(0,-.307,.112), MAX_ARM_STRETCH=2.10;
const MAX_ARM_REACH=v(PAW.x,PAW.y*MAX_ARM_STRETCH,PAW.z).length();

// Slices of the jacket and ellipsoids for the skull, muzzle and ears.
// They are expressed in the production avatar's local units, so the world
// transform below accounts for its actual scale, lean and turning pose.
const chestHull=[[-.43,.09,-.38,.43,.62,.40],[-.36,.62,-.32,.36,.91,.36]];
const railChestHull=[...chestHull,[-.43,.015,-.38,.43,.09,.4],[-.16,.10,.35,.16,.75,.46]];
const headHull=[
  [0,.015,0,.59,.46,.47], [0,-.15,.35,.39,.19,.24],
  [-.25,.47,.015,.28,.39,.18], [.25,.47,.015,.28,.39,.18]
];
const headProfiles={lion:[0,0,.015,.612,.610,.44],shark:[0,.21,-.10,.620,.460,.30]};
const legHull=[[-.154,-.61,-.147,.154,.12,.147],[-.16,-.67,-.15,.16,-.45,.305]];
const rails=[v(1,0,0),v(-1,0,0),v(0,0,1),v(0,0,-1)].map(normal=>({normal,
  origin:normal.clone().multiplyScalar(normal.x?HALF_X:HALF_Z)}));
const groundOrigin=v(), fallbackEyes=v(0,.011,.38);
function minOnSide(node,hull,normal,origin,sign,ellipsoids=false){
  if(!node)return Infinity;
  const e=node.matrixWorld.elements;
  const lx=sign*(normal.x*e[0]+normal.y*e[1]+normal.z*e[2]);
  const ly=sign*(normal.x*e[4]+normal.y*e[5]+normal.z*e[6]);
  const lz=sign*(normal.x*e[8]+normal.y*e[9]+normal.z*e[10]);
  const start=sign*((e[12]-origin.x)*normal.x+(e[13]-(origin.y??0))*normal.y+(e[14]-origin.z)*normal.z);
  let lowest=Infinity;
  for(const h of hull){
    const bound=ellipsoids?lx*h[0]+ly*h[1]+lz*h[2]-Math.hypot(lx*h[3],ly*h[4],lz*h[5]):
      lx*h[lx>=0?0:3]+ly*h[ly>=0?1:4]+lz*h[lz>=0?2:5];
    lowest=Math.min(lowest,start+bound);
  }
  return lowest;
}

// Closest horizontal shift satisfying two clearance planes. A diagonal cue
// may require moving out along the rail as well as sideways from the shaft.
function clearShift(a,da,b,db){
  const dot=a.dot(b);
  if(da<=0&&db<=0)return v();
  if(da>0&&da*dot>=db)return a.clone().multiplyScalar(da);
  if(db>0&&db*dot>=da)return b.clone().multiplyScalar(db);
  const determinant=1-dot*dot;
  if(determinant<1e-6)return null; // opposing, infeasible constraints
  return a.clone().multiplyScalar((da-dot*db)/determinant).addScaledVector(b,(db-dot*da)/determinant);
}

// Find the intersection interval between an arm's reach sphere and the rod.
// If the line itself is out of reach, project towards its closest point;
// poseArm preserves the shoulder and caps the resulting arm length.
function pointInReach(butt,axis,shoulder,reach,desired,min,max){
  const delta=shoulder.clone().sub(butt),nearest=delta.dot(axis);
  const along=Math.sqrt(Math.max(0,reach**2-delta.addScaledVector(axis,-nearest).lengthSq()));
  const low=Math.max(min,nearest-along),high=Math.min(max,nearest+along);
  return low<=high?clamp(desired,low,high):clamp(nearest,min,max);
}

// A single rack-style cue on the already-existing walker. Walking uses the
// native right arm and its pose, not a second actor, mesh arm, or animation clock.
export function createCueRig(actor,scene){
  const {root,bodyPivot,headGroup,chest,arms,legs=[]}=actor;
  const profile=headProfiles[actor.type];
  const skull=profile?[...headHull,profile]:headHull;
  const stance=new T.Group();stance.name='Cue stance pose';bodyPivot.add(stance);
  const pivot=new T.Group();pivot.name='Cue upper-body pose';stance.add(pivot);
  const tail=actor.tail??bodyPivot.getObjectByName('tail');
  const upper=[chest,headGroup,tail].filter(part=>part?.parent===bodyPivot);
  const lower=legs.filter(part=>part.parent===bodyPivot);
  for(const part of upper)pivot.add(part);
  for(const leg of lower)stance.add(leg);
  const armVisibility=arms.map(arm=>arm.visible);
  const posedArms=new Set();
  const rightArm=arms[0];
  const cue=createPoolCue();
  cue.scale.y=CUE_LENGTH/Math.max(.01,new T.Box3().setFromObject(cue).max.y);
  scene.add(cue);
  const cueRotation=new T.Quaternion(),sceneInverse=new T.Quaternion();
  const bodyRotation=new T.Quaternion(),handRotation=new T.Quaternion();
  const stanceYaw=new T.Quaternion(),stanceOffset=v();
  const headRotation=new T.Quaternion(),eyeCorrection=new T.Quaternion(),headTwist=new T.Quaternion();
  const headMatrix=new T.Matrix4(),headParentInverse=new T.Matrix4();
  const nativeHeadAutoUpdate=headGroup?.matrixAutoUpdate;
  let blend=0,yaw=0,aimSide=null,aimRail=null,lastAim=null,closed=false,lastPresentation=null,frameEyes=fallbackEyes;

  function restoreHead(){
    if(!headGroup||headGroup.matrixAutoUpdate===nativeHeadAutoUpdate)return;
    headGroup.matrixAutoUpdate=nativeHeadAutoUpdate;
    headGroup.updateMatrix();
  }

  function eyesInHead(){
    const center=v();
    let count=0;
    for(const eye of actor.eyes??[]){
      let node=eye.parent;
      while(node&&node!==headGroup)node=node.parent;
      if(!node)continue;
      center.add(headGroup.worldToLocal(eye.getWorldPosition(v())));
      count++;
    }
    return count?center.multiplyScalar(1/count):fallbackEyes;
  }

  function aimHead(rig,aiming,offset,roll=0){
    const parent=headGroup?.parent;
    if(!parent)return null;
    const target=v(rig.x,rig.centerY,rig.z);
    parent.updateWorldMatrix(true,false);
    headParentInverse.copy(parent.matrixWorld).invert();
    const goal=target.clone().applyMatrix4(headParentInverse);
    const localUp=up.clone().transformDirection(headParentInverse);
    const eyes=frameEyes, scaled=eyes.clone().multiply(headGroup.scale);
    const position=headGroup.position.clone();
    if(offset)position.copy(parent.localToWorld(position).add(offset).applyMatrix4(headParentInverse));
    const distance=goal.distanceTo(position);
    // Solve in the actual parent space, before its transforms stretch the
    // head or rotate the sightline. The eyes, not the pivot, must see the ball.
    const eyeRay=v(scaled.x,scaled.y,Math.sqrt(Math.max(.01,distance**2-scaled.x**2-scaled.y**2))).normalize();
    eyeCorrection.setFromUnitVectors(eyeRay,forwardAxis);
    headMatrix.lookAt(goal,position,localUp);
    // Rotate the ears/temple toward the shaft about the solved line of sight,
    // before applying the eye-center correction, so sideways tilt never steers gaze.
    headTwist.setFromAxisAngle(forwardAxis,roll);
    headRotation.setFromRotationMatrix(headMatrix).multiply(headTwist).multiply(eyeCorrection);
    // Once the real cue line is displayed, the eye ray must already be on it,
    // independently of the shoulders' blend or the renderer's frame rate.
    const weight=aiming&&blend>ARM_HIDE_WEIGHT?1:T.MathUtils.smoothstep(blend,0,aiming?ARM_HIDE_WEIGHT:.50);
    if(weight<1)headRotation.copy(headGroup.quaternion.clone().slerp(headRotation,weight));
    headGroup.matrixAutoUpdate=false;
    headGroup.matrix.compose(position,headRotation,headGroup.scale);
    headGroup.matrixWorldNeedsUpdate=true;
    headGroup.updateWorldMatrix(true,false);
    return {eyes:headGroup.localToWorld(eyes.clone()),gaze:headGroup.getWorldDirection(v()),target,headRoll:roll*weight};
  }

  function railOptions(rig){
    // Use the actual walking sample to choose the edge. The rendered root
    // may still be crossing a corner while catching up to that sample.
    const hip=rig.hip;
    const distances=rails.map(({normal,origin})=>(hip.x-origin.x)*normal.x+(hip.z-origin.z)*normal.z);
    const outside=rails.filter((_,i)=>distances[i]>=0);
    return outside.length?outside:[rails[distances.indexOf(Math.max(...distances))]];
  }

  function headRailGap({normal,origin}){
    // The head may safely lean over the rail, but not through it.
    return minOnSide(headGroup,skull,up,groundOrigin,1,true)>=RAIL_Y+RAIL_GAP?Infinity:
      minOnSide(headGroup,skull,normal,origin,1,true);
  }

  function railGap(rail){
    const {normal,origin}=rail;
    return Math.min(minOnSide(chest,railChestHull,normal,origin,1),
      ...lower.map(leg=>minOnSide(leg,legHull,normal,origin,1)),headRailGap(rail));
  }

  function clearRemoteBody(rig,aiming){
    const cueNormal=v(rig.dz,0,-rig.dx);
    const gap=(normal,side=1)=>({chest:minOnSide(chest,chestHull,normal,rig,side)-CUE_RADIUS,
      head:minOnSide(headGroup,skull,normal,rig,side,true)-CUE_RADIUS});
    frameEyes=eyesInHead();
    let gaze=aimHead(rig,aiming);
    const railChoices=railOptions(rig);
    for(let pass=0;pass<3;pass++){
      let chosen=null;
      for(const rail of railChoices){
        const railNeed=RAIL_GAP-railGap(rail);
        for(const side of aiming&&pass===0?[aimSide,-aimSide]:[aimSide]){
          const g=gap(cueNormal,side);
          const shift=aiming?clearShift(cueNormal.clone().multiplyScalar(side),CUE_GAP-Math.min(g.chest,g.head),rail.normal,railNeed):
            rail.normal.clone().multiplyScalar(Math.max(0,railNeed));
          if(!shift)continue;
          const score=shift.length()+(side===aimSide?0:.45)+(aimRail&&rail!==aimRail ? .025 : 0);
          if(!chosen||score<chosen.score)chosen={rail,side,shift,score};
        }
      }
      if(!chosen){
        const rail=aimRail??railChoices[0];
        chosen={rail,side:aimSide,shift:rail.normal.clone().multiplyScalar(Math.max(0,RAIL_GAP-railGap(rail)))};
      }
      aimRail=chosen.rail;
      if(chosen.side!==aimSide){
        aimSide=chosen.side;
        poseRemoteUpper(rig);
        stance.updateWorldMatrix(true,true);
        gaze=aimHead(rig,aiming);
        continue; // solve for the updated shoulders and head
      }
      if(chosen.shift.lengthSq()<1e-8)break;
      stanceOffset.add(chosen.shift);
      applyStanceOffset();
      gaze=aimHead(rig,aiming);
    }
    // Let the head lower independently of the shoulders. Limit it against the
    // same transformed hulls used for the stance, rather than shifting the
    // whole actor away from the rod to accommodate the ears or cheek.
    if(headGroup){
      const limit=Math.min(.028,gap(cueNormal,aimSide).head);
      const railLimit=Math.min(RAIL_GAP,railGap(aimRail));
      const safe=()=>railGap(aimRail)>=railLimit-1e-6&&(!aiming||gap(cueNormal,aimSide).head>=limit-1e-6);
      function closest(pose){
        pose(1);
        if(safe())return 1;
        let lo=0,hi=1;
        for(let i=0;i<6;i++){
          const middle=(lo+hi)/2;
          pose(middle);
          if(safe())lo=middle;else hi=middle;
        }
        return lo;
      }
      const tiltWeight=T.MathUtils.smoothstep(blend,0,.78);
      const tilt=aimSide*HEAD_ROLL*tiltWeight;
      const cueOut=cueNormal.clone().multiplyScalar(aimSide);
      function tipHead(amount){
        const angle=tilt*amount, correction=v();
        aimHead(rig,aiming,correction,angle);
        // A close rail may already touch the conservative upright hull at
        // arm's length. Make room for the tilt at the neck, not the feet.
        for(let pass=0;pass<3&&!safe();pass++){
          const cueNeed=aiming?limit-gap(cueNormal,aimSide).head:0;
          const railNeed=railLimit-headRailGap(aimRail);
          const rise=railNeed>0?Math.max(0,RAIL_Y+RAIL_GAP-minOnSide(headGroup,skull,up,groundOrigin,1,true)+.001):0;
          const over=cueOut.clone().multiplyScalar(Math.max(0,cueNeed)+.001).addScaledVector(up,rise);
          const around=clearShift(cueOut,cueNeed,aimRail.normal,railNeed);
          correction.add(around&&around.lengthSq()<over.lengthSq()?around.multiplyScalar(1.025):over);
          if(correction.length()>.17*tiltWeight)return correction.set(0,0,0);
          aimHead(rig,aiming,correction,angle);
        }
        return correction;
      }
      const amount=closest(tipHead),roll=tilt*amount,offset=tipHead(amount);
      const weight=T.MathUtils.smoothstep(blend,0,1);
      const nudge=cueNormal.clone().multiplyScalar(-aimSide*HEAD_REACH*weight).addScaledVector(up,-HEAD_DROP*weight);
      const distance=closest(t=>aimHead(rig,aiming,offset.clone().addScaledVector(nudge,t),roll));
      offset.addScaledVector(nudge,distance);
      // If the rail blocked the direct approach, slide along its edge, not
      // into the wood. This still shortens the separation on oblique shots.
      const intoRail=-nudge.dot(aimRail.normal);
      if(distance<.98&&intoRail>0){
        const tangent=cueOut.clone().negate().addScaledVector(aimRail.normal,cueOut.dot(aimRail.normal));
        tangent.multiplyScalar(.30*weight*(1-distance));
        const slide=closest(t=>aimHead(rig,aiming,offset.clone().addScaledVector(tangent,t),roll));
        offset.addScaledVector(tangent,slide);
      }
      gaze=aimHead(rig,aiming,offset,roll);
    }
    const g=gap(cueNormal,aimSide);
    return {side:aimSide,gap:Math.min(g.chest,g.head),chestGap:g.chest,headGap:g.head,tableGap:railGap(aimRail),...gaze};
  }

  function poseRemoteUpper(rig){
    pivot.rotation.set((.57-rig.slope*.21)*blend,-1.28*aimSide*blend,-.32*aimSide*blend,'ZXY');
  }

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
    const paw=rightArm.localToWorld(PAW.clone());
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
  // The walker still authors the native TRS each frame. Override its rendered
  // matrix only: the live arm pivot also owns any GLB geometry loaded later.
  function clearRemoteArms(){
    for(const arm of posedArms){arm.matrixAutoUpdate=true;arm.updateMatrix();}
    posedArms.clear();
  }

  function poseArm(arm,shoulder,goal,weight){
    const local=bodyPivot.worldToLocal(shoulder);
    const toward=bodyPivot.worldToLocal(goal).sub(local);
    const targetScale=v(arm.scale.x,clamp(Math.sqrt(Math.max(0,toward.lengthSq()-PAW.z**2))/-PAW.y,.65,MAX_ARM_STRETCH),arm.scale.z);
    const rest=PAW.clone().multiply(targetScale).applyQuaternion(arm.quaternion).normalize();
    const targetRotation=new T.Quaternion().setFromUnitVectors(rest,toward.normalize()).multiply(arm.quaternion);
    arm.matrixAutoUpdate=false;
    arm.matrix.compose(arm.position.clone().lerp(local,weight),arm.quaternion.clone().slerp(targetRotation,weight),
      arm.scale.clone().lerp(targetScale,weight));
    arm.matrixWorldNeedsUpdate=true;
    posedArms.add(arm);
    return arm.localToWorld(PAW.clone());
  }

  function remoteHands(rig,shotButt,shotAxis,weight){
    const rear=arms[aimSide===-1?1:0],bridge=arms[aimSide===-1?0:1];
    if(!rear||!bridge)return null;
    const unpulledButt=v().copy(tipAt(rig,0)).addScaledVector(shotAxis,-CUE_LENGTH);
    const bridgeLine=unpulledButt.clone();bridgeLine.y-=.052;
    const scale=bodyPivot.getWorldScale(v()).x;
    const reach=MAX_ARM_REACH*scale;
    const along=(point,origin)=>point.clone().sub(origin).dot(shotAxis);
    function reachFromShoulder(arm,line){
      const shoulder=pivot.localToWorld(arm.position.clone());
      // Protract each shoulder slightly towards the cue; this trades a small
      // jacket motion for keeping the short sleeves thick and proportionate.
      const toward=line.clone().addScaledVector(shotAxis,along(shoulder,line)).sub(shoulder);
      return shoulder.add(toward.clampLength(0,.205*scale));
    }
    const rearShoulder=reachFromShoulder(rear,unpulledButt);
    const bridgeShoulder=reachFromShoulder(bridge,bridgeLine);
    // Select a grip on the cue once from the neutral line, so the rear paw
    // moves with the whole shot instead of tracking the closest point in space.
    const baseGrip=clamp(along(rearShoulder,unpulledButt)+.08,.11,CUE_LENGTH-.58);
    const rearGrip=pointInReach(shotButt,shotAxis,rearShoulder,reach,baseGrip,.08,CUE_LENGTH-.46);
    // Keep the bridge planted below the line over the whole pull range.
    const bridgeMax=CUE_LENGTH-tipAt(rig,rig.maxPull).setback+tipAt(rig,0).setback-.10;
    const bridgeMin=Math.min(bridgeMax-.07,Math.max(.38,baseGrip+.20));
    const bridgeGrip=pointInReach(bridgeLine,shotAxis,bridgeShoulder,reach,
      along(bridgeShoulder,bridgeLine)+.32,bridgeMin,bridgeMax);
    return {paw:poseArm(rear,rearShoulder,shotButt.clone().addScaledVector(shotAxis,rearGrip),weight),
      bridgePaw:poseArm(bridge,bridgeShoulder,bridgeLine.addScaledVector(shotAxis,bridgeGrip),weight)};
  }

  function frame(pose,dt,now,gesture){
    if(closed)return null;
    clearRemoteArms();
    restoreHead();
    const aiming=pose?.rig?.reachable===true;
    if(aiming)lastAim=pose;
    const step=clamp(Number(dt)||0,0,.1);
    const alpha=1-Math.exp(-step*(aiming&&pose.stroke?44:16));
    blend=T.MathUtils.lerp(blend,Number(aiming),alpha);
    if(blend<.001){blend=0;lastAim=null;aimSide=null;aimRail=null;stanceOffset.set(0,0,0);}else if(blend>.999)blend=1;
    const rig=lastAim?.rig,remote=lastAim?.remote===true;
    const forward=bodyPivot.getWorldDirection(v());
    const targetYaw=rig?angleBetween(Math.atan2(rig.dx,rig.dz),Math.atan2(forward.x,forward.z)):0;
    yaw+=angleBetween(targetYaw,yaw)*alpha;
    // Turn the whole stance about world Y so both shoes stay at the same
    // height, even if the native walk body pivot is tilted this frame.
    bodyPivot.getWorldQuaternion(bodyRotation);
    stanceYaw.setFromAxisAngle(up,yaw*blend);
    stance.quaternion.copy(bodyRotation).invert().multiply(stanceYaw).multiply(bodyRotation);
    // Rotate the shoulders side-on before leaning along the shot, leaving
    // room for the oversized head without pulling the arms off the shaft.
    if(remote){
      if(aimSide===null)aimSide=rig.lateral<-.30?-1:1;
      poseRemoteUpper(rig);
    }else{
      pivot.rotation.set((.45-(rig?.slope??0)*.21)*blend,0,.32*blend,'YXZ');
    }
    const shotPose=blend>ARM_HIDE_WEIGHT;
    const hideArms=shotPose&&!remote;
    arms.forEach((arm,index)=>{arm.visible=!hideArms&&armVisibility[index];});
    if(aiming){
      stanceOffset.set(0,0,0);
      applyStanceOffset();
    }else{
      stanceOffset.multiplyScalar(1-alpha);
      applyStanceOffset();
    }
    const separation=remote?clearRemoteBody(rig,aiming):rig&&aiming?clearTorso(rig):null;

    const held=carry(gesture);
    let butt=held.butt,axis=held.axis;
    const aimed=!!rig&&aiming&&shotPose;
    let hands=null;
    if(rig&&(aimed||!aiming&&blend>0)){
      const tip=tipAt(rig,lastAim.pull);
      const shotAxis=v(rig.dx,-rig.slope,rig.dz).normalize();
      const shotButt=v().copy(tip).addScaledVector(shotAxis,-CUE_LENGTH);
      // During aim the rod goes on the actual cue line, including a very
      // tight pocket. Only the return to the hand blends between two lines.
      const towardShot=aimed?1:T.MathUtils.smoothstep(blend,0,.65);
      if(remote)hands=remoteHands(rig,shotButt,shotAxis,towardShot);
      if(aimed){axis=shotAxis;butt=shotButt;}
      else{
        butt=butt.lerp(shotButt,towardShot);
        axis=axis.lerp(shotAxis,towardShot).normalize();
      }
    }
    // A locally occluded walker may still be aiming exactly at a visible
    // ball. Otherwise hide the cue with its walker, never leave it floating.
    cue.visible=root.visible||aimed&&!remote;
    cue.position.copy(scene.worldToLocal(butt.clone()));
    cueRotation.setFromUnitVectors(up,axis);
    cue.quaternion.copy(scene.getWorldQuaternion(sceneInverse).invert()).multiply(cueRotation);
    const presentation={aiming,aimed,blend,armsHidden:hideArms,visible:cue.visible,butt,tip:butt.clone().addScaledVector(axis,CUE_LENGTH),
      paw:hands?.paw??held.paw,bridgePaw:hands?.bridgePaw??null,bodyGap:separation?.gap??null,chestGap:separation?.chestGap??null,headGap:separation?.headGap??null,
      bodySide:separation?.side??null,bodyOffset:stanceOffset.length(),tableGap:separation?.tableGap??null,
      eyes:separation?.eyes??null,gaze:separation?.gaze??null,gazeTarget:separation?.target??null,headRoll:separation?.headRoll??0};
    lastPresentation=aimed?presentation:null;
    return presentation;
  }
  return {frame,presentation:()=>lastPresentation,close(){
    if(closed)return;closed=true;lastAim=lastPresentation=null;
    clearRemoteArms();
    restoreHead();
    for(const part of [...upper,...lower])bodyPivot.add(part);
    arms.forEach((arm,index)=>{arm.visible=armVisibility[index];});
    stance.removeFromParent();cue.removeFromParent();
    cue.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  }};
}
