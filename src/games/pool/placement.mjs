// Pool positions below use table-local metres; actor height is measured from the room floor.
export const poolPlacementRules=Object.freeze({width:1.27,depth:.635,radius:.028575,pocket:.061});

export function cuePlacementNear(stand,{width,depth}=poolPlacementRules){
  return Boolean(stand&&[stand.x,stand.y,stand.z].every(Number.isFinite)&&stand.y<.13&&
    Math.hypot(Math.max(0,Math.abs(stand.x)-width),Math.max(0,Math.abs(stand.z)-depth))<.48);
}

export function cuePickupStatus(stand,ball,rules=poolPlacementRules){
  if(!cuePlacementNear(stand,rules)||!ball||ball.pocketed)return 'far';
  const dx=ball.x-stand.x,dz=ball.z-stand.z,distance=Math.hypot(dx,dz);
  // A ball on the centre line must be reachable from either long rail.
  if(!Number.isFinite(distance)||distance>1.05)return 'far';
  const facing=dx*Math.sin(stand.yaw)+dz*Math.cos(stand.yaw);
  return facing>=distance*Math.cos(43*Math.PI/180)?'ready':'turn';
}

export function onPoolFelt(point,{width,depth}=poolPlacementRules){
  return Boolean(point&&Number.isFinite(point.x)&&Number.isFinite(point.z)&&
    Math.abs(point.x)<=width&&Math.abs(point.z)<=depth);
}

export function cuePlacementLegal(point,balls,rules=poolPlacementRules){
  if(!onPoolFelt(point,rules))return false;
  const {width,depth,radius,pocket}=rules,{x,z}=point,ax=Math.abs(x),az=Math.abs(z);
  if(ax>width-radius||az>depth-radius||Math.hypot(Math.min(ax,width-ax),depth-az)<pocket+radius)return false;
  return balls.every(b=>b.id===0||b.pocketed||Math.hypot(x-b.x,z-b.z)>=2*radius);
}
