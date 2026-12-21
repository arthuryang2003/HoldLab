// The clubhouse owns pointer lock and raw events.
const clamp=(value,low,high)=>Math.min(high,Math.max(low,value));

export function createAimAdjuster(arc){
  let turn=0,tilt=0,turnPending=0,tiltPending=0;
  return {
    add(dx,dy,sensitivity=1,fine=false){
      if(!Number.isFinite(dx)||!Number.isFinite(dy))return;
      const scale=Number.isFinite(sensitivity)?clamp(sensitivity,.2,3):1;
      const incomingTurn=clamp(dx,-105,105)*(fine?.00068:.00365)*scale;
      const incomingTilt=clamp(-dy,-90,90)*(fine?.0019:.0062)*scale;
      turnPending=clamp(turnPending+incomingTurn,-.24,.24);
      tiltPending=clamp(tiltPending+incomingTilt,-.26,.26);
    },
    step(dt,drain=false){
      const sample=drain?1:1-Math.exp(-clamp(dt,0,.065)*30);
      const changeTurn=turnPending*sample,changeTilt=tiltPending*sample;
      turnPending-=changeTurn;tiltPending-=changeTilt;
      turn=clamp(turn+changeTurn,-arc,arc);tilt=clamp(tilt+changeTilt,-.43,.95);
      return {turn,tilt};
    },
    reset(){turn=tilt=turnPending=tiltPending=0;}
  };
}

export {cuePlacementLegal} from '../placement.mjs';

export const initialCuePlacementTilt=(height,distance)=>clamp(Math.atan2(height,distance),4*Math.PI/180,82*Math.PI/180);
export function adjustCuePlacementTilt(tilt,dy,sensitivity=1,fine=false){
  if(!Number.isFinite(dy))return tilt;
  const scale=Number.isFinite(sensitivity)?clamp(sensitivity,.2,3):1;
  return clamp(tilt+clamp(dy,-105,105)*scale*(fine?.00065:.002),4*Math.PI/180,82*Math.PI/180);
}

// Intersect the placement camera's centre ray with the table-local cloth plane.
export function cuePlacementPoint(origin,direction){
  if(![origin.x,origin.y,origin.z,direction.x,direction.y,direction.z].every(Number.isFinite)||
    origin.y<=0||direction.y>=-1e-6)return null;
  const length=-origin.y/direction.y;
  return {x:origin.x+length*direction.x,z:origin.z+length*direction.z};
}

// The line and the submitted direction use the same rail and contact geometry,
// with the authoritative ball coordinates still in physical metres.
export function predictContact(ball,dir,balls,{width,depth,radius}){
  const {x,z}=ball,{dx,dz}=dir;
  const wallX=Math.abs(dx)<1e-6?Infinity:(Math.sign(dx)*(width-radius)-x)/dx;
  const wallZ=Math.abs(dz)<1e-6?Infinity:(Math.sign(dz)*(depth-radius)-z)/dz;
  let distance=Math.max(0,Math.min(wallX,wallZ)),target=null;
  const span=radius*2;
  for(const next of balls){
    if(!next.id||next.pocketed)continue;
    const ox=next.x-x,oz=next.z-z,longitudinal=ox*dx+oz*dz,perpendicular=ox*dz-oz*dx;
    if(longitudinal<=0||Math.abs(perpendicular)>=span)continue;
    const contact=longitudinal-Math.sqrt(span**2-perpendicular**2);
    if(contact<distance&&contact>=-.001){distance=Math.max(0,contact);target=next;}
  }
  return {x:x+dx*distance,z:z+dz*distance,target};
}
