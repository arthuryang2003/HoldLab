import {BALL_R} from './geometry.mjs';

// The server commits a pot at the capture radius. The painted cloth extends
// farther: carry the visible ball to the actual slate cut before lowering it.
export function beginPocketRoll(layout, result, position, speed){
  const distance=p=>Math.hypot(result.x-p.x,result.z-p.z);
  const p=layout.reduce((best,next)=>distance(next)<distance(best)?next:best);
  const {x,z,ox,oz,fallU,sinkU}=p;
  const u=(position.x-x)*ox+(position.z-z)*oz;
  // A fast extrapolated ball may already be over the edge. Never pull it back.
  const lip=Math.max(fallU,Math.min(u,sinkU));
  const edgeX=x+ox*lip,edgeZ=z+oz*lip;
  const run=Math.hypot(edgeX-position.x,edgeZ-position.z);
  return {startX:position.x,startZ:position.z,edgeX,edgeZ,endX:x+ox*sinkU,endZ:z+oz*sinkU,
    duration:Math.min(.13,run/Math.max(.78,speed)),elapsed:0};
}

// Compute from elapsed time, not the number of frames received since the pot.
export function advancePocketRoll(roll,dt,out){
  roll.elapsed+=dt;
  if(roll.elapsed<roll.duration){
    const t=roll.elapsed/roll.duration;
    out.set(roll.startX+(roll.edgeX-roll.startX)*t,BALL_R,roll.startZ+(roll.edgeZ-roll.startZ)*t);
    return true;
  }
  const t=Math.min(1,(roll.elapsed-roll.duration)/.16);
  const intoWell=1-(1-t)**3;
  out.set(roll.edgeX+(roll.endX-roll.edgeX)*intoWell,BALL_R-.12*t*t,
    roll.edgeZ+(roll.endZ-roll.edgeZ)*intoWell);
  return t<1;
}
