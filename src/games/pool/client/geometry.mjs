// Render in clubhouse world units. The table engine still works in metres.
const layout=globalThis.HoldLabProtocol?.CLUB_LAYOUT;
const dimensions=layout?.poolTable;
const cueRack=layout?.poolCueRack??{x:-9,z:4,halfWidth:.625,halfDepth:.28};
export const POOL_SCALE=dimensions?.scale??3.15, FELT_Y=1.03;
export const HALF_X=dimensions?.halfWidth??4.39, HALF_Z=dimensions?.halfDepth??2.35;
export const BALL_R=.028575, WORLD_R=BALL_R*POOL_SCALE, RAIL_Y=dimensions?.railHeight??1.16;
export const CUE_LENGTH=3.25, CUE_MAX_PULL=.40;
const INNER_X=1.28*POOL_SCALE, INNER_Z=.638*POOL_SCALE;
export const ROOM={x:12,zMin:-11,zMax:11}, BODY_R=.45;
export const WALK_SPEED=4.4, AIM_ARC=Math.PI*.16;
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
export const angleBetween=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
const inTable=(x,z,pad)=>Math.abs(x)<HALF_X+pad&&Math.abs(z)<HALF_Z+pad;
const inRoom=(x,z,pad=0)=>Math.abs(x)<=ROOM.x-pad&&z>=ROOM.zMin+pad&&z<=ROOM.zMax-pad;
const inRack=(x,z,pad)=>Math.abs(x-cueRack.x)<cueRack.halfWidth+pad&&Math.abs(z-cueRack.z)<cueRack.halfDepth+pad;
export const validWalk=p=>!!p&&Number.isFinite(p.x)&&Number.isFinite(p.z)&&Number.isFinite(p.yaw);
export function walkBlocked(x,z,people=[]){
  return !inRoom(x,z)||inTable(x,z,BODY_R)||inRack(x,z,BODY_R)||
    people.some(p=>(p.y??0)<1.8&&Math.hypot(x-p.x,z-p.z)<.96);
}
export function moveStand(stand,dx,dz,people=[]){
  let {x,z}=stand;
  function blocked(nx,nz){
    if(walkBlocked(nx,nz))return true;
    return people.some(p=>(p.y??0)<1.8&&Math.hypot(nx-p.x,nz-p.z)<.96&&
      Math.hypot(nx-p.x,nz-p.z)<=Math.hypot(x-p.x,z-p.z)+1e-6);
  }
  const n=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.12));
  for(let i=0;i<n;i++){
    const nx=clamp(x+dx/n,-ROOM.x,ROOM.x),nz=clamp(z+dz/n,ROOM.zMin,ROOM.zMax);
    if(!blocked(nx,nz)){x=nx;z=nz;continue;}
    if(!blocked(nx,z))x=nx;
    if(!blocked(x,nz))z=nz;
  }
  return {...stand,x,z};
}
export function aimFromStand(stand,ball){
  const x=ball.x*POOL_SCALE-stand.x,z=ball.z*POOL_SCALE-stand.z;
  return Math.hypot(x,z)>1e-6?Math.atan2(z,x):Math.atan2(Math.cos(stand.yaw),Math.sin(stand.yaw));
}
// Distance along a ray to leave a rectangle, assuming the ray starts inside it.
function exit(x,z,dx,dz,minX,maxX,minZ,maxZ){
  return Math.min(Math.abs(dx)<1e-7?Infinity:((dx>0?maxX:minX)-x)/dx,
    Math.abs(dz)<1e-7?Infinity:((dz>0?maxZ:minZ)-z)/dz);
}
export function shotRig(ball,direction,balls=[],stand=null){
  const x=ball.x*POOL_SCALE,z=ball.z*POOL_SCALE,dx=Math.cos(direction),dz=Math.sin(direction);
  const centerY=FELT_Y+WORLD_R;
  const rail=Math.max(0,exit(x,z,-dx,-dz,-INNER_X,INNER_X,-INNER_Z,INNER_Z));
  // This is a visual cue elevation, not a physics spin/jump control. Use the
  // face of the cushion at the top rail and the near face of intervening balls.
  let requiredSlope=Math.max(.034,(RAIL_Y+.068-centerY)/Math.max(.032,rail));
  for(const obstacle of balls){
    if(!obstacle.id||obstacle.pocketed)continue;
    const ox=(ball.x-obstacle.x)*POOL_SCALE,oz=(ball.z-obstacle.z)*POOL_SCALE;
    const behind=ox*dx+oz*dz,side=ox*dz-oz*dx;
    if(behind>0&&behind<CUE_LENGTH+CUE_MAX_PULL+.15&&Math.abs(side)<WORLD_R+.019){
      requiredSlope=Math.max(requiredSlope,Math.sqrt((WORLD_R+.019)**2-side**2)/Math.max(.04,behind-.040));
    }
  }
  // Cushion/ball elevation affects the model, never whether a near-corner
  // stroke is allowed. Keep the visual shaft low enough for a clear view.
  const slope=clamp(requiredSlope,.034,.58), axisScale=Math.hypot(1,slope);
  const run=CUE_LENGTH/axisScale, contact=WORLD_R/axisScale;
  const safeBack=exit(x,z,-dx,-dz,-ROOM.x+.24,ROOM.x-.24,ROOM.zMin+.24,ROOM.zMax-.24);
  const cueLimit=Math.min(safeBack,(4.18-centerY)/slope);
  const lateral=stand?(stand.x-x)*dz-(stand.z-z)*dx:.30;
  const stance=stand?(x-stand.x)*dx+(z-stand.z)*dz:
    exit(x+dz*lateral,z-dx*lateral,-dx,-dz,-HALF_X-.48,HALF_X+.48,-HALF_Z-.48,HALF_Z+.48);
  const hip=stand?{x:stand.x,z:stand.z}:{x:x+dz*lateral-dx*stance,z:z-dx*lateral-dz*stance};
  const maxPull=Math.max(0,Math.min(CUE_MAX_PULL, cueLimit-run-contact, .43-slope*.22));
  const reason=!Number.isFinite(stance)||!Number.isFinite(lateral)||stance<.30||Math.abs(lateral)>1.35?'align':
    stance>contact+CUE_LENGTH+.85?'distance':(stand?.y??0)>.16?'clearance':null;
  return {x,z,dx,dz,centerY,slope,requiredSlope,stance,lateral,run,rail,safeBack,hip,
    maxPull,reachable:reason===null,reason};
}
export function pointOnCue(rig,setback){
  return {x:rig.x-rig.dx*setback,y:rig.centerY+rig.slope*setback,z:rig.z-rig.dz*setback};
}
export function tipAt(rig,pull=0){
  // Intersect the sphere along the shaft's full 3D axis, not only in plan view.
  const setback=WORLD_R/Math.hypot(1,rig.slope)+clamp(Number.isFinite(pull)?pull:0,0,rig.maxPull??CUE_MAX_PULL);
  return {...pointOnCue(rig,setback),setback};
}
// Shorten the follow-camera boom before it reaches a wall. The sightline may
// look over the table, but the near plane cannot enter the cushion or the rack.
export function clearEye(anchor,desired){
  const n=Math.max(1,Math.ceil(Math.hypot(desired.x-anchor.x,desired.y-anchor.y,desired.z-anchor.z)/.09));
  let eye={x:clamp(anchor.x,-ROOM.x+.28,ROOM.x-.28),y:clamp(anchor.y,RAIL_Y+.20,4.6),z:clamp(anchor.z,ROOM.zMin+.28,ROOM.zMax-.28)};
  const start=eye;
  for(let i=1;i<=n;i++){
    const q={x:start.x+(desired.x-start.x)*i/n,y:start.y+(desired.y-start.y)*i/n,z:start.z+(desired.z-start.z)*i/n};
    if(!inRoom(q.x,q.z,.28)||q.y<.24||q.y>4.6||q.y<RAIL_Y+.20&&inTable(q.x,q.z,.23)||q.y<2.25&&inRack(q.x,q.z,.20))break;
    eye=q;
  }
  return eye;
}
