import * as T from '../../../client/vendor/three.module.js';
import {radius,width,depth,colors,pocketRadius} from './art.js';
import {AIM_ARC,aimFromStand,clearEye,CUE_LENGTH,shotRig,tipAt} from './geometry.mjs';
import {createAimAdjuster,predictContact,cuePlacementPoint,initialCuePlacementTilt,adjustCuePlacementTilt} from './pointer.mjs';
import {cuePlacementLegal,cuePlacementNear,cuePickupStatus,onPoolFelt} from '../placement.mjs';
export {createPoolArt} from './art.js';

const clamp=T.MathUtils.clamp;
const rules={width,depth,radius,pocket:pocketRadius};
const ballColor=id=>colors[id>8?id-8:id];
const groupName=g=>g==='solid'?'全色球':g==='stripe'?'双色球':'待分组';
const difficultyName={easy:'简单',normal:'普通',hard:'困难'};
const rackOrder=[8,1,2,3,4,5,6,7,9,10,11,12,13,14,15];
const recoveryMs=380, victoryMs=5500, walkFov=60, aimFov=44, cueScreenRight=.27;

// These points define a vertical plane through the exact cue ray. Put the
// camera immediately behind and above the butt, then shift the lens—not the
// eye—so tip, ball and butt share one column on the right of the image.
export function cueAimFrame(rig,pull=0,tilt=0){
  const tip=tipAt(rig,pull), scale=Math.hypot(1,rig.slope);
  const butt={x:tip.x-rig.dx*CUE_LENGTH/scale,y:tip.y+rig.slope*CUE_LENGTH/scale,z:tip.z-rig.dz*CUE_LENGTH/scale};
  const back=.84+.75*(1-rig.slope/.45)+clamp(tilt*.12,-.10,.14);
  const height=butt.y+.56+clamp(tilt*.17,-.13,.16);
  const eye=clearEye({x:rig.x,y:height,z:rig.z},{x:butt.x-rig.dx*back,y:height,z:butt.z-rig.dz*back});
  const look={x:rig.x+rig.dx*.28,y:rig.centerY+.33+clamp(tilt*.14,-.14,.14),z:rig.z+rig.dz*.28};
  return {eye,look,butt,tip};
}
const labels={ready:'按住左键瞄准',aim:'右键蓄力 · WASD 调站位',charge:'松右键出杆 · Esc 取消',far:'靠近白球再出杆',air:'落地后再出杆'};

export function poolSoundBetween(previous,next,elapsedMs){
  if(!previous?.moving||previous.paused||next.paused||elapsedMs>180||
    previous.floorId!==next.floorId||previous.roundId!==next.roundId||
    previous.config.mode!==next.config.mode||previous.shots!==next.shots||previous.revision>next.revision)return null;
  // Use the shot's record too: a scratched cue ball may already be back on the table.
  if(next.potted?.some(id=>!previous.potted?.includes(id)))return {event:'pocket',level:1};
  let impulse=0;
  for(const ball of next.balls){
    const old=previous.balls.find(other=>other.id===ball.id);
    if(!old||old.pocketed)continue;
    if(ball.pocketed)return {event:'pocket',level:1};
    const delta=Math.hypot(ball.vx-old.vx,ball.vz-old.vz);
    // A delayed frame can include several ticks of drag but no physical contact.
    const drag=(.225+.12*Math.hypot(old.vx,old.vz))*Math.max(34,elapsedMs)/1000;
    if(delta>Math.max(.14,drag+.035))impulse=Math.max(impulse,delta);
  }
  if(!next.moving)return null; // The server zeroes residual velocity when settling a shot.
  const cue=next.balls[0];
  if(Math.hypot(cue.vx,cue.vz)>0&&previous.balls.every(ball=>!ball.vx&&!ball.vz)){
    return {event:'cue',level:.42+.58*(next.shot?.power??.5)};
  }
  if(!impulse)return null;
  const level=.17+.83*Math.sqrt(clamp((impulse-.14)/2.4,0,1));
  return {event:'clack',level};
}

// Holding hides the real cue ball for players and spectators without simulating a pocket.
export function poolVisibleState(state){
  return state.ballInHand?.holding?{...state,balls:state.balls.filter(b=>b.id!==0)}:state;
}

export function createCuePlacementGuide(){
  const root=new T.Group();root.name='Pool cue placement guide';root.visible=false;
  const ghost=new T.Mesh(new T.SphereGeometry(radius,24,16),new T.MeshBasicMaterial({color:0xf5fff7,opacity:.88,transparent:true,depthWrite:false}));
  const ring=new T.Mesh(new T.RingGeometry(radius*1.19,radius*1.35,36),new T.MeshBasicMaterial({color:0x9afac6,side:T.DoubleSide}));
  ghost.position.y=radius;ring.position.y=.004;ring.rotation.x=-Math.PI/2;root.add(ghost,ring);
  return {root,update(point,valid=point?.valid!==false){
    root.visible=Boolean(point);
    if(!point)return;
    root.position.set(point.x,0,point.z);
    ghost.material.color.setHex(valid?0xf5fff7:0xff857a);
    ring.material.color.setHex(valid?0x9afac6:0xff6656);
  },close(){
    root.removeFromParent();
    for(const part of root.children){part.geometry.dispose();part.material.dispose();}
  }};
}

// This controller is mounted over the existing shared club renderer. The app
// routes input; the scene owns the frame, camera, table root, actor and canvas.
export function mount(send,{stage=document.getElementById('pool-stage'),mouseSensitivity}={}){
  const el=(tag,cls,text)=>{
    const node=document.createElement(tag);node.className=cls;
    if(text!=null)node.textContent=text;
    return node;
  };
  const wrap=el('div','pool-play'),hud=el('div','pool-hud'),members=el('div','pool-members');
  const modes=el('small','pool-mode'),status=el('strong','pool-status'),note=el('div','pool-note');
  const victory=el('div','pool-victory'),victoryKind=el('small',''),victoryTitle=el('strong','');
  victory.hidden=true;victory.setAttribute('role','status');victory.append(victoryKind,victoryTitle);
  const lower=el('div','pool-lower'),strip=el('div','pool-input-strip'),help=el('p','pool-help');help.hidden=true;
  const rack=el('div','pool-rack');rack.setAttribute('aria-label','台面剩余球');
  const charge=el('div','pool-power');charge.setAttribute('role','meter');charge.setAttribute('aria-label','出杆力度');
  charge.setAttribute('aria-valuemin','0');charge.setAttribute('aria-valuemax','100');charge.setAttribute('aria-valuenow','0');
  const fill=el('i',''),powerText=el('span','','0%');charge.append(fill,powerText);
  const flags=stage.dataset;flags.renderer='club';flags.aiming='false';flags.charging='false';flags.reach='idle';flags.canAim='false';
  hud.append(modes,members,status,note);strip.append(charge,help);lower.append(rack,strip);wrap.append(hud,lower,victory);stage.append(wrap);

  let s=null,worldFrame=null,stand=null,stamp=0,blocked=false,closed=false,attached=null;
  let left=false,chargeAt=null,token=null,pending=null,stroke=null,rig=null,lastRig=null,offset={turn:0,tilt:0};
  let cameraBlend=0,hudKey='',lastImpact=-Infinity,previousPower=-1;
  let victoryTimer=null,lastResult=null;
  let controlledCamera=null,lastFov=null,lastTilt=0,lastPull=0,baseFilmOffset=0,lastFilmOffset=null;
  let projectedCue=null,controlledActor=null;
  let placement=null,placementNear=false,pickupStatus='far',placementTilt=null,placementCamera=null,placementDismissed=false;
  let sharedPlacement=null,remotePlacementAt=-Infinity,placementFilmOffset=0;
  const prePlacementLook=new T.Quaternion(),appliedPlacementLook=new T.Quaternion();
  const prePlacementEye=new T.Vector3(),appliedPlacementEye=new T.Vector3(),placementTarget=new T.Vector3();
  const aim=createAimAdjuster(AIM_ARC);
  const foot=new T.Vector3(),eye=new T.Vector3(),look=new T.Vector3(),project=new T.Vector3();
  const baseRotation=new T.Quaternion(),aimRotation=new T.Quaternion();
  const worldGuide=new T.Group();worldGuide.name='Pool aiming guide';worldGuide.visible=false;
  const points=()=>new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(new Float32Array(6),3));
  const path=new T.Line(points(),new T.LineBasicMaterial({color:0xcaffdf,opacity:.68,transparent:true,depthWrite:false}));
  const second=new T.Line(points(),new T.LineDashedMaterial({color:0xffcc74,dashSize:.024,gapSize:.018,transparent:true,opacity:.72}));
  const ring=new T.Mesh(new T.RingGeometry(radius*.83,radius,36),new T.MeshBasicMaterial({color:0xe9ffde,transparent:true,opacity:.77,side:T.DoubleSide,depthWrite:false}));
  path.frustumCulled=second.frustumCulled=false;ring.rotation.x=-Math.PI/2;worldGuide.add(path,second,ring);
  const placementGuide=createCuePlacementGuide();
  const guides=new T.Group();guides.add(worldGuide,placementGuide.root);
  const raycaster=new T.Raycaster(),center=new T.Vector2(),rayOrigin=new T.Vector3(),rayDirection=new T.Vector3(),localStand=new T.Vector3();

  const freeCue=()=>Boolean(s?.ballInHand&&(s.localDuel||s.selfSeat===s.ballInHand.seat));
  const canPlace=()=>!closed&&!blocked&&freeCue()&&s.canPlaceCue&&!s.paused&&!s.moving;
  const ready=()=>!closed&&!blocked&&stand!=null&&s?.canShoot&&!s.ballInHand&&!s.paused&&!s.moving&&pending==null;
  const powerAt=now=>chargeAt==null?0:clamp((now-chargeAt)/1450,0,1);
  const canReach=r=>!!r&&r.reachable!==false&&stand?.y<.13;
  const pullFor=(r,power)=>Math.min(r?.maxPull??Infinity,.047+power*.32);
  function setFlag(name,value){if(flags[name]!==value)flags[name]=value;}
  function inputHud(){
    const charging=left&&chargeAt!=null;
    wrap.classList.toggle('is-aiming',left);wrap.classList.toggle('is-charging',charging);
    setFlag('aiming',String(left));setFlag('charging',String(charging));
    setFlag('reach',left?(canReach(rig)?'reachable':'unreachable'):'idle');
    const available=canAimNow();setFlag('canAim',String(available));
    const free=s?.ballInHand,own=freeCue();
    setFlag('ballInHand',!free?'none':!own?'opponent':free.holding?'holding':'available');
    setFlag('placement',canPlace()&&free.holding&&placement?(placement.valid?'valid':'invalid'):'idle');
    setFlag('cuePickup',canPlace()&&!free.holding?pickupStatus:'idle');
    setFlag('cueHeldBy',free?.holding?(s.seats[free.seat]?.uid||'local'):'');
    setFlag('cuePreview',!own&&placementGuide.root.visible?'visible':'idle');
    const holderName=free&&(s.seats[free.seat]?.name||(s.localDuel?'玩家 '+(free.seat+1):'对手'));
    const freeHelp=!free?'':!own?holderName+(free.holding?' 正在摆放白球':' 获得自由球'):!canPlace()?'自由球已保留，等待继续':
      !free.holding?(pickupStatus==='ready'?'自由球 · 按 E 拿起白球':pickupStatus==='turn'?'转身面向白球':'走到靠近白球的桌边'):
        !placementNear?'已拿起白球 · 走到桌边':placement?.valid?'按 E 放置白球':placement?'此处不能放置 · 移动准星':'走动或看向台呢 · 选择球位';
    const text=freeHelp||(left?(stand?.y>=.13?labels.air:!canReach(rig)?labels.far:charging?labels.charge:labels.aim):
      ready()?(stand?.y>=.13?labels.air:available?labels.ready:labels.far):'');
    if(help.textContent!==text){help.textContent=text;help.hidden=!text;}
  }
  let preview=null;
  function shareAim(current,power,now){
    if(!current){
      if(preview&&preview.roundId===s?.roundId&&preview.revision===s.revision){
        send({action:'aim',roundId:preview.roundId,revision:preview.revision,cancel:true});
      }
      preview=null;return;
    }
    const {dx,dz}=current;
    if(preview){
      const age=now-preview.at;
      if(age<66||age<350&&Math.hypot(dx-preview.dx,dz-preview.dz)<.0005&&Math.abs(power-preview.power)<.01)return;
    }
    const msg={action:'aim',roundId:s.roundId,revision:s.revision,dx,dz,power};
    if(send(msg)!==false)preview={...msg,at:now};
  }
  function sharePlacement(point,now){
    if(!point){
      if(sharedPlacement&&s?.roundId===sharedPlacement.roundId&&s.revision===sharedPlacement.revision){
        send({action:'cue_preview',roundId:s.roundId,revision:s.revision,cancel:true});
      }
      sharedPlacement=null;return;
    }
    if(sharedPlacement){
      const age=now-sharedPlacement.at;
      if(age<66||age<330&&Math.hypot(point.x-sharedPlacement.x,point.z-sharedPlacement.z)<.002)return;
    }
    const msg={action:'cue_preview',roundId:s.roundId,revision:s.revision,x:point.x,z:point.z};
    if(send(msg)!==false)sharedPlacement={...msg,at:now};
  }
  function interact(){
    if(!canPlace())return false;
    placementDismissed=false;
    if(pending!=null)return true;
    const version={roundId:s.roundId,revision:s.revision};
    if(!s.ballInHand.holding){
      if(!placementNear)return false;
      if(pickupStatus==='ready'&&send({action:'cue_pickup',...version})!==false)pending=performance.now();
    }else{
      if(!placementNear)return false;
      if(placement?.valid&&send({action:'cue_place',...version,x:placement.x,z:placement.z})!==false)pending=performance.now();
    }
    return true;
  }
  function restorePlacementCamera(){
    if(!placementCamera)return;
    const camera=placementCamera;
    // The scene writes the walking pose first each frame. Only restore any
    // component that no other camera owner has already replaced.
    if(camera.position.equals(appliedPlacementEye))camera.position.copy(prePlacementEye);
    if(camera.quaternion.equals(appliedPlacementLook))camera.quaternion.copy(prePlacementLook);
    if(camera.filmOffset===0&&placementFilmOffset!==0){
      camera.filmOffset=placementFilmOffset;camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();placementCamera=null;
  }
  function clearPlacement(){
    sharePlacement(null);placement=null;placementNear=false;pickupStatus='far';placementTilt=null;
    placementGuide.update(null);restorePlacementCamera();
  }
  function placeCamera(table,camera){
    placementCamera=camera;prePlacementEye.copy(camera.position);prePlacementLook.copy(camera.quaternion);
    placementFilmOffset=camera.filmOffset;
    if(placementFilmOffset!==0){camera.filmOffset=0;camera.updateProjectionMatrix();}
    camera.position.set(stand.x,stand.y+1.64,stand.z);
    if(placementTilt==null){
      const cue=s.balls[0];
      table.root.localToWorld(placementTarget.set(cue.x,0,cue.z));
      placementTilt=initialCuePlacementTilt(camera.position.y-placementTarget.y,
        Math.hypot(stand.x-placementTarget.x,stand.z-placementTarget.z));
    }
    const forward=Math.cos(placementTilt);
    look.set(Math.sin(stand.yaw)*forward,-Math.sin(placementTilt),Math.cos(stand.yaw)*forward);
    camera.lookAt(look.add(camera.position));camera.updateMatrixWorld();
    appliedPlacementEye.copy(camera.position);appliedPlacementLook.copy(camera.quaternion);
  }
  function updatePlacement(table,camera,now){
    restorePlacementCamera();
    placement=null;placementNear=false;pickupStatus='far';
    const free=s.ballInHand,own=freeCue();
    if(canPlace()&&!placementDismissed&&stand){
      table.root.worldToLocal(localStand.set(stand.x,stand.y,stand.z));
      const pose={x:localStand.x,y:stand.y,z:localStand.z,yaw:stand.yaw};
      placementNear=cuePlacementNear(pose,rules);
      if(!free.holding)pickupStatus=cuePickupStatus(pose,s.balls[0],rules);
      else if(camera){
        placeCamera(table,camera);
        if(placementNear){
          raycaster.setFromCamera(center,camera);
          const {origin,direction}=raycaster.ray;
          table.root.worldToLocal(rayOrigin.copy(origin));
          table.root.worldToLocal(rayDirection.copy(origin).add(direction)).sub(rayOrigin);
          const point=cuePlacementPoint(rayOrigin,rayDirection);
          if(onPoolFelt(point,rules))placement={...point,valid:cuePlacementLegal(point,s.balls,rules)};
        }
      }
    }
    sharePlacement(placement,now);
    const shown=own?placement:!s.paused&&now-remotePlacementAt<1200?s.cuePreview:null;
    placementGuide.update(free?.holding?shown:null);
  }
  function clearCharge(){chargeAt=null;token=null;}
  function cancel(){
    shareAim(null);left=false;clearCharge();aim.reset();offset={turn:0,tilt:0};rig=null;
    worldGuide.visible=false;setFlag('target','');inputHud();
  }
  const focusRig=()=>{
    const ball=s?.balls[0];
    if(!stand||!ball||ball.pocketed)return null;
    const direction=aimFromStand(stand,ball)+offset.turn;
    return shotRig(ball,direction,s.balls,stand);
  };
  function canAimNow(){return Boolean(ready()&&canReach(focusRig()));}
  function mouseDown(button){
    if(closed||blocked)return false;
    if(button===0){
      if(left)return true;
      if(!canAimNow())return false;
      left=true;rig=focusRig();shareAim(rig,0,performance.now());inputHud();return true;
    }
    if(button===2&&left){
      if(ready()&&chargeAt==null){
        offset=aim.step(0,true);rig=focusRig();
        if(canReach(rig)){chargeAt=performance.now();token={roundId:s.roundId,revision:s.revision};}
        inputHud();
      }
      return true;
    }
    return false;
  }
  function mouseUp(button){
    if(!left)return false;
    if(button===0){cancel();return true;}
    if(button!==2)return false;
    if(chargeAt==null)return true;
    const now=performance.now(),power=powerAt(now);rig=focusRig();
    if(ready()&&canReach(rig)&&token?.roundId===s.roundId&&token.revision===s.revision){
      const strength=Math.max(.065,power);
      pending=now;stroke={at:now,pull:pullFor(rig,strength),rig,tilt:offset.tilt};
      if(send({action:'shoot',...token,dx:rig.dx,dz:rig.dz,power:strength})===false){pending=null;stroke=null;}
      else preview=null; // Accepted shots clear the server preview in the same snapshot.
    }
    cancel();return true;
  }
  function mouseMove(dx,dy,fine=false){
    if(closed||blocked)return false;
    const sense=()=>typeof mouseSensitivity==='function'?mouseSensitivity():mouseSensitivity;
    if(canPlace()){
      placementDismissed=false;
      if(s.ballInHand.holding&&placementTilt!=null)placementTilt=adjustCuePlacementTilt(placementTilt,dy,sense(),fine);
      return false; // The app still turns the walking character with mouse X.
    }
    if(!left)return false;
    if(chargeAt==null)aim.add(dx,dy,sense(),fine);
    return true;
  }
  function ballGuide(r){
    const ball=s?.balls[0];
    worldGuide.visible=!!(ball&&left&&canReach(r));
    if(!worldGuide.visible){setFlag('target','');return;}
    const {x,z,target}=predictContact(ball,r,s.balls,rules);
    const position=path.geometry.attributes.position;
    position.setXYZ(0,ball.x,.004,ball.z);position.setXYZ(1,x,.004,z);position.needsUpdate=true;
    ring.position.set(x,.004,z);
    second.visible=!!target;setFlag('target',target?String(target.id):'');
    if(target){
      const outgoing=second.geometry.attributes.position;
      outgoing.setXYZ(0,target.x,.005,target.z);outgoing.setXYZ(1,target.x+(target.x-x)*6,.005,target.z+(target.z-z)*6);outgoing.needsUpdate=true;
      second.computeLineDistances();
    }
  }
  function releaseCamera(){
    // A layer transition may already have installed a different camera FOV.
    // Only undo the exact lens setting this controller last wrote.
    if(controlledCamera){
      if(lastFov!=null&&Math.abs(controlledCamera.fov-lastFov)<.001)controlledCamera.fov=walkFov;
      if(lastFilmOffset!=null&&Math.abs(controlledCamera.filmOffset-lastFilmOffset)<.001)controlledCamera.filmOffset=baseFilmOffset;
      controlledCamera.updateProjectionMatrix();
    }
    controlledCamera=null;lastFov=lastFilmOffset=null;projectedCue=null;
  }
  function aimCamera(camera,current,dt,pull=0,tilt=offset.tilt){
    if(current){lastRig=current;lastTilt=tilt;lastPull=pull;}
    const weight=1-Math.exp(-dt*15);
    cameraBlend+=((current?1:0)-cameraBlend)*weight;
    if(cameraBlend<.006||!lastRig||!stand||!camera){
      if(!current&&cameraBlend<.006){cameraBlend=0;lastRig=null;releaseCamera();setFlag('cameraFov',String(walkFov));}
      return;
    }
    if(cameraBlend>.999&&current)cameraBlend=1;
    if(controlledCamera!==camera){releaseCamera();controlledCamera=camera;baseFilmOffset=camera.filmOffset;}
    lastFov=T.MathUtils.lerp(walkFov,aimFov,cameraBlend);
    camera.fov=lastFov;
    const halfWidth=Math.tan(T.MathUtils.degToRad(lastFov/2))*camera.aspect/camera.zoom;
    lastFilmOffset=T.MathUtils.lerp(baseFilmOffset,-cueScreenRight*halfWidth*camera.getFilmWidth(),cameraBlend);
    camera.filmOffset=lastFilmOffset;camera.updateProjectionMatrix();setFlag('cameraFov',lastFov.toFixed(2));
    const frame=cueAimFrame(lastRig,lastPull,lastTilt);
    eye.copy(frame.eye);
    if(cameraBlend<1){
      eye.lerpVectors(camera.position,eye,cameraBlend);
      eye.copy(clearEye({x:stand.x,y:Math.max(1.65,stand.y+1.64),z:stand.z},eye));
    }
    camera.position.copy(eye);
    baseRotation.copy(camera.quaternion);
    camera.lookAt(look.copy(frame.look));aimRotation.copy(camera.quaternion);
    camera.quaternion.slerpQuaternions(baseRotation,aimRotation,cameraBlend);
    camera.updateMatrixWorld();
    const screen=point=>project.copy(point).project(camera).toArray();
    projectedCue=current?{blend:cameraBlend,fov:camera.fov,filmOffset:camera.filmOffset,
      eye:camera.position.toArray(),butt:screen(frame.butt),tip:screen(frame.tip),
      ball:screen({x:current.x,y:current.centerY,z:current.z})}:null;
  }
  function frame({camera,table,actor,dt,now,walk}){
    if(closed||!s||!table?.root){clearPlacement();return null;}
    if(!Number.isFinite(now))now=performance.now();
    dt=Number.isFinite(dt)?clamp(dt,0,.065):0;
    if(attached!==table.root){guides.removeFromParent();table.root.add(guides);attached=table.root;}
    const shown=actor?.root?.getWorldPosition?.(foot)??actor?.root?.position;
    controlledActor=actor??null;
    const projections=(walk??worldFrame)?.players;
    const self=s.seats?.[s.selfSeat]?.uid;
    const fallback=Array.isArray(projections)&&projections.find(p=>p.clientUid===self);
    const point=shown??fallback;
    stand=point&&Number.isFinite(point.x)&&Number.isFinite(point.z)?{x:point.x,z:point.z,y:point.y??0,yaw:actor?.root?.rotation?.y??fallback?.yaw??0}:null;
    if(pending!=null&&now-pending>2100)pending=null;
    if(left&&!ready())cancel();
    if(left){
      if(chargeAt==null)offset=aim.step(dt);
      rig=focusRig();if(!canReach(rig)&&chargeAt!=null)clearCharge();
    }
    const power=powerAt(now),percent=Math.round(power*100);
    if(percent!==previousPower){
      previousPower=percent;fill.style.transform='scaleX('+percent/100+')';powerText.textContent=percent+'%';charge.setAttribute('aria-valuenow',percent);
    }
    const since=Math.max(0,(now-stamp)/1000);
    updatePlacement(table,shown?camera:null,now);
    table.update(poolVisibleState(s),true,dt,s.moving&&!s.paused?Math.min(.035,since):0);setFlag('poolRevision',String(s.revision));
    ballGuide(rig);inputHud();
    if(s.ballInHand)return null;
    if(stroke){
      const elapsed=Math.max(0,now-stroke.at);
      if(elapsed<recoveryMs){
        const pull=elapsed<100?stroke.pull*(1-elapsed/100)**3:.12*clamp((elapsed-100)/165,0,1);
        aimCamera(camera,stroke.rig,dt,pull,stroke.tilt);return {rig:stroke.rig,pull,aim:false,stroke:true};
      }
      stroke=null;
    }
    const current=left&&canReach(rig)?rig:null, pull=current?pullFor(current,power):0;
    shareAim(current,power,now);
    aimCamera(camera,current,dt,pull);
    if(current)return {rig:current,pull,aim:true,stroke:false};
    return null;
  }

  const winnerName=state=>state.winner==null?null:state.seats[state.winner]?.name||
    (state.config.mode!=='solo'?'玩家 '+(state.winner+1):'你');
  function hideVictory(){
    if(victoryTimer!=null)clearTimeout(victoryTimer);
    victoryTimer=null;
    if(!victory.hidden)victory.hidden=true;
  }
  function updateVictory(next,newRound){
    if(newRound||next.phase!=='finished')hideVictory();
    if(next.phase!=='finished'||next.moving||(next.winner!==0&&next.winner!==1))return;
    const result=JSON.stringify([next.floorId,next.config.mode,next.roundId]);
    if(result===lastResult)return;
    lastResult=result;
    // Joining/reloading a finished table restores its result without replaying the announcement.
    // Both holders see the same winner after a live duel, including when the other holder won.
    if(newRound||s?.phase!=='playing'||next.selfSeat<0)return;
    const duel=next.config.mode!=='solo';
    victoryKind.textContent=duel?'黑八对战 · 本局结果':'单人练习 · 清台成功';
    victoryTitle.textContent=`恭喜 ${winnerName(next)} ${duel?'获得胜利':'成功清台'}！`;
    victory.hidden=false;
    victoryTimer=setTimeout(hideVictory,victoryMs);
  }
  function hudUpdate(){
    const pockets=s.balls.filter(ball=>ball.id&&ball.pocketed).map(ball=>ball.id);
    const key=JSON.stringify([s.phase,s.paused,s.turn,s.moving,s.canShoot,s.canStart,s.notice,s.potted,s.foul,s.winner,s.groups,s.localDuel,s.config.mode,s.config.difficulty,s.seats,pockets,s.ballInHand,s.canPlaceCue,s.selfSeat]);
    if(key===hudKey)return;
    hudKey=key;const dual=s.config.mode!=='solo',playing=s.phase==='playing';
    modes.textContent=s.config.mode==='ai'?`AI 对战 · ${difficultyName[s.config.difficulty]||'普通'}`:
      dual?(s.localDuel?'本机双人 · 黑八':'双人对战 · 黑八'):'单人练习 · 黑八';
    const slots=dual?s.seats.slice(0,2):[s.seats.find(slot=>slot?.uid)||s.seats[s.turn]||s.seats[0]];
    members.replaceChildren(...slots.map((slot,i)=>{
      const panel=el('div','pool-member'+(playing&&(!dual||s.turn===i)?' current':''));
      panel.append(el('span','',slot?.uid?slot.name:s.localDuel?'玩家 '+(i+1):'等候取杆'),
        el('small','',dual?groupName(s.groups?.[i]):'进球 '+pockets.length));return panel;
    }));
    const winner=winnerName(s);
    status.textContent=s.paused?'已暂停':s.phase==='finished'?(winner?winner+(dual?' 获胜':'已清台'):'本局结束'):
      s.moving?'球在滚动':playing?(s.ballInHand?(freeCue()?'轮到你摆放自由球':'对手的自由球'):
        s.canShoot?(s.localDuel?'当前玩家出杆':'轮到你出杆'):s.seats[s.turn]?.isAI?'AI 瞄准中':'等待对方出杆'):
      s.canStart?'到终端开球':'等待取杆';
    const remaining=new Set(s.balls.filter(b=>!b.pocketed).map(b=>b.id));
    rack.replaceChildren(...rackOrder.filter(id=>remaining.has(id)).map(id=>{
      const dot=el('span','pool-dot'+(id===8?' eight':id>8?' stripe':' solid'),id);
      dot.style.setProperty('--ball',ballColor(id));
      dot.style.gridColumn=String(id===8?1:id>8?id-7:id+1);
      dot.style.gridRow=id===8?'1 / 3':id>8?'2':'1';
      dot.setAttribute('aria-label',id===8?'黑八':`${id} 号${groupName(id>8?'stripe':'solid')}`);
      return dot;
    }));
    note.textContent=[s.foul?'犯规':'',s.notice||'',s.potted?.length?'入袋 '+s.potted.join('、'):''].filter(Boolean).join('　·　');
  }
  return {
    frame,mouseDown,mouseUp,mouseMove,canAimNow,interact,
    get placementFirstPerson(){return placementCamera!==null;},
    getAimPresentation(){
      if(!projectedCue)return null;
      // The walker updates its actual shaft and torso after the camera frame.
      const pose=controlledActor?.cueRig?.presentation?.();
      if(!pose?.aimed)return {...projectedCue,bodyGap:null};
      const screen=point=>project.copy(point).project(controlledCamera).toArray();
      const head=controlledActor.headGroup?.getWorldPosition(foot);
      return {...projectedCue,butt:screen(pose.butt),tip:screen(pose.tip),head:head?screen(head):null,
        bodyGap:pose.bodyGap,chestGap:pose.chestGap,headGap:pose.headGap,bodyOffset:pose.bodyOffset};
    },
    update(next){
      if(closed||!next?.balls?.length)return;
      const now=performance.now();
      const sound=poolSoundBetween(s,next,now-stamp);
      if(sound&&(sound.event!=='clack'||now-lastImpact>65)){
        if(sound.event==='clack')lastImpact=now;
        window.HoldLabAudio?.playPool?.(sound.event,sound.level);
      }
      const newRound=!s||s.floorId!==next.floorId||s.roundId!==next.roundId||s.config.mode!==next.config.mode;
      updateVictory(next,newRound);
      const changed=newRound||s?.phase!==next.phase||s?.paused!==next.paused||s?.revision!==next.revision;
      if(changed){pending=null;placement=null;sharedPlacement=null;}
      if(newRound||s?.ballInHand?.seat!==next.ballInHand?.seat){placementDismissed=false;clearPlacement();}
      if(newRound||next.paused||next.ballInHand)stroke=null;
      if(next.ballInHand){cameraBlend=0;lastRig=null;releaseCamera();setFlag('cameraFov',String(walkFov));}
      s=next;stamp=now;remotePlacementAt=next.cuePreview?now:-Infinity;
      if(!canPlace()||(!s.ballInHand.holding&&placementCamera))clearPlacement();
      if(changed||!ready())cancel();
      hudUpdate();inputHud();
    },
    updateWalk(next){worldFrame=next;},
    setUiBlocked(next){blocked=Boolean(next);if(blocked){clearPlacement();cancel();}else inputHud();},
    dismiss(){placementDismissed=freeCue();clearPlacement();cancel();},
    resumePlacement(){placementDismissed=false;},
    get movementYaw(){return left&&rig?Math.atan2(rig.dx,rig.dz):null;},
    close(){
      if(closed)return;
      closed=true;hideVictory();clearPlacement();cancel();releaseCamera();
      placementGuide.close();guides.removeFromParent();
      for(const object of worldGuide.children){object.geometry.dispose();object.material.dispose();}
      for(const key of ['renderer','aiming','charging','reach','target','poolRevision','cameraFov','canAim','ballInHand','placement','cuePickup','cueHeldBy','cuePreview'])delete flags[key];
      wrap.remove();
    }
  };
}
