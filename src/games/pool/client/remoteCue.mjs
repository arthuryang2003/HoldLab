import {HALF_X,HALF_Z,shotRig} from './geometry.mjs';

export function poolAISeat(view){
  return view?.config?.mode==='ai'?view.seats?.find(seat=>seat?.isAI===true&&seat.uid):null;
}

// Park outside the far long rail until the AI has a real shot line. The
// initial side is chosen once from the viewer, not updated as they move.
export function idlePoolAI(viewer){
  const x=viewer?.x>0?-HALF_X*.58:HALF_X*.58;
  const z=viewer?.z<0?HALF_Z+1.12:-HALF_Z-1.12;
  return {x,y:0,z,yaw:Math.atan2(-x,-z)};
}

// This is a projection of the public table, never an input/camera controller.
// Only the transition to a new stroke starts an animation. A snapshot received
// mid-shot (spectating, reconnecting or resuming) must not replay the strike.
export function createRemoteCue(){
  let view=null,received=0,stroke=null;
  function receive(next,now){
    if(next===view)return;
    const prev=view;
    view=next;received=now;
    const same=prev&&next&&prev.floorId===next.floorId&&prev.roundId===next.roundId&&prev.config?.mode===next.config?.mode;
    if(!same||next.paused||!next.moving||next.phase!=='playing')stroke=null;
    else if(next.shots!==prev.shots){
      const shot=next.shot;
      stroke=shot?.uid&&shot.uid!==next.seats[next.selfSeat]?.uid&&next.shots===prev.shots+1
        ?{...shot,at:now,balls:next.balls}:null;
    }
  }
  function aim(now){
    const a=view?.aim;
    return a&&now-received<1200&&view.phase==='playing'&&!view.paused&&!view.moving&&
      a.uid===view.seats[view.turn]?.uid&&a.uid!==view.seats[view.selfSeat]?.uid?a:null;
  }
  function project(uid,stand,now,virtual){
    if(stroke&&now-stroke.at>=380)stroke=null;
    const action=stroke||aim(now);
    if(!action||action.uid!==uid)return null;
    const ball=stroke||view.balls[0];
    if(!ball||![ball.x,ball.z,action.dx,action.dz].every(Number.isFinite))return null;
    const direction=Math.atan2(action.dz,action.dx),balls=stroke?.balls??view.balls;
    if(virtual){
      // The bot has no walk packet. Follow the back of its actual shot ray
      // to the padded table edge, with a hip offset from the shaft just like
      // a real walker. Stroke keeps the pre-hit white ball, not its new location.
      const {hip,dx,dz}=shotRig(ball,direction,balls);
      stand={...hip,y:0,yaw:Math.atan2(dx,dz)};
    }
    const rig=shotRig(ball,direction,balls,stand);
    // The observer's smoothed walk pose can lag the actual shooting stance.
    // Reachability was checked on the input side; don't suppress an accepted cue.
    rig.reachable=true;
    let pull=Math.min(rig.maxPull,.047+(Number(action.power)||0)*.32);
    if(stroke){
      const elapsed=Math.max(0,now-stroke.at);
      pull=elapsed<100?pull*(1-elapsed/100)**3:Math.min(rig.maxPull,.12*Math.min(1,(elapsed-100)/165));
    }
    return {rig,pull,aim:!stroke,stroke:!!stroke,remote:true,...(virtual&&{stand})};
  }
  return {receive,aim,pose:(uid,stand,now)=>project(uid,stand,now,false),
    poseAI(now){const seat=poolAISeat(view);return seat?project(seat.uid,null,now,true):null;},
    get ageStamp(){return received;}};
}
