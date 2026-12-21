'use strict';

const {POOL_AI_UID,DIFFICULTIES,makePlanner,strokeSpeed}=require('./ai');
const {CLUB_LAYOUT}=require('../../shared/protocol');
const {cuePickupStatus,cuePlacementLegal,onPoolFelt,poolPlacementRules}=require('./placement.mjs');

// Units are metres and seconds. Four substeps per 60 Hz frame keep even
// a maximum-power break well below one ball diameter per step.
const {width:X,depth:Z,radius:R,pocket:POCKET}=poolPlacementRules;
const D=2*R,DT=1/240;
const AIM_TTL_MS=1200;
const AI_DELAY={think:420,pickup:220,place:380,aim:330,release:450};
const poolConfig=value=>{
  if(value?.mode==='solo'||value?.mode==='duel')return {mode:value.mode};
  if(value?.mode!=='ai')return null;
  const difficulty=value.difficulty===undefined?'normal':value.difficulty;
  return DIFFICULTIES.includes(difficulty)?{mode:'ai',difficulty}:null;
};
const group=id=>id===0||id===8?null:id<8?'solid':'stripe';
const speed=b=>Math.hypot(b.vx,b.vz);
const position=b=>Number.isFinite(b?.x)&&Math.abs(b.x)<=X+2*R&&Number.isFinite(b?.z)&&Math.abs(b.z)<=Z+2*R;
const poolCount=n=>Number.isSafeInteger(n)&&n>=0;
const seatNumber=n=>n===0||n===1;
const ballId=n=>Number.isInteger(n)&&n>=0&&n<=15;
const ballIds=ids=>Array.isArray(ids)&&ids.length<=16&&ids.every(ballId);
const saveError=()=>new Error('桌球存档无效。');
const waitingForSaved='请等待存档中的持杆玩家重新连接后再继续。';
const validCuePosition=(balls,x,z)=>cuePlacementLegal({x,z},balls);
function rack(){
  const ball=(id,x,z)=>({id,x,z,vx:0,vz:0,pocketed:false});
  const balls=[ball(0,-.64,0)];
  const ids=[1,10,3,4,8,11,13,2,9,6,7,15,5,12,14];
  for(let row=0;row<5;row++)for(let col=0;col<=row;col++)
    balls.push(ball(ids.shift(),.635+row*(D+.00015)*Math.sqrt(.75),(col-row/2)*(D+.00015)));
  return balls.sort((a,b)=>a.id-b.id);
}
function step(balls,stroke){
  for(const b of balls){
    if(b.pocketed)continue;
    b.x+=b.vx*DT;b.z+=b.vz*DT;
    const ax=Math.abs(b.x),az=Math.abs(b.z);
    const side=ax<.066;
    if(Math.hypot(side?ax:X-ax,Z-az)<POCKET || ax>X+R || az>Z+R){
      b.pocketed=true;b.vx=b.vz=0;stroke.potted.push(b.id);continue;
    }
    if(ax>X-R && az<Z-.053){
      b.x=Math.sign(b.x)*(X-R);
      if(b.vx*b.x>0)b.vx*=-.80;
    }
    if(az>Z-R && ax<X-.053 && ax>.055){
      b.z=Math.sign(b.z)*(Z-R);
      if(b.vz*b.z>0)b.vz*=-.80;
    }
    const v=speed(b);
    if(v>0){
      const damp=Math.max(0,1-(.225+.12*v)*DT/v);
      b.vx*=damp;b.vz*=damp;
      if((b.vx*b.vx+b.vz*b.vz)<.000064)b.vx=b.vz=0;
    }
  }
  for(let i=0;i<balls.length;i++){
    const a=balls[i];if(a.pocketed)continue;
    for(let j=i+1;j<balls.length;j++){
      const b=balls[j];if(b.pocketed)continue;
      const dx=b.x-a.x,dz=b.z-a.z,sq=dx*dx+dz*dz;
      if(sq>=D*D)continue;
      const dist=Math.sqrt(sq),nx=dist?dx/dist:1,nz=dist?dz/dist:0;
      const separate=(D-dist)*.5;
      a.x-=nx*separate;a.z-=nz*separate;b.x+=nx*separate;b.z+=nz*separate;
      const approaching=(a.vx-b.vx)*nx+(a.vz-b.vz)*nz;
      if(approaching<=0)continue;
      if(a.id===0&&stroke.first==null)stroke.first=b.id;
      const impulse=.975*approaching;
      a.vx-=nx*impulse;a.vz-=nz*impulse;b.vx+=nx*impulse;b.vz+=nz*impulse;
    }
  }
}
const planAI=makePlanner({X,Z,R,D,DT,validCuePosition,step});
function spot(balls,id,x){
  const b=balls[id];
  for(let n=0;n<180;n++){
    const px=x+Math.floor(n/17)*D*(x<0?1:-1),z=Math.ceil((n%17)/2)*D*(n%2?1:-1);
    if(balls.every(o=>o===b||o.pocketed||Math.hypot(px-o.x,z-o.z)>D+.001)){
      Object.assign(b,{x:px,z,vx:0,vz:0,pocketed:false});return;
    }
  }
}
class PoolTable{
  constructor(changed,practice=false){
    this.changed=changed;this.practice=practice;
    this.config={mode:practice?'solo':'duel'};
    this.members=new Map();this.roundId=0;this.revision=0;this.disposed=false;this.reset();
  }
  reset(){
    this.stopTimers();
    this.seats=[null,null];this.paused=false;this.phase='waiting';
    this.turn=0;this.shots=0;this.winner=null;this.groups=[null,null];
    this.balls=rack();this.moving=false;this.stroke=null;this.shot=null;this.aim=null;this.potted=[];
    this.ballInHand=null;this.cuePreview=null;
    this.savedOffline=new Set();
    this.notice='';this.foul=false;this.revision++;
  }
  stopTimers(){
    clearInterval(this.timer);this.timer=null;
    this.cancelAI();
  }
  destroy(){
    this.disposed=true;this.stopTimers();this.aim=null;this.cuePreview=null;
  }
  exportSave(){
    if(this.moving||this.balls.some(b=>b.vx!==0||b.vz!==0))throw new Error(this.paused?
      '请先继续桌球并等待所有球停稳后再保存。':'请等桌球全部停稳后再保存。');
    const shot=this.shot&&{...this.shot};
    if(shot?.uid===POOL_AI_UID)delete shot.uid;
    return {
      version:1,practice:this.practice,config:{...this.config},seats:[...this.seats],
      roundId:this.roundId,revision:this.revision,phase:this.phase,paused:this.paused,
      turn:this.turn,shots:this.shots,winner:this.winner,groups:[...this.groups],
      balls:this.balls.map(b=>({...b})),moving:false,stroke:structuredClone(this.stroke),
      shot,potted:[...this.potted],notice:this.notice,foul:this.foul,
      ballInHand:this.ballInHand?{...this.ballInHand}:null
    };
  }
  restoreSave(data,profiles){
    const config=poolConfig(data?.config),mode=config?.mode;
    if(this.disposed||data?.version!==1||!(profiles instanceof Map)||typeof data.practice!=='boolean'||!config||
      !Array.isArray(data.seats)||data.seats.length!==2||!poolCount(data.roundId)||!poolCount(data.revision)||!poolCount(data.shots)||
      !['waiting','playing','finished'].includes(data.phase)||typeof data.paused!=='boolean'||data.moving!==false||
      !seatNumber(data.turn)||(data.winner!==null&&!seatNumber(data.winner))||typeof data.notice!=='string'||typeof data.foul!=='boolean'||
      !Array.isArray(data.groups)||data.groups.length!==2||!data.groups.every(g=>[null,'solid','stripe'].includes(g))||!ballIds(data.potted)||
      !Array.isArray(data.balls)||data.balls.length!==16||!data.balls.every((b,i)=>position(b)&&b.id===i&&b.vx===0&&b.vz===0&&typeof b.pocketed==='boolean'))throw saveError();
    const members=new Map();
    for(const uid of data.seats){
      if(uid===null)continue;
      const member=profiles.get(uid);
      if(typeof uid!=='string'||!uid||uid===POOL_AI_UID||members.has(uid)||member?.clientUid!==uid)throw saveError();
      members.set(uid,member);
    }
    const targetCount=mode!=='duel'||data.practice?1:2;
    if(members.size>targetCount||data.phase!=='waiting'&&members.size!==targetCount)throw saveError();
    const {stroke,shot,ballInHand=null}=data;
    if(ballInHand!==null&&(!ballInHand||mode==='solo'||data.phase!=='playing'||!data.foul||
      !seatNumber(ballInHand.seat)||ballInHand.seat!==data.turn||typeof ballInHand.holding!=='boolean'||
      mode==='duel'&&!data.practice&&!data.seats[ballInHand.seat]))throw saveError();
    if((stroke!==null&&(!stroke||!ballIds(stroke.potted)||!ballIds(stroke.targets)||stroke.first!==null&&!ballId(stroke.first)||
      ![stroke.elapsed,stroke.windup,stroke.v].every(Number.isFinite)))||
      (shot!==null&&(!position(shot)||![shot.dx,shot.dz,shot.power].every(Number.isFinite)||
        shot.uid!==undefined&&!members.has(shot.uid))))throw saveError();

    this.stopTimers();
    this.practice=data.practice;this.config=config;this.seats=[...data.seats];this.members=members;
    this.savedOffline=new Set(members.keys());
    this.roundId=data.roundId;this.revision=data.revision;this.phase=data.phase;this.paused=data.phase==='playing'||data.paused;
    this.turn=data.turn;this.shots=data.shots;this.winner=data.winner;this.groups=[...data.groups];
    this.balls=data.balls.map(({id,x,z,vx,vz,pocketed})=>({id,x,z,vx,vz,pocketed}));this.moving=false;
    this.stroke=stroke===null?null:{first:stroke.first,potted:[...stroke.potted],targets:[...stroke.targets],elapsed:stroke.elapsed,windup:stroke.windup,v:stroke.v};
    this.shot=shot===null?null:{x:shot.x,z:shot.z,dx:shot.dx,dz:shot.dz,power:shot.power};
    if(this.shot&&shot.uid!==undefined)this.shot.uid=shot.uid;
    this.aim=null;this.cuePreview=null;
    this.ballInHand=ballInHand?{seat:ballInHand.seat,holding:ballInHand.holding}:null;
    this.potted=[...data.potted];this.notice=data.notice;this.foul=data.foul;
    return true;
  }
  canResume(){return this.savedOffline.size===0;}
  setConnected(uid,connected){
    if(!this.members.has(uid))return false;
    if(connected?!this.savedOffline.has(uid):this.savedOffline.has(uid))return true;
    if(connected)this.savedOffline.delete(uid);
    else{this.savedOffline.add(uid);this.aim=null;this.cuePreview=null;this.cancelAI();}
    this.changed();this.scheduleAI();return true;
  }
  get occupied(){return this.seats.filter(Boolean).length;}
  get localDuel(){return this.practice&&this.config.mode==='duel';}
  get aiMatch(){return this.config.mode==='ai';}
  get ready(){return !this.disposed&&this.canResume()&&this.occupied===(this.config.mode==='duel'&&!this.localDuel?2:1);}
  configure(config){
    const next=poolConfig(config);
    if(this.disposed||this.phase==='playing'||!next||next.mode!=='duel'&&this.occupied>1)return false;
    this.config=next;this.end();return true;
  }
  configureHeld(config,expected){
    const next=poolConfig(config);
    if(this.disposed||!next||next.mode===this.config.mode&&next.difficulty===this.config.difficulty||!expected||this.phase==='playing'||
      expected.roundId!==this.roundId||expected.revision!==this.revision||expected.confirmRestart!==false||this.moving||
      next.mode!=='duel'&&this.occupied>1)return false;
    this.config=next;
    return this.reRack(this.seats,false);
  }
  enter(member,seat){
    if(this.disposed||this.phase==='playing'||!seatNumber(seat)||this.seats[seat]||member.clientUid===POOL_AI_UID||this.members.has(member.clientUid)||
      (this.config.mode!=='duel'||this.localDuel)&&this.occupied)return false;
    this.seats[seat]=member.clientUid;this.members.set(member.clientUid,member);this.changed();return true;
  }
  leave(id){
    if(!this.members.delete(id))return;
    this.savedOffline.delete(id);this.seats[this.seats.indexOf(id)]=null;this.end();
  }
  end(keep=new Set(this.members.keys())){
    const seats=this.seats.map(id=>keep.has(id)?id:null);
    for(const id of this.members.keys())if(!keep.has(id))this.members.delete(id);
    return this.reRack(seats,false);
  }
  reRack(seats,playing){
    const savedOffline=this.savedOffline;
    this.reset();this.seats=seats;
    this.savedOffline=new Set(seats.filter(uid=>savedOffline.has(uid)));
    if(playing){
      this.roundId++;this.phase='playing';this.turn=this.localDuel||this.aiMatch||seats[0]?0:1;this.notice='开球';
    }
    this.changed();return true;
  }
  pause(paused){
    if(this.disposed||this.phase!=='playing'||this.paused===paused||!paused&&!this.canResume())return false;
    this.paused=paused;this.aim=null;this.cuePreview=null;this.revision++;
    if(paused)this.stopTimers();
    else if(this.moving)this.run();
    this.changed();this.scheduleAI();return true;
  }
  start(){
    if(!this.ready||this.phase==='playing')return false;
    return this.reRack(this.seats,true);
  }
  controlsTurn(id){
    return !this.disposed&&this.phase==='playing'&&!this.paused&&!this.moving&&this.canResume()&&this.members.has(id)&&
      (this.aiMatch?this.turn===0:this.localDuel||this.seats[this.turn]===id);
  }
  canShoot(id){return !this.ballInHand&&this.controlsTurn(id);}
  canPlaceCue(id){return this.ballInHand?.seat===this.turn&&this.controlsTurn(id);}
  canPickUpCueAt(actor){
    if(!actor)return false;
    const scale=CLUB_LAYOUT.poolTable.scale;
    return cuePickupStatus({x:actor.x/scale,y:actor.y??0,z:actor.z/scale,yaw:actor.yaw},this.balls[0])==='ready';
  }
  moveCue(id,{action,x,z,cancel},computer=false){
    if(computer?(!this.aiCanAct()||this.ballInHand?.seat!==1):!this.canPlaceCue(id))return false;
    if(action==='cue_pickup'){
      if(this.ballInHand.holding)return false;
      this.ballInHand={seat:this.turn,holding:true};
    }else{
      if(!this.ballInHand.holding)return false;
      if(action==='cue_preview'&&cancel===true){
        const active=this.cuePreview!==null;
        this.cuePreview=null;return active;
      }
      if(action==='cue_preview'){
        if(!onPoolFelt({x,z}))return false;
        this.cuePreview={x,z,valid:validCuePosition(this.balls,x,z),expiresAt:Date.now()+AIM_TTL_MS};return true;
      }
      if(!validCuePosition(this.balls,x,z))return false;
      Object.assign(this.balls[0],{x,z,vx:0,vz:0,pocketed:false});
      this.ballInHand=null;this.notice='白球已放置，可以击球';
    }
    this.cuePreview=null;this.revision++;this.changed();return true;
  }
  act(id,msg){
    if(!msg||!this.members.has(id)||msg.roundId!==this.roundId||msg.revision!==this.revision)return false;
    if(msg.action==='start')return this.start();
    if(['cue_pickup','cue_preview','cue_place'].includes(msg.action))return this.moveCue(id,msg);
    if(!this.canShoot(id))return false;
    if(msg.action==='aim')return this.updateAim(id,msg);
    if(msg.action!=='shoot')return false;
    return this.commitShot(id,msg);
  }
  commitShot(id,{dx,dz,power}){
    if(![dx,dz,power].every(Number.isFinite))return false;
    const n=Math.hypot(dx,dz);
    if(![dx,dz,n,power].every(Number.isFinite)||n<1e-6||power<=0||power>1)return false;
    const v=strokeSpeed(power);
    this.aim=null;
    this.shot={uid:id,x:this.balls[0].x,z:this.balls[0].z,dx:dx/n,dz:dz/n,power};
    this.stroke={first:null,potted:[],targets:this.targets(),elapsed:0,windup:24,v};
    this.shots++;this.moving=true;this.revision++;this.foul=false;this.notice='';this.potted=[];
    this.changed();
    if(this.moving&&!this.paused&&!this.disposed)this.run();
    return true;
  }
  updateAim(uid,{cancel,dx,dz,power}){
    if(cancel===true){
      const active=this.aim!==null&&Date.now()<this.aim.expiresAt;
      this.aim=null;return active;
    }
    if(![dx,dz,power].every(Number.isFinite)||power<0||power>1)return false;
    const scale=Math.max(Math.abs(dx),Math.abs(dz));
    if(!scale)return false;
    dx/=scale;dz/=scale;
    const n=Math.hypot(dx,dz);
    // A preview is transient: the human-action relay or computer scheduler publishes it.
    this.aim={uid,dx:dx/n,dz:dz/n,power,expiresAt:Date.now()+AIM_TTL_MS};
    return true;
  }
  aiCanAct(){
    return this.aiMatch&&this.ready&&this.phase==='playing'&&this.turn===1&&!this.moving&&!this.paused;
  }
  cancelAI(){
    clearTimeout(this.aiTimer);this.aiTimer=null;
  }
  queueAI(delay,stage){
    if(this.aiTimer||!this.aiCanAct())return;
    const round=this.roundId,revision=this.revision;
    this.aiTimer=setTimeout(()=>{
      this.aiTimer=null;
      if(this.aiCanAct()&&round===this.roundId&&revision===this.revision)stage();
    },delay);
    this.aiTimer.unref?.();
  }
  scheduleAI(){this.queueAI(AI_DELAY.think,()=>this.beginAI());}
  beginAI(){
    const free=this.ballInHand?.seat===1;
    const plan=planAI({balls:this.balls,targets:this.targets(),own:this.groups[1],difficulty:this.config.difficulty,free});
    if(!free){this.aimAI(plan);return;}
    const uid=POOL_AI_UID;
    if(!this.ballInHand.holding&&!this.moveCue(uid,{action:'cue_pickup'},true))return;
    this.queueAI(AI_DELAY.pickup,()=>{
      const {x,z}=plan;
      if(!this.moveCue(uid,{action:'cue_preview',x,z},true))return;
      this.changed();
      this.queueAI(AI_DELAY.place,()=>{
        if(this.moveCue(uid,{action:'cue_place',x,z},true))this.aimAI(plan);
      });
    });
  }
  aimAI(plan){
    if(!this.aiCanAct()||this.ballInHand)return;
    this.updateAim(POOL_AI_UID,{...plan,power:0});this.changed();
    this.queueAI(AI_DELAY.aim,()=>{
      this.updateAim(POOL_AI_UID,plan);this.changed();
      this.queueAI(AI_DELAY.release,()=>this.commitShot(POOL_AI_UID,plan));
    });
  }
  targets(){
    const own=this.groups[this.turn];
    const left=this.balls.filter(b=>!b.pocketed&&group(b.id)&&(!own||group(b.id)===own));
    return left.length?left.map(b=>b.id):[8];
  }
  run(){
    if(this.timer||this.disposed)return;
    this.timer=setInterval(()=>{this.advance(8);this.changed();},1000/30);
    this.timer.unref?.();
  }
  advance(steps){
    if(this.disposed||!this.moving||this.paused)return;
    for(let i=0;i<steps;i++){
      // The cue reaches the ball 100 ms after release. Keep the ball still during the forward stroke.
      if(this.stroke.windup>0){
        if(--this.stroke.windup>0)continue;
        this.balls[0].vx=this.shot.dx*this.stroke.v;
        this.balls[0].vz=this.shot.dz*this.stroke.v;
      }
      step(this.balls,this.stroke);this.stroke.elapsed+=DT;
      if(!this.balls.some(b=>!b.pocketed&&speed(b)>.001)||this.stroke.elapsed>16){
        this.finish();break;
      }
    }
    this.potted=this.stroke.potted.slice();
  }
  finish(){
    clearInterval(this.timer);this.timer=null;this.moving=false;this.revision++;
    for(const b of this.balls)b.vx=b.vz=0;
    const {potted,first,targets}=this.stroke;
    const solo=this.config.mode==='solo',scratch=potted.includes(0);
    this.foul=scratch||!targets.includes(first);
    this.notice=scratch?(solo?'母球落袋，母球已复位':'母球落袋'):first==null?'未碰到目标球':this.foul?'先碰到了错误的球':'';
    if(scratch)spot(this.balls,0,-.64);
    if(potted.includes(8)){
      const legal=!this.foul&&targets[0]===8;
      if(!solo||legal){
        this.winner=legal?this.turn:1-this.turn;this.phase='finished';this.foul=!legal;
        this.notice=legal?(solo?'清台成功':'合法打进黑八'):'违规打进黑八，对手获胜';return;
      }
      spot(this.balls,8,.635);this.foul=true;this.notice='黑八需最后打进，已复位';
    }
    if(solo){if(!this.notice)this.notice=potted.length?'好球，继续':'继续瞄准';return;}
    const firstColor=potted.find(id=>group(id));
    if(!this.foul&&!this.groups[this.turn]&&firstColor!=null){
      this.groups[this.turn]=group(firstColor);
      this.groups[1-this.turn]=group(firstColor)==='solid'?'stripe':'solid';
    }
    const retain=!this.foul&&this.groups[this.turn]&&potted.some(id=>group(id)===this.groups[this.turn]);
    if(!retain)this.turn=1-this.turn;
    if(this.foul){
      this.ballInHand={seat:this.turn,holding:false};
      this.notice+='，对手获得自由球';
    }
    if(!this.notice)this.notice=retain?'进球，继续击球':'换人击球';
    this.scheduleAI();
  }
  view(id){
    if(this.aim&&Date.now()>=this.aim.expiresAt)this.aim=null;
    if(this.cuePreview&&Date.now()>=this.cuePreview.expiresAt)this.cuePreview=null;
    const aim=this.aim,cuePreview=this.cuePreview;
    const shot=this.moving&&Number.isInteger(this.stroke?.first)?{...this.shot,first:this.stroke.first}:this.shot;
    const seatView=(uid,i)=>({uid,name:this.members.get(uid)?.nickname||(this.localDuel?'玩家 '+(i+1):'待取杆'),avatar:this.members.get(uid)?.avatar||(this.localDuel?'fox':null)});
    // The physical cue rack keeps the player's original slot; scoring always
    // presents the person in seat zero and the virtual opponent in seat one.
    const seats=this.aiMatch?[seatView(this.seats.find(Boolean)||null,0),{uid:POOL_AI_UID,name:'电脑',avatar:'fox',isAI:true}]:this.seats.map(seatView);
    const selfSeat=id&&this.members.has(id)&&!this.savedOffline.has(id)?(this.aiMatch?0:this.seats.indexOf(id)):-1;
    return {type:'pool_state',phase:this.phase,config:{...this.config},paused:this.paused,roundId:this.roundId,revision:this.revision,
      seats,selfSeat,turn:this.turn,shots:this.shots,moving:this.moving,canShoot:this.canShoot(id),localDuel:this.localDuel,
      aim:aim?{uid:aim.uid,dx:aim.dx,dz:aim.dz,power:aim.power}:null,shot,groups:this.groups.slice(),winner:this.winner,
      ballInHand:this.ballInHand?{...this.ballInHand}:null,canPlaceCue:this.canPlaceCue(id),cuePreview:cuePreview?{x:cuePreview.x,z:cuePreview.z,...(cuePreview.valid===false?{valid:false}:{})}:null,
      waitReason:this.canResume()?'':waitingForSaved,
      notice:!this.canResume()?waitingForSaved:this.ready?this.notice:(this.config.mode==='duel'?'等两位玩家取杆':'等玩家取杆'),foul:this.foul,potted:this.potted.slice(),
      balls:this.balls.map(b=>({...b}))};
  }
}
module.exports={PoolTable,rack,step,validCuePosition};
