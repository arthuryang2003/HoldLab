'use strict';

const FogScripts=require('../scripts');
const reference=require('../reference');
const {compile,autoPlan}=require('../narration');
const Brewing=require('../brewing');
const Rules=require('./brewing');
const botWhisper=require('./botWhisper');
const CAPACITY=9, MAX_TEXT=120, MAX_PAIR_MESSAGES=40;
const phaseKey={night:'night',day:'discussion',vote:'vote'};
const active=phase=>Object.hasOwn(phaseKey,phase);
const seatIndex=i=>Number.isInteger(i)&&i>=0&&i<CAPACITY;
const count=n=>Number.isSafeInteger(n)&&n>=0;
const teamName={light:'守序方',fog:'影盟'};
const botNames=['潮讯','盐灯','岬角','桅影','蓝礁','港值','渔火','渡铃','晚钟'];
const botUid=(round,seat)=>`fogbot:${round}:${seat}`;
const isBot=uid=>typeof uid==='string'&&uid.startsWith('fogbot:');
const rows=()=>Array.from({length:CAPACITY},()=>[]);
const empty=()=>Array(CAPACITY).fill(null);
const validText=text=>typeof text==='string'&&text.length>0&&text.length<=MAX_TEXT&&text===text.trim()&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text);
const invalidSave=()=>new Error('血染钟楼存档无效。');
const brewingPlan=p=>p&&p.mode==='brewing'&&Object.keys(p).length===3&&
  Number.isInteger(p.seats)&&p.seats>=5&&p.seats<=CAPACITY&&typeof p.test==='boolean';
const brewingSeconds=Object.freeze({night:30,discussion:90,vote:20});
const publicScript=(reference,ids,plan)=>({version:2,id:'trouble-brewing',title:reference.title,
  description:'暗流涌动 · 公开候选池，本局实际身份由系统私下分配。',seats:plan.seats,roles:[...ids],
  phaseSeconds:{...brewingSeconds}});

// v0.58.1 used eight-wide seat vectors. Migrate only a consistently shaped save;
// variable-length seat lists (e.g. nominators and occupied seats) are untouched.
function widenLegacySave(data){
  if(data?.version!==2||!Array.isArray(data.seats)||data.seats.length!==8)return data;
  const fields={seats:null,roles:null,moves:null,done:null,notes:[],alive:false};
  for(const key of ['draw','roleIndices'])if(data[key]!==undefined)fields[key]=null;
  const old=vector=>Array.isArray(vector)&&vector.length===8&&Object.keys(vector).length===8;
  if(!Object.keys(fields).every(key=>old(data[key])))throw invalidSave();
  const widened={...data};
  for(const [key,fill] of Object.entries(fields))widened[key]=[...data[key],fill];
  if(data.brewing){
    const state=data.brewing, gameFields={actual:null,shownAtDusk:null,alive:false,publicAlive:false,
      ghost:false,slayClaim:false,virginUsed:false,notes:[],moves:null};
    if(!Object.keys(gameFields).every(key=>old(state[key]))||state.day?.ballot&&!old(state.day.ballot.votes))throw invalidSave();
    widened.brewing={...state};
    for(const [key,fill] of Object.entries(gameFields))widened.brewing[key]=[...state[key],fill];
    if(state.day?.ballot)widened.brewing.day={...state.day,ballot:{...state.day.ballot,votes:[...state.day.ballot.votes,null]}};
  }
  return widened;
}

const defaultReference=reference.forTable(JSON.stringify({title:'暗流涌动',roles:Brewing.ids.map(id=>{
  const {name,ability,category}=Brewing.roles[id];
  return {id,name,ability,team:{townsfolk:'镇民',outsider:'外来者',minion:'爪牙',demon:'恶魔'}[category]};
})}));

class FogbellTable {
  constructor(changed,{practice=false,now=Date.now,rng=Math.random,setTimer=setTimeout,clearTimer=clearTimeout}={}){
    this.changed=changed??(()=>{});this.practice=Boolean(practice);
    this.now=now;this.rng=rng;this.setTimer=setTimer;this.clearTimer=clearTimer;
    this.config={script:structuredClone(FogScripts.presets[0])};
    this.roundId=0;this.revision=0;this.clockId=0;this.timer=null;this.reset();
  }
  get runningScript(){return this.narration?.script??this.config.script;}
  get active(){return active(this.phase);}
  get humanCount(){return this.seats.filter(uid=>uid&&!isBot(uid)).length;}
  get capacity(){return this.phase==='waiting'||this.reference?CAPACITY:this.config.script.seats;}
  get ready(){return !this.reference&&!this.active&&this.canResume()&&this.humanCount>=(this.practice?1:2)&&this.humanCount<=this.config.script.seats;}
  canResume(){return this.offline.size===0;}

  cancelClock(){
    this.clockId++;
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;
  }
  clearRound(){
    this.cancelClock();this.phase='waiting';this.round=0;this.paused=false;this.endsAt=null;this.remainingMs=0;
    this.narration=null;this.brewing=null;this.roleIndices=empty();
    this.roles=empty();this.alive=Array(CAPACITY).fill(false);this.moves=empty();this.done=empty();this.notes=rows();
    this.messages=[];this.history=[];this.winner=null;
  }
  reset(){
    this.reference=null;this.draw=empty();
    this.clearRound();this.seats=empty();this.members=new Map();this.offline=new Set();this.revision++;
  }
  clearForNextRound(keep){
    for(const uid of this.members.keys())if(isBot(uid)||!keep.has(uid)){
      this.members.delete(uid);this.offline.delete(uid);
    }
    this.seats=this.seats.map(uid=>this.members.has(uid)?uid:null);
    this.clearRound();
  }
  end(keep=new Set(this.members.keys())){
    this.clearForNextRound(keep);this.revision++;this.changed();return true;
  }
  // A shared roster stays inert until the manager confirms an explicit skill plan.
  setReference(source){
    if(this.phase!=='waiting'||this.draw.some(i=>i!==null))return false;
    const parsed=source===null?null:reference.forTable(source);
    if(parsed&&!parsed.ok)return false;
    this.reference=parsed;this.revision++;this.changed();return true;
  }
  configure(input){
    if(this.phase!=='waiting'||this.reference)return false;
    const result=FogScripts.validate(input?.script??input);
    if(!result.ok||result.script.seats<this.humanCount)return false;
    this.config={script:structuredClone(result.script)};this.revision++;this.changed();return true;
  }
  enter(member,seat){
    const uid=member?.clientUid;
    if(this.active||!seatIndex(seat)||typeof uid!=='string'||!uid||isBot(uid)||this.members.has(uid)||
      this.seats[seat]&&!isBot(this.seats[seat])||this.humanCount>=this.capacity||this.draw.some(i=>i!==null))return false;
    if(this.phase==='finished')this.clearForNextRound(new Set(this.members.keys()));
    this.seats[seat]=uid;this.members.set(uid,member);this.revision++;this.changed();return true;
  }
  makeBot(seat){
    const uid=botUid(this.roundId,seat);
    this.seats[seat]=uid;this.members.set(uid,{clientUid:uid,nickname:botNames[seat]+' · 电脑',avatar:['fox','shiba','bear','rabbit'][seat%4]});
  }
  leave(uid){
    const seat=this.seats.indexOf(uid);
    if(!seatIndex(seat)||!uid||isBot(uid))return false;
    this.members.delete(uid);this.offline.delete(uid);this.seats[seat]=null;
    if(this.reference){this.draw=empty();this.revision++;}
    this.messages=this.messages.filter(m=>m.from!==seat&&m.to!==seat);
    this.notes[seat]=[];this.moves[seat]=null;this.done[seat]=null;
    if(this.roles[seat]!=null||this.brewing?.seats.includes(seat))this.makeBot(seat);
    if(!this.humanCount)return this.end();
    this.changed();return true;
  }
  setConnected(uid,connected){
    if(!this.members.has(uid)||isBot(uid))return false;
    if(Boolean(connected)===!this.offline.has(uid))return true;
    if(connected)this.offline.delete(uid);else this.offline.add(uid);
    this.changed();return true;
  }
  randomIndex(n){return Math.min(n-1,Math.floor(this.rng()*n));}
  occupied(){return this.seats.flatMap((uid,i)=>uid?[i]:[]);}
  team(i){return this.roles[i]==null?null:FogScripts.roles[this.roles[i]].team;}
  ability(i){return this.roles[i]==null?'none':FogScripts.roles[this.roles[i]].ability;}
  start(){
    if(!this.ready)return false;
    return this.startRound();
  }
  startNarration(plan){
    if(this.active||!this.canResume()||this.draw.some(i=>i!==null))return false;
    if(plan?.mode==='brewing'){
      if(!brewingPlan(plan)||this.humanCount<(plan.test||this.practice?1:2)||this.humanCount>plan.seats)return false;
      const source=this.reference??defaultReference;
      const ids=source.ok&&Brewing.pool(source);
      if(!ids)return false;
      let deal;
      try{deal=Brewing.plan(ids,plan.seats,this.rng);}catch{return false;}
      this.reference=source;
      return this.startRound({plan:{...plan},script:publicScript(source,ids,plan)},{ids,deal});
    }
    if(this.reference&&Brewing.pool(this.reference))return false;
    if(this.reference&&plan&&typeof plan.test==='boolean'&&Object.keys(plan).length===1){
      const selected=autoPlan(this.reference,Math.max(5,this.humanCount));
      if(!selected)return false;
      plan={...selected,test:plan.test};
    }
    const result=compile(this.reference,plan,this.config.script);
    if(!result.ok)return false;
    const minimum=result.plan.test||this.practice?1:2;
    if(this.humanCount<minimum||this.humanCount>result.script.seats)return false;
    return this.startRound(result);
  }
  stepTest(){
    return this.narration?.plan.test===true&&this.advance(true);
  }
  startRound(narration=null,brewing=null){
    for(const uid of this.members.keys())if(isBot(uid))this.members.delete(uid);
    this.seats=this.seats.map(uid=>isBot(uid)?null:uid);
    this.clearRound();this.narration=narration;this.roundId++;this.round=1;
    // Fill gaps around the oval so a small group can face one another.
    while(this.occupied().length<this.runningScript.seats){
      const occupied=this.occupied();
      const gap=i=>{
        const distances=occupied.map(j=>Math.min(Math.abs(i-j),CAPACITY-Math.abs(i-j)));
        return 100*Math.min(...distances)+distances.reduce((sum,d)=>sum+d,0);
      };
      const seats=this.seats.flatMap((uid,i)=>uid?[]:[i]);
      seats.sort((a,b)=>gap(b)-gap(a));
      this.makeBot(seats[0]);
    }
    if(brewing){
      this.brewing=Rules.create({seats:this.occupied(),ids:brewing.ids,plan:brewing.deal},this.rng);
      this.syncBrewing(true);return true;
    }
    const cards=this.runningScript.roles.map((role,i)=>({role,index:narration?.plan.indices[i]??null}));
    for(let i=cards.length-1;i>0;i--){const j=this.randomIndex(i+1);[cards[i],cards[j]]=[cards[j],cards[i]];}
    this.occupied().forEach((seat,i)=>{this.roles[seat]=cards[i].role;this.roleIndices[seat]=cards[i].index;this.alive[seat]=true;});
    this.beginPhase('night');return true;
  }
  armClock(){
    this.cancelClock();
    const id=this.clockId;
    this.endsAt=this.now()+this.remainingMs;
    this.timer=this.setTimer(()=>{
      if(id!==this.clockId||!this.active||this.paused)return;
      const remaining=this.endsAt-this.now();
      if(remaining>0){this.remainingMs=remaining;this.armClock();return;}
      this.advance(this.narration?.plan.test===true);
    },this.remainingMs);
    this.timer?.unref?.();
  }
  beginPhase(phase){
    this.phase=phase;this.moves=empty();this.done=empty();this.revision++;
    this.remainingMs=this.runningScript.phaseSeconds[phaseKey[phase]]*1000;
    if(this.practice&&this.living().every(i=>isBot(this.seats[i])))this.remainingMs=Math.min(this.remainingMs,2400);
    this.armClock();this.changed();
  }
  syncBrewing(newStage){
    const projected=Rules.view(this.brewing,null);
    this.round=this.brewing.round;this.alive=[...projected.alive];this.history=projected.history;
    this.winner=projected.winner;
    if(this.brewing.phase==='finished'){
      this.cancelClock();this.phase='finished';this.endsAt=null;this.remainingMs=0;this.revision++;this.changed();
    }else if(newStage)this.beginPhase(this.brewing.phase);
    else this.changed();
  }
  brewingAuto(delegate){
    return this.occupied().filter(i=>delegate||isBot(this.seats[i])||this.offline.has(this.seats[i]));
  }
  pause(paused){
    if(!this.active||typeof paused!=='boolean'||paused===this.paused||(!paused&&!this.canResume()))return false;
    this.paused=paused;this.revision++;
    if(paused){this.remainingMs=Math.max(0,this.endsAt-this.now());this.cancelClock();this.endsAt=null;}
    else this.armClock();
    this.changed();return true;
  }

  living(){return this.occupied().filter(i=>this.alive[i]);}
  allies(seat){
    return this.team(seat)==='fog'?this.occupied().filter(i=>i!==seat&&this.team(i)==='fog'):[];
  }
  whisperTargets(seat){
    return this.occupied().filter(i=>i!==seat&&!this.offline.has(this.seats[i]));
  }
  choices(seat){
    if(!this.active||this.paused||!this.alive[seat]||this.done[seat])return [];
    const others=this.living().filter(i=>i!==seat);
    if(this.phase==='day')return [{kind:'ready',label:'准备投票'}];
    if(this.phase==='vote')return others.map(target=>({kind:'vote',target,label:'投票放逐'}));
    const ability=this.ability(seat);
    const nights=this.reference?.roles[this.roleIndices[seat]]?.activeNights;
    if(nights&&!nights.includes(this.round))return [{kind:'night',label:'结束夜间行动'}];
    const label={strike:'袭击',inspect:'调查阵营',guard:'守护',covert:'干扰调查',mask:'遮掩阵营',track:'查验行动'}[ability];
    let targets=ability==='guard'?this.living():others;
    if(ability==='strike')targets=this.round===1?[]:others.filter(i=>this.team(i)!==this.team(seat));
    return [
      ...(label?targets.map(target=>({kind:'night',target,label})):[]),
      {kind:'night',label:'结束夜间行动'}
    ];
  }
  act(uid,msg){
    const seat=uid&&!isBot(uid)&&!this.offline.has(uid)?this.seats.indexOf(uid):-1;
    if(seat<0||msg?.roundId!==this.roundId||msg.revision!==this.revision)return false;
    if(msg.kind==='whisper'){
      const to=msg.target,text=typeof msg.text==='string'&&msg.text.length<=MAX_TEXT?msg.text.trim():null;
      if(!validText(text)||!this.whisperTargets(seat).includes(to))return false;
      const same=m=>m.from===seat&&m.to===to||m.from===to&&m.to===seat;
      const computer=isBot(this.seats[to]);
      const previous=computer?this.messages.findLast(m=>m.from===seat&&m.to===to)?.text:undefined;
      const append=(from,to,text)=>{
        if(this.messages.filter(same).length>=MAX_PAIR_MESSAGES)this.messages.splice(this.messages.findIndex(same),1);
        this.messages.push({from,to,text,at:this.now()});
      };
      append(seat,to,text);
      if(computer){
        const own=this.brewing?Rules.view(this.brewing,to):null;
        const {role=null,team=null,notes=[],ballot=null,standings=[]}=own??{};
        const answer=botWhisper.reply({text,previous,sender:seat,seat:to,view:{
          phase:this.phase,role,team,notes:team==='light'?notes.map(({text})=>({text})):[],
          occupied:this.occupied(),alive:own?.alive??[...this.alive],ballot,
          standings:standings.map(({nominee,votes,threshold})=>({nominee,votes,threshold}))
        }});
        append(to,seat,answer);
      }
      this.changed({privateTo:computer?[uid]:[uid,this.seats[to]]});return true;
    }
    if(!this.active||this.paused||this.now()>=this.endsAt)return false;
    if(this.brewing){
      const stage=this.brewing.stage;
      if(!Rules.act(this.brewing,seat,{kind:msg.kind,targets:msg.targets},this.rng))return false;
      if(stage!==this.brewing.stage||this.brewing.phase!==this.phase){this.syncBrewing(true);return true;}
      const finishing=this.phase==='vote'&&['yes','no'].includes(msg.kind)?['yes','no']:
        this.phase==='day'&&msg.kind==='pass'?['pass']:null;
      if(finishing){
        const auto=new Set(this.brewingAuto(false));
        const ready=this.occupied().filter(i=>!auto.has(i)).every(i=>{
          const own=Rules.view(this.brewing,i);
          return own.submitted||!own.choices.some(c=>finishing.includes(c.kind));
        });
        if(ready&&this.advance())return true;
      }
      if(this.phase==='night'||this.phase==='vote')this.changed({privateTo:[uid]});
      else this.syncBrewing(false);
      return true;
    }
    if(!this.choices(seat).some(choice=>choice.kind===msg.kind&&choice.target===msg.target))return false;
    this.done[seat]=true;this.moves[seat]=msg.target??null;
    const humans=this.living().filter(i=>!isBot(this.seats[i])&&!this.offline.has(this.seats[i]));
    if(humans.every(i=>this.done[i]))this.advance();
    else this.changed({privateTo:[uid]});
    return true;
  }
  aiTarget(seat){
    const targets=this.choices(seat).flatMap(choice=>choice.target==null?[]:[choice.target]);
    const allies=this.allies(seat);
    const knownEnemy=i=>this.notes[seat].some(n=>n.target===i&&n.team&&n.team!==this.team(seat));
    let preferred=targets;
    if(this.phase==='vote'){
      const enemies=targets.filter(knownEnemy);
      preferred=enemies.length?enemies:targets.filter(i=>!allies.includes(i));
    }
    if(this.phase==='night'&&this.ability(seat)==='mask')preferred=targets.filter(i=>allies.includes(i));
    const candidates=preferred.length?preferred:targets;
    return candidates.length?candidates[this.randomIndex(candidates.length)]:null;
  }
  announce(text){this.history.push({round:this.round,text});}
  resolveNight(){
    const guards=new Set(),blocked=new Set(),veiled=new Set();
    let victim=null;
    for(const seat of this.living()){
      const target=this.moves[seat];
      if(target==null)continue;
      switch(this.ability(seat)){
        case 'guard':guards.add(target);break;
        case 'covert':blocked.add(target);break;
        case 'mask':veiled.add(target);break;
        case 'strike':victim=target;break;
      }
    }
    for(const seat of this.living()){
      const target=this.moves[seat],ability=this.ability(seat);
      if(target==null)continue;
      if(ability==='inspect'){
        const team=blocked.has(seat)||veiled.has(target)?null:this.team(target);
        this.notes[seat].push({round:this.round,target,team,text:`${target+1}号：${team?teamName[team]:'没有明确线索'}`});
      }
      if(ability==='track'){
        const acted=this.moves[target]!=null;
        this.notes[seat].push({round:this.round,target,team:null,text:`${target+1}号当夜${acted?'使用了':'没有使用'}行动`});
      }
    }
    if(victim!=null&&!guards.has(victim)){
      this.alive[victim]=false;
      this.announce(`天亮了，${victim+1}号夜间出局。`);
    }else this.announce('天亮了，昨夜无人出局。');
  }
  resolveVote(){
    const votes=Array(CAPACITY).fill(0);
    for(const target of this.moves)if(target!=null)votes[target]++;
    const highest=Math.max(...votes);
    const leaders=this.living().filter(i=>highest>0&&votes[i]===highest);
    const tally=this.living().filter(i=>votes[i]).map(i=>(i+1)+'号 '+votes[i]+'票').join('、');
    if(leaders.length===1){
      this.alive[leaders[0]]=false;
      this.announce(`${leaders[0]+1}号被投票放逐。${tally}`);
    }else this.announce(highest?'最高票平票，无人出局。'+tally:'没有有效投票，无人出局。');
  }
  outcome(afterVote){
    if(!this.alive[this.roles.indexOf('blade')])return 'light';
    const fog=this.living().filter(i=>this.team(i)==='fog').length;
    const light=this.living().length-fog;
    return fog>=light||afterVote&&this.round>=5?'fog':null;
  }
  advance(delegate=false){
    if(!this.active||this.paused)return false;
    if(this.brewing){
      if(!Rules.advance(this.brewing,this.rng,this.brewingAuto(delegate)))return false;
      this.syncBrewing(true);return true;
    }
    if(this.phase==='day'){this.beginPhase('vote');return true;}
    for(const seat of this.living()){
      if(!this.done[seat]&&(delegate||isBot(this.seats[seat])||this.offline.has(this.seats[seat])))this.moves[seat]=this.aiTarget(seat);
    }
    const afterVote=this.phase==='vote';
    if(afterVote)this.resolveVote();else this.resolveNight();
    this.winner=this.outcome(afterVote);
    if(this.winner){
      this.cancelClock();this.phase='finished';this.endsAt=null;this.remainingMs=0;
      this.moves=empty();this.done=empty();this.revision++;this.changed();
    }else if(afterVote){
      this.round++;this.beginPhase('night');
    }else this.beginPhase('day');
    return true;
  }

  view(uid){
    const seat=uid&&!isBot(uid)&&!this.offline.has(uid)?this.seats.indexOf(uid):-1;
    const mine=seat>=0;
    const brewing=this.brewing?Rules.view(this.brewing,mine?seat:null):null;
    return {type:'fog_state',
      ...(this.reference?{reference:this.reference.source,drawn:this.draw.some(i=>i!==null),myIndex:mine?(this.narration?this.roleIndices[seat]:this.draw[seat]):null}:{}),
      ...(this.narration?{narration:structuredClone(this.narration.plan),...(!brewing&&this.phase==='finished'?{revealedIndices:[...this.roleIndices]}:{})}:{}),
      ...(brewing?{brewing}:{}),
      phase:this.phase,roundId:this.roundId,revision:this.revision,round:this.round,paused:this.paused,endsAt:this.endsAt,
      remainingMs:this.endsAt==null?this.remainingMs:Math.max(0,this.endsAt-this.now()),config:{script:structuredClone(this.runningScript)},canStart:this.ready,
      seats:this.seats.map((uid,i)=>{
        const p=this.members.get(uid);return {uid,name:p?.nickname??'',avatar:p?.avatar??null,bot:isBot(uid),alive:this.alive[i],connected:!!uid&&!this.offline.has(uid)};
      }),selfSeat:seat,role:brewing?brewing.role:mine?this.roles[seat]:null,team:brewing?brewing.team:mine?this.team(seat):null,
      knownAllies:!brewing&&mine?this.allies(seat):[],whisperTargets:mine?this.whisperTargets(seat):[],choices:!brewing&&mine?this.choices(seat):[],
      submitted:brewing?brewing.submitted:mine&&this.done[seat]===true,
      ...(mine&&this.done[seat]&&this.moves[seat]!=null?{confirmedTarget:this.moves[seat]}:{}),
      history:structuredClone(this.history),winner:this.winner,
      ...(this.phase==='finished'?{roles:brewing?brewing.revealed:[...this.roles]}:{}),
      messages:mine?structuredClone(this.messages.filter(m=>m.from===seat||m.to===seat)):[],notes:brewing?brewing.notes:mine?structuredClone(this.notes[seat]):[]};
  }

  exportSave(){
    return structuredClone({version:2,practice:this.practice,reference:this.reference?.source??null,draw:this.draw,...(this.narration?{narration:this.narration.plan,roleIndices:this.roleIndices}:{}),config:this.config,seats:this.seats,botSeats:this.occupied().filter(i=>isBot(this.seats[i])),
      roundId:this.roundId,revision:this.revision,phase:this.phase,round:this.round,paused:this.paused,
      remainingMs:this.endsAt==null?this.remainingMs:Math.max(0,this.endsAt-this.now()),roles:this.roles,alive:this.alive,
      moves:this.moves,done:this.done,notes:this.notes,history:this.history,winner:this.winner,
      ...(this.brewing?{brewing:this.brewing}:{})});
  }
  restoreBrewing(d,profiles,config,shared,occupied,bots){
    const state=d.brewing,plan=d.narration,ids=shared&&Brewing.pool(shared),running=active(d.phase);
    if(!brewingPlan(plan)||!ids||!Rules.validate(state)||!Brewing.validateDeal(ids,state.plan)||
      JSON.stringify(state.ids)!==JSON.stringify(ids)||JSON.stringify(occupied)!==JSON.stringify(state.seats)||
      occupied.length!==plan.seats||occupied.length===bots.size||d.phase!==state.phase||d.round!==state.round||
      d.winner!==state.winner||d.remainingMs>(running?brewingSeconds[phaseKey[d.phase]]*1000:0)||!running&&d.paused||
      !Array.isArray(d.draw)||d.draw.some(x=>x!==null)||bots.size!==d.botSeats.length||
      [...bots].some(i=>!occupied.includes(i)||d.seats[i]!==botUid(d.roundId,i))||
      new Set(occupied.map(i=>d.seats[i])).size!==occupied.length||
      occupied.some(i=>typeof d.seats[i]!=='string'||!d.seats[i]||
        !bots.has(i)&&(isBot(d.seats[i])||profiles.get(d.seats[i])?.clientUid!==d.seats[i])))throw invalidSave();
    this.clearRound();this.brewing=structuredClone(state);this.practice=d.practice;this.config={script:config};
    this.narration={plan:{...plan},script:publicScript(shared,ids,plan)};
    this.reference=shared;this.draw=empty();this.seats=[...d.seats];
    for(const k of ['roundId','revision','phase','round','remainingMs','winner'])this[k]=d[k];
    const published=Rules.view(this.brewing,null);
    this.alive=[...published.alive];this.history=published.history;
    this.paused=running;this.members=new Map();this.offline=new Set();
    for(const i of occupied)if(bots.has(i))this.makeBot(i);else{
      const uid=this.seats[i];this.members.set(uid,profiles.get(uid));this.offline.add(uid);
    }
    return true;
  }
  restoreSave(data,profiles){
    const d=widenLegacySave(data), config=FogScripts.validate(d?.config?.script);
    const shape=list=>Array.isArray(list)&&list.length===CAPACITY;
    if(d?.version!==2||typeof d.practice!=='boolean'||typeof d.paused!=='boolean'||!config.ok||!(profiles instanceof Map)||
      ![d.roundId,d.revision,d.round,d.remainingMs].every(count)||!['waiting','finished',...Object.keys(phaseKey)].includes(d.phase)||
      ![d.seats,d.roles,d.moves,d.done,d.notes,d.alive].every(shape)||!Array.isArray(d.botSeats)||
      !Array.isArray(d.history))throw invalidSave();
    const running=active(d.phase), waiting=d.phase==='waiting';
    const occupied=d.seats.flatMap((uid,i)=>uid==null?[]:[i]);
    const bots=new Set(d.botSeats),present=i=>seatIndex(i)&&occupied.includes(i);
    const cardTeam=i=>FogScripts.roles[d.roles[i]]?.team;
    const shared=d.reference==null?null:reference.forTable(d.reference);
    const draw=d.draw===undefined?empty():d.draw;
    if(!shape(draw)||shared&&!shared.ok)throw invalidSave();
    if(d.brewing!==undefined||d.narration?.mode==='brewing'){
      if(d.roleIndices!==undefined&&(!shape(d.roleIndices)||d.roleIndices.some(i=>i!==null)))throw invalidSave();
      return this.restoreBrewing(d,profiles,config.script,shared,occupied,bots);
    }
    // Legacy v2 saves recorded the confirmed bindings in the plan only.
    let confirmed=shared;
    if(shared&&d.narration?.test===false&&Array.isArray(d.narration.indices)&&Array.isArray(d.narration.keys)){
      confirmed={...shared,roles:shared.roles.map((card,index)=>{
        const slot=d.narration.indices.indexOf(index);
        const key=d.narration.keys[slot];
        return slot>=0&&!card.effect&&typeof key==='string'&&Object.hasOwn(FogScripts.roles,key)
          ?{...card,effect:FogScripts.roles[key].ability}:card;
      })};
    }
    const narration=d.narration==null?null:compile(confirmed,d.narration,config.script);
    const roleIndices=d.roleIndices??empty();
    if(narration&&(!narration.ok||waiting)||shared&&!waiting&&!narration||!shape(roleIndices))throw invalidSave();
    const script=narration?.script??config.script;
    const expectedIndices=narration?.plan.indices??[];
    const actualIndices=roleIndices.filter(i=>i!==null);
    if(actualIndices.length!==expectedIndices.length||new Set(actualIndices).size!==actualIndices.length||
      roleIndices.some((index,seat)=>index===null?expectedIndices.length>0&&present(seat):
        !present(seat)||!expectedIndices.includes(index)||narration.plan.keys[expectedIndices.indexOf(index)]!==d.roles[seat]))throw invalidSave();
    const indices=draw.filter(i=>i!==null);
    if(indices.length&&(!shared||narration||new Set(indices).size!==indices.length||
      draw.some((v,i)=>present(i)?!count(v)||v>=shared.roles.length:v!==null)))throw invalidSave();
    const actualRoles=d.roles.filter(role=>role!=null).sort(),expectedRoles=[...script.roles].sort();
    if(bots.size!==d.botSeats.length||[...bots].some(i=>!present(i)||d.seats[i]!==botUid(d.roundId,i))||
      occupied.length>(waiting?CAPACITY:script.seats)||new Set(occupied.map(i=>d.seats[i])).size!==occupied.length||
      occupied.some(i=>typeof d.seats[i]!=='string'||!d.seats[i]||(!bots.has(i)&&(isBot(d.seats[i])||profiles.get(d.seats[i])?.clientUid!==d.seats[i])))||
      d.seats.some(uid=>uid!==null&&typeof uid!=='string')||d.roles.some((role,i)=>role!==null&&(!present(i)||!Object.hasOwn(FogScripts.roles,role)))||
      (waiting?(bots.size>0||actualRoles.length>0||d.round!==0):(occupied.length!==script.seats||occupied.length===bots.size||d.round<1||d.round>5||
        actualRoles.length!==expectedRoles.length||actualRoles.some((role,i)=>role!==expectedRoles[i])))||
      d.remainingMs>(running?script.phaseSeconds[phaseKey[d.phase]]*1000:0)||(!running&&d.paused))throw invalidSave();
    if(d.alive.some((value,i)=>typeof value!=='boolean'||value&&(!present(i)||waiting))||
      d.history.length>10||d.history.some(h=>!h||!count(h.round)||h.round<1||h.round>d.round||!validText(h.text))||
      (waiting&&d.history.length>0)||
      !(d.winner===null||Object.hasOwn(teamName,d.winner))||(d.phase==='finished')!==(d.winner!==null))throw invalidSave();
    const blade=d.roles.indexOf('blade');
    const fog=occupied.filter(i=>d.alive[i]&&cardTeam(i)==='fog').length;
    const light=occupied.filter(i=>d.alive[i]&&cardTeam(i)==='light').length;
    const expectedWinner=waiting?null:!d.alive[blade]?'light':fog>=light||d.phase==='finished'&&d.round===5?'fog':null;
    if(d.winner!==expectedWinner)throw invalidSave();
    for(let i=0;i<CAPACITY;i++){
      const move=d.moves[i],done=d.done[i],notes=d.notes[i];
      const ability=FogScripts.roles[d.roles[i]]?.ability;
      const nights=shared?.roles[roleIndices[i]]?.activeNights;
      if(move!==null&&d.phase==='night'&&nights&&!nights.includes(d.round))throw invalidSave();
      if((done!==null&&done!==true)||done&&(!running||!d.alive[i])||
        move!==null&&(!done||!present(move)||!d.alive[move]||d.phase==='day'||
          move===i&&(d.phase!=='night'||ability!=='guard')||
          d.phase==='night'&&(ability==='none'||ability==='strike'&&(d.round===1||cardTeam(i)===cardTeam(move))))||
        done&&move===null&&d.phase==='vote'||
        !Array.isArray(notes)||notes.length>5||(!present(i)||waiting)&&notes.length||
        notes.some(n=>!n||!present(n.target)||!count(n.round)||n.round<1||n.round>d.round||
          !validText(n.text)||n.team!==null&&n.team!==cardTeam(n.target)))throw invalidSave();
    }
    const saved=structuredClone(d);
    const migrated=confirmed!==shared&&confirmed.roles.some((r,i)=>r!==shared.roles[i])
      ?reference.forTable(JSON.stringify({...JSON.parse(shared.source),roles:confirmed.roles})):null;
    this.reference=migrated?.ok?migrated:shared;this.draw=empty();
    this.narration=narration;this.brewing=null;this.roleIndices=[...roleIndices];
    this.cancelClock();this.practice=saved.practice;this.config={script:structuredClone(config.script)};
    for(const field of ['seats','roundId','revision','phase','round','remainingMs','roles','alive','moves','done','notes','history','winner'])this[field]=saved[field];
    // Whisper text is session-only, even if an old or edited payload supplies it.
    this.messages=[];this.paused=running;this.endsAt=null;this.members=new Map();this.offline=new Set();
    for(const i of occupied)if(bots.has(i))this.makeBot(i);else{
      const uid=this.seats[i];this.members.set(uid,profiles.get(uid));this.offline.add(uid);
    }
    return true;
  }
}
module.exports={FogbellTable};
