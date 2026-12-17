import * as T from './vendor/three.module.js';

export const FOG_SEAT_COUNT=9;

// Accept only the publicly visible identity fields. Private phase, role, faction,
// and whisper targets are deliberately not inputs to scene selection.
export function projectFogSeats(seats){
  const projected=new Map();
  if(!Array.isArray(seats))return projected;
  for(let i=0;i<seats.length;i++){
    const player=seats[i];
    if(!player||player.away||player.leftTable||player.occupied===false)continue;
    const seat=player.seatIndex??player.seat??i;
    const name=player.name??player.nickname;
    if(!Number.isInteger(seat)||seat<0||seat>=FOG_SEAT_COUNT||projected.has(seat))continue;
    if(!player.uid&&!player.clientUid&&!player.bot&&!player.ai&&!player.isAI&&!player.occupied&&(!name||name==='空位'))continue;
    projected.set(seat,{seat,uid:player.uid??player.clientUid??null,name:String(name??''),avatar:player.avatar});
  }
  return projected;
}

const ray=new T.Raycaster(), ndc=new T.Vector2();
export function pickFogSeat(camera,units,rect,x,y,selfSeat){
  if(!camera||!units?.size||!rect||rect.width<=0||rect.height<=0)return null;
  const u=(x-rect.left)/rect.width,v=(y-rect.top)/rect.height;
  if(!(u>=0&&u<=1&&v>=0&&v<=1))return null;
  const meshMembers=new Map();
  for(const [seat,actor] of units){
    if(!actor?.visible)continue;
    let shown=true;
    for(let p=actor.parent;p;p=p.parent)if(!p.visible){shown=false;break;}
    if(!shown)continue;
    actor.updateWorldMatrix(true,true);
    actor.traverseVisible(mesh=>{if(mesh.isMesh)meshMembers.set(mesh,seat);});
  }
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc.set(u*2-1,1-v*2),camera);
  const first=ray.intersectObjects([...meshMembers.keys()],false)[0];
  const seat=meshMembers.get(first?.object);
  return seat===undefined||seat===selfSeat?null:seat;
}

export function bindFogSeatPointer(canvas,document,readScene,notify){
  let press=null;
  function down(event){
    const context=readScene();
    press=null;
    if(!context||document.pointerLockElement||event.button!==0||event.isPrimary===false||event.defaultPrevented)return;
    press={token:context.token,id:event.pointerId,x:event.clientX,y:event.clientY};
  }
  function move(event){
    if(press?.id===event.pointerId&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>7)press=null;
  }
  function up(event){
    const start=press;press=null;
    const context=readScene();
    if(!start||!context||context.token!==start.token||start.id!==event.pointerId||document.pointerLockElement||
      event.button!==0||event.isPrimary===false||event.defaultPrevented||Math.hypot(event.clientX-start.x,event.clientY-start.y)>7)return;
    const seat=pickFogSeat(context.camera,context.units,canvas.getBoundingClientRect(),event.clientX,event.clientY,context.selfSeat);
    if(seat!=null)notify(seat);
  }
  function cancel(){press=null;}
  const handlers={pointerdown:down,pointermove:move,pointerup:up,pointerleave:cancel,pointercancel:cancel};
  for(const [type,handler] of Object.entries(handlers))canvas.addEventListener(type,handler);
  return ()=>{
    cancel();
    for(const [type,handler] of Object.entries(handlers))canvas.removeEventListener(type,handler);
  };
}

export function paintFogBellFelt(ctx,w,h,text='血染钟楼',phase='waiting'){
  ctx.save();
  ctx.translate(w/2,h/2);
  ctx.scale(w/1536,h/1024);
  const wash=ctx.createRadialGradient(0,0,30,0,0,790);
  const palette=({day:['#315453','#11292e'],vote:['#523341','#251c2a'],finished:['#584632','#261f27']})[phase]||['#2a415e','#0c182b'];
  wash.addColorStop(0,palette[0]);wash.addColorStop(1,palette[1]);
  ctx.fillStyle=wash;ctx.fillRect(-768,-512,1536,1024);
  ctx.strokeStyle='#c59e64';ctx.fillStyle='#e8c481';
  const oval=(x,y,width)=>{ctx.lineWidth=width;ctx.beginPath();ctx.ellipse(0,0,x,y,0,0,Math.PI*2);ctx.stroke();};
  oval(690,435,3);oval(681,426,1);
  ctx.save();
  ctx.scale(1,.98);
  for(let i=0;i<60;i++){
    ctx.rotate(Math.PI/30);
    const hour=i%5===0;
    ctx.fillRect(hour?-3:-1,-278,hour?6:2,hour?24:10);
  }
  oval(290,290,2);oval(298,298,1);oval(242,242,1);
  ctx.restore();
  ctx.fillStyle='#f2d69c';
  ctx.beginPath();ctx.arc(0,-92,54,.25*Math.PI,1.75*Math.PI);
  ctx.arc(20,-112,49,1.62*Math.PI,.31*Math.PI,true);ctx.closePath();ctx.fill();
  for(const [x,y,r] of [[22,-99,12],[51,-136,7],[-84,-62,6],[0,144,9]]){
    ctx.beginPath();ctx.moveTo(x,y-r*1.55);ctx.lineTo(x+r,y);ctx.lineTo(x,y+r*1.55);ctx.lineTo(x-r,y);ctx.closePath();ctx.fill();
  }
  ctx.textAlign='center';ctx.textBaseline='middle';
  ctx.font='600 54px "Microsoft YaHei", sans-serif';ctx.fillText(text,0,38,420);
  ctx.font='23px Georgia, serif';ctx.fillText('H O L D L A B',0,101);
  ctx.restore();
}

export function createFogbellSeats(scene,{angles,seatPosition,chairTemplate,avatars,makeActor,dispose,cushionY}){
  const root=new T.Group(),records=new Map(),units=new Map();
  root.name='Fogbell seats';scene.add(root);
  const chairs=angles.map(angle=>{
    const chair=chairTemplate.clone();
    chair.position.copy(seatPosition(angle));
    chair.rotation.y=Math.atan2(-chair.position.x,-chair.position.z);
    root.add(chair);return chair;
  });
  function remove(index,actor){
    actor.root.removeFromParent();dispose(actor.root);
    records.delete(index);units.delete(index);
  }
  return {
    root,units,records,chairs,
    update(seats){
      const shown=projectFogSeats(seats),uids=new Set();
      for(const [index,actor] of records)if(!shown.has(index))remove(index,actor);
      for(const [index,player] of shown){
        if(player.uid)uids.add(player.uid);
        const type=avatars.includes(player.avatar)?player.avatar:avatars[index%avatars.length];
        let actor=records.get(index);
        if(actor?.type!==type){
          if(actor)remove(index,actor);
          actor=makeActor(type);actor.root.position.set(0,cushionY,.18);
          chairs[index].add(actor.root);
          records.set(index,actor);units.set(index,actor.root);
        }
      }
      return uids;
    },
    close(){root.removeFromParent();dispose(root);root.clear();records.clear();units.clear();}
  };
}
