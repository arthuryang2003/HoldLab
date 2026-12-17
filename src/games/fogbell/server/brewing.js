'use strict';

const {roles,validateDeal}=require('../brewing');
const WIDTH=9, empty=()=>Array(WIDTH).fill(null), flags=()=>Array(WIDTH).fill(false);
const cat=id=>roles[id]?.category;
const registry={spy:['townsfolk','outsider'],recluse:['minion','demon']};
const evil=id=>cat(id)==='minion'||cat(id)==='demon';
const label=id=>roles[id]?.name??'未知';
const seatName=i=>`${i+1}号`;
const choose=(items,rng)=>items.length?items[Math.min(items.length-1,Math.floor(rng()*items.length))]:null;
const alive=s=>s.seats.filter(i=>s.alive[i]);
const occupied=(s,i)=>Number.isInteger(i)&&s.seats.includes(i);
const team=s=>s?'fog':'light';
const otherTeam=t=>t==='fog'?'light':'fog';
const announce=(s,text)=>{s.history.push({round:s.round,text});if(s.history.length>128)s.history.shift();};
function note(s,i,text){const a=s.notes[i];a.push({round:s.round,text});if(a.length>40)a.shift();}
function poisoned(s,i){
  const status=s.poison;
  return status!==null&&status.target===i&&s.alive[status.source]&&s.actual[status.source]==='poisoner';
}
const healthy=(s,i,role)=>s.actual[i]===role&&s.alive[i]&&!poisoned(s,i);
const seen=(s,i)=>s.actual[i]==='drunk'?s.plan.drunkAs:s.actual[i];
const snapshot=(s,i)=>({role:s.actual[i],team:team(evil(s.actual[i]))});
function candidates(s,category){return s.ids.filter(id=>cat(id)===category);}
// Registration is local to each check. It never changes token, alignment, victory, or actual death.
function register(s,i,rng,category){
  const id=s.actual[i];
  const masks=registry[id];
  if(!masks||poisoned(s,i)||rng()>=0.45)return snapshot(s,i);
  const options=category?masks.includes(category)?[category]:[]:masks;
  const alternative=choose(options.flatMap(group=>candidates(s,group)),rng);
  return alternative?{role:alternative,team:team(id==='recluse')}:snapshot(s,i);
}
function neighboring(s,i,dir){
  const p=s.seats.indexOf(i);
  for(let k=1;k<s.seats.length;k++){
    const j=s.seats[(p+s.seats.length+dir*k)%s.seats.length];
    if(s.alive[j])return j;
  }
  return null;
}
const newDay=()=>({nominators:[],nominees:[],passes:[],standings:[],ballot:null,execution:null});
const nextStage=(s,phase)=>{s.phase=phase;s.stage++;};
function create({seats,ids,plan},rng=Math.random){
  if(!Array.isArray(seats)||!validateDeal(ids,plan)||seats.length!==plan.roles.length||
    seats.some((v,i)=>!Number.isInteger(v)||v<0||v>=WIDTH||i>0&&seats[i-1]>=v))throw Error('暗流涌动发牌无效。');
  const s={version:1,seats:[...seats],ids:[...ids],plan:structuredClone(plan),round:1,stage:1,phase:'night',winner:null,
    actual:empty(),shownAtDusk:empty(),alive:flags(),publicAlive:flags(),ghost:flags(),slayClaim:flags(),virginUsed:flags(),
    notes:Array.from({length:WIDTH},()=>[]),history:[],
    red:null,poison:null,monk:null,master:null,previousExecution:null,
    segment:'main',moves:empty(),raven:null,ravenMove:null,nightDead:[],day:newDay()};
  for(const [i,seat] of seats.entries()){
    s.actual[seat]=plan.roles[i];s.alive[seat]=s.publicAlive[seat]=true;
    s.shownAtDusk[seat]=seen(s,seat);
  }
  s.red=choose(seats.filter(i=>!evil(s.actual[i])),rng);
  if(seats.length>=7){
    const demon=seats.find(i=>s.actual[i]==='imp'),minions=seats.filter(i=>cat(s.actual[i])==='minion');
    note(s,demon,`爪牙：${minions.map(seatName).join('、')}。可用的伪装身份：${plan.bluffs.map(label).join('、')}。`);
    for(const i of minions)note(s,i,`恶魔：${seatName(demon)}。${minions.length>1?'其他爪牙：'+minions.filter(j=>j!==i).map(seatName).join('、')+'。':''}`);
  }
  return s;
}
function prompt(s,i){
  if(s.phase!=='night'||!occupied(s,i))return null;
  if(s.segment==='late')return s.raven===i?{kind:'ravenkeeper',targets:[...s.seats],count:1,label:'守鸦人：选择一人查验其角色'}:null;
  if(!s.alive[i])return null;
  const id=seen(s,i), make=(targets,count,label)=>({kind:'night',targets,count,label});
  switch(id){
    case 'fortune_teller':return make([...s.seats],2,'占卜师：选择两人');
    case 'poisoner':return make([...s.seats],1,'投毒者：选择一人');
    case 'butler':return make(s.seats.filter(j=>j!==i),1,'管家：选择一位主人');
    case 'monk':return s.round>1?make(s.seats.filter(j=>j!==i),1,'僧侣：选择另一人保护'):null;
    case 'imp':return s.round>1?make([...s.seats],1,'小恶魔：选择袭击目标'):null;
    default:return null;
  }
}
function choices(s,i){
  if(!occupied(s,i))return [];
  if(s.phase==='vote')return ((s.alive[i]||s.ghost[i])&&s.day.ballot.votes[i]===null)?
    [{kind:'yes',targets:[],count:0,label:'投赞成票'},{kind:'no',targets:[],count:0,label:'不投票'}]:[];
  if(s.phase!=='day'||!s.alive[i])return [];
  const out=[];
  if(!s.day.nominators.includes(i)&&!s.day.passes.includes(i)){
    const targets=s.seats.filter(j=>!s.day.nominees.includes(j));
    if(targets.length)out.push({kind:'nominate',targets,count:1,label:'提名'});
  }
  if(!s.slayClaim[i])out.push({kind:'slay',targets:[...s.seats],count:1,label:'声明猎手并射击'});
  if(!s.day.passes.includes(i))out.push({kind:'pass',targets:[],count:0,label:'结束今日提名'});
  return out;
}
function result(s,winner,text){
  s.winner=winner;announce(s,text);nextStage(s,'finished');
  s.publicAlive=[...s.alive];s.moves=empty();s.raven=null;s.ravenMove=null;s.day.ballot=null;s.segment='main';
}
function ordinaryWin(s){
  if(!alive(s).some(i=>cat(s.actual[i])==='demon'))result(s,'light','没有存活的恶魔，善良方获胜。');
  else if(alive(s).length<=2)result(s,'fog','只剩两人存活且恶魔仍在，邪恶方获胜。');
  return !!s.winner;
}
function safeFromDemon(s,i){
  return healthy(s,i,'soldier')||s.monk?.target===i&&healthy(s,s.monk.source,'monk');
}
function becomeImp(s,i){
  if(s.poison?.source===i)s.poison=null;
  s.actual[i]='imp';
  // A change in the night becomes visible to its owner at dawn, not to others.
  if(s.phase!=='night'){s.shownAtDusk[i]='imp';note(s,i,'你现在是小恶魔，仍属于邪恶阵营。');}
}
function die(s,i,{cause,source=null},rng){
  if(!s.alive[i])return null;
  if(cause==='demon'&&safeFromDemon(s,i))return null;
  if(s.phase==='night'&&healthy(s,i,'mayor')&&rng()<0.55){
    const redirected=choose(alive(s).filter(j=>j!==i),rng);
    if(redirected!==null){
      if(cause==='demon'&&safeFromDemon(s,redirected))return null;
      i=redirected;
    }
  }
  const before=alive(s).length,id=s.actual[i], healthyBefore=!poisoned(s,i);
  // Record before mutating so a source losing poison doesn't retroactively change the trigger.
  const successors=id==='imp'?alive(s).filter(j=>j!==i&&cat(s.actual[j])==='minion'):[];
  const scarlet=before>=5?successors.find(j=>healthy(s,j,'scarlet_woman')):undefined;
  if(s.phase==='night'&&seen(s,i)==='ravenkeeper')s.raven=i;
  s.alive[i]=false;s.ghost[i]=true;
  if(s.poison?.source===i)s.poison=null;
  if(s.monk?.source===i)s.monk=null;
  if(s.master?.source===i)s.master=null;
  if(s.phase==='night')s.nightDead.push(i);else s.publicAlive[i]=false;
  if(id==='imp'){
    const selfKill=cause==='demon'&&source===i;
    const successor=scarlet??(selfKill?choose(successors,rng):null);
    if(successor!==null)becomeImp(s,successor);
  }
  if(cause==='execution'&&id==='saint'&&healthyBefore)result(s,otherTeam(team(evil(id))),'圣徒因处决死亡，邪恶方获胜。');
  return i;
}
function dusk(s){
  s.round++;s.segment='main';s.moves=empty();s.nightDead=[];s.raven=null;s.ravenMove=null;s.poison=null;s.monk=null;s.master=null;
  s.shownAtDusk=s.seats.reduce((out,i)=>(out[i]=seen(s,i),out),empty());
  nextStage(s,'night');
}
function execute(s,i,rng){
  s.day.execution=i;
  announce(s,`${seatName(i)}被处决${s.alive[i]?'。':'，该玩家已死亡。'}`);
  const dead=die(s,i,{cause:'execution'},rng);
  s.previousExecution=dead;
  if(!s.winner&&!ordinaryWin(s))dusk(s);
}
function finishDay(s,rng){
  const passed=s.day.standings.filter(row=>row.votes>=row.threshold);
  const highest=Math.max(0,...passed.map(row=>row.votes));
  const leaders=passed.filter(row=>row.votes===highest);
  if(leaders.length===1){execute(s,leaders[0].nominee,rng);return;}
  announce(s,leaders.length>1?'最高票平票，今日无人受处决。':'今日无人受处决。');
  s.previousExecution=null;
  if(alive(s).length===3&&s.day.execution===null&&alive(s).some(i=>healthy(s,i,'mayor'))){
    result(s,'light','三人存活且无人受处决，镇长的能力令善良方获胜。');return;
  }
  if(!ordinaryWin(s))dusk(s);
}
function nominate(s,i,target,rng){
  s.day.nominators.push(i);s.day.nominees.push(target);
  announce(s,`${seatName(i)}提名${seatName(target)}。`);
  if(s.alive[target]&&seen(s,target)==='virgin'&&!s.virginUsed[target]){
    s.virginUsed[target]=true;
    if(healthy(s,target,'virgin')&&cat(register(s,i,rng,'townsfolk').role)==='townsfolk'){
      execute(s,i,rng);return;
    }
  }
  s.day.ballot={nominator:i,nominee:target,threshold:Math.ceil(alive(s).length/2),votes:empty()};
  nextStage(s,'vote');
}
function act(s,i,action,rng=Math.random){
  if(!occupied(s,i)||!action||!Array.isArray(action.targets))return false;
  const {kind,targets}=action;
  const p=s.phase==='night'?prompt(s,i):choices(s,i).find(c=>c.kind===kind);
  if(!p||p.kind!==kind||targets.length!==p.count||new Set(targets).size!==targets.length||
    targets.some(j=>!Number.isInteger(j)||!p.targets.includes(j)))return false;
  if(s.phase==='night'){
    if(s.segment==='late'){
      if(s.ravenMove!==null)return false;
      s.ravenMove=[...targets];return true;
    }
    if(s.moves[i]!==null)return false;
    s.moves[i]=[...targets];return true;
  }
  if(s.phase==='vote'){
    s.day.ballot.votes[i]=kind==='yes';return true;
  }
  if(kind==='pass'){s.day.passes.push(i);return true;}
  if(kind==='nominate'){nominate(s,i,targets[0],rng);return true;}
  if(kind==='slay'){
    s.slayClaim[i]=true;
    const j=targets[0];announce(s,`${seatName(i)}声明猎手并射击${seatName(j)}。`);
    const hit=s.alive[j]&&healthy(s,i,'slayer')&&cat(register(s,j,rng,'demon').role)==='demon';
    if(hit&&die(s,j,{cause:'slayer',source:i},rng)!==null){announce(s,`${seatName(j)}死亡。`);ordinaryWin(s);}
    else announce(s,'没有玩家因这次射击死亡。');
    return true;
  }
  return false;
}


function pairClue(s,i,category,rng,cleared){
  const other=s.seats.filter(j=>j!==i), characters=candidates(s,category);
  const reads=other.map(j=>[j,register(s,j,rng,category).role]).filter(([,id])=>cat(id)===category);
  if(!reads.length&&cat(s.actual[i])===category)reads.push([i,s.actual[i]]);
  const role=seen(s,i);
  if(!cleared){
    if(!characters.length||((role==='investigator'||role==='librarian')&&rng()<0.3)){
      note(s,i,role==='librarian'?'没有外来者。':role==='investigator'?'没有爪牙。':'没有可用线索。');return;
    }
    // Prefer a coherent but wrong candidate pair; if unavailable, misinformation may be true.
    const fakes=characters.flatMap(id=>other.flatMap((a,k)=>other.slice(k+1).flatMap(b=>
      reads.some(([j,r])=>(j===a||j===b)&&r===id)?[]:[[a,b,id]])));
    const fake=choose(fakes,rng);
    if(fake){note(s,i,`${seatName(fake[0])}和${seatName(fake[1])}之中有一位${label(fake[2])}。`);return;}
  }
  const matching=choose(reads,rng);
  if(!matching){
    note(s,i,role==='librarian'?'没有外来者。':role==='investigator'?'没有爪牙。':'未看到合适的镇民线索。');return;
  }
  const [a,id]=matching,b=choose(other.filter(j=>j!==a),rng);
  const pair=rng()<0.5?[a,b]:[b,a];
  note(s,i,`${seatName(pair[0])}和${seatName(pair[1])}之中有一位${label(id)}。`);
}
function information(s,i,rng){
  const role=s.shownAtDusk[i],clear=s.actual[i]===role&&!poisoned(s,i),first=s.round===1;
  const select=s.moves[i];
  if(s.actual[i]!==role&&role==='imp')return;
  switch(role){
    case 'washerwoman':if(first)pairClue(s,i,'townsfolk',rng,clear);return;
    case 'librarian':if(first)pairClue(s,i,'outsider',rng,clear);return;
    case 'investigator':if(first)pairClue(s,i,'minion',rng,clear);return;
    case 'chef':if(first){
      const eyes=s.seats.map(j=>register(s,j,rng).team);
      const total=eyes.filter((t,j)=>t==='fog'&&eyes[(j+1)%eyes.length]==='fog').length;
      note(s,i,`相邻邪恶座位对数：${clear?total:(total+1)%3}。`);
    }return;
    case 'empath':{
      const neighbors=[...new Set([-1,1].map(d=>neighboring(s,i,d)))].filter(j=>j!==null);
      const total=neighbors.filter(j=>register(s,j,rng).team==='fog').length;
      note(s,i,`相邻活人中的邪恶数：${clear?total:(total+1)%3}。`);return;
    }
    case 'fortune_teller':if(select){
      const yes=select.some(j=>j===s.red||cat(register(s,j,rng,'demon').role)==='demon');
      note(s,i,`${select.map(seatName).join('与')}中${(clear?yes:!yes)?'有':'没有'}恶魔。`);
    }return;
    case 'undertaker':if(!first&&s.previousExecution!==null){
      const checked=register(s,s.previousExecution,rng).role;
      const report=clear?checked:choose(s.ids.filter(id=>id!==checked),rng)??checked;
      note(s,i,`因处决死亡的${seatName(s.previousExecution)}是${label(report)}。`);
    }return;
    case 'spy':{
      const records=s.seats.map(j=>{
        const actual=clear?s.actual[j]:choose(s.ids,rng);
        const fake=clear&&actual==='drunk'?`（自认${label(s.plan.drunkAs)}）`:'';
        const tags=clear?[poisoned(s,j)?'中毒':'',j===s.red?'占卜假阳性':'',j===s.monk?.target?'僧侣保护':'',j===s.master?.target?'管家主人':''].filter(Boolean):[];
        return `${seatName(j)}${label(actual)}${fake}${s.alive[j]?'':'（死亡）'}${tags.length?'〔'+tags.join('、')+'〕':''}`;
      });
      note(s,i,'魔典：'+records.join('；')+'。');return;
    }
  }
}
function fillNight(s,rng,auto){
  for(const i of s.seats){
    if(!auto.has(i))continue;
    const query=prompt(s,i);
    if(!query)continue;
    const pool=[...query.targets], result=[];
    while(result.length<query.count&&pool.length){
      // An unattended demon usually attacks the living; humans remain free to sink a kill.
      const active=seen(s,i)==='imp'?pool.filter(j=>j!==i&&s.alive[j]&&!evil(s.actual[j])):[];
      const target=choose(active.length?active:pool,rng);
      result.push(target);pool.splice(pool.indexOf(target),1);
    }
    act(s,i,{kind:query.kind,targets:result},rng);
  }
}
function mainNight(s,rng){
  const by=id=>s.seats.find(i=>healthy(s,i,id));
  const poisoner=by('poisoner'),poison=s.moves[poisoner]?.[0];
  if(poison!==undefined)s.poison={source:poisoner,target:poison};
  const monk=by('monk'),guard=s.moves[monk]?.[0];
  if(guard!==undefined)s.monk={source:monk,target:guard};
  const imp=by('imp'),victim=s.moves[imp]?.[0];
  if(s.round>1&&victim!==undefined)die(s,victim,{cause:'demon',source:imp},rng);
  const butler=s.seats.find(i=>s.alive[i]&&seen(s,i)==='butler');
  const master=s.moves[butler]?.[0];
  if(master!==undefined)s.master={source:butler,target:master};
}
function dawn(s,rng){
  if(s.raven!==null&&s.ravenMove!==null){
    const i=s.raven,target=s.ravenMove[0];
    const role=register(s,target,rng).role;
    const learnt=s.actual[i]==='ravenkeeper'&&!poisoned(s,i)?role:choose(s.ids.filter(id=>id!==role),rng)??role;
    note(s,i,`${seatName(target)}是${label(learnt)}。`);
  }
  for(const i of alive(s)){
    if(s.shownAtDusk[i]!==seen(s,i))note(s,i,'你现在是小恶魔，仍属于邪恶阵营。');
    else information(s,i,rng);
  }
  s.publicAlive=[...s.alive];s.shownAtDusk=s.seats.reduce((a,i)=>(a[i]=seen(s,i),a),empty());
  announce(s,s.nightDead.length?`天亮了，${s.nightDead.map(seatName).join('、')}在夜里死亡。`:'天亮了，昨夜无人死亡。');
  s.raven=null;s.ravenMove=null;s.moves=empty();s.segment='main';s.day=newDay();
  if(!ordinaryWin(s))nextStage(s,'day');
}
function finishBallot(s,auto,rng){
  const b=s.day.ballot;
  for(const i of s.seats)if(auto.has(i)&&b.votes[i]===null&&(s.alive[i]||s.ghost[i])){
    b.votes[i]=auto.size===s.seats.length?(s.alive[i]||rng()<0.3):rng()<0.65;
  }
  const votes=s.seats.filter(i=>b.votes[i]===true&&(s.alive[i]||s.ghost[i]));
  if(s.master){
    const {source,target}=s.master;
    if(healthy(s,source,'butler')&&votes.includes(source)&&!votes.includes(target))votes.splice(votes.indexOf(source),1);
  }
  for(const i of votes)if(!s.alive[i])s.ghost[i]=false;
  s.day.standings.push({nominee:b.nominee,nominator:b.nominator,votes:votes.length,threshold:b.threshold,voters:votes});
  announce(s,`${seatName(b.nominee)}获得 ${votes.length} 票，门槛 ${b.threshold} 票。`);
  s.day.ballot=null;nextStage(s,'day');
}
function advance(s,rng=Math.random,autoSeats=s.seats){
  if(s.phase==='finished')return false;
  const auto=new Set(autoSeats.filter(i=>occupied(s,i)));
  if(s.phase==='night'){
    fillNight(s,rng,auto);
    if(s.segment==='main'){
      mainNight(s,rng);
      // Always include the same late window, even with no Ravenkeeper or no death.
      if(s.round>1){s.segment='late';s.ravenMove=null;nextStage(s,'night');return true;}
    }
    dawn(s,rng);return true;
  }
  if(s.phase==='vote'){finishBallot(s,auto,rng);return true;}
  if(auto.size===s.seats.length&&s.day.standings.length===0&&s.day.nominees.length===0){
    const nominator=choose(alive(s).filter(i=>!s.day.passes.includes(i)),rng);
    if(nominator!==null){
      const target=choose(alive(s).filter(i=>i!==nominator),rng);
      if(target!==null){nominate(s,nominator,target,rng);return true;}
    }
  }
  finishDay(s,rng);return true;
}
function view(s,i){
  const mine=occupied(s,i),night=s.phase==='night',voting=s.phase==='vote',ballot=s.day.ballot;
  const submittedNight=mine&&night&&(s.segment==='late'?s.raven===i&&s.ravenMove!==null:s.moves[i]!==null);
  const role=mine?(night?s.shownAtDusk[i]:seen(s,i)):null;
  const publicBallot=ballot?{nominee:ballot.nominee,nominator:ballot.nominator,threshold:ballot.threshold}:null;
  return {alive:[...s.publicAlive],winner:s.winner,history:structuredClone(s.history),role,
    team:mine?team(evil(role)):null,notes:mine?structuredClone(s.notes[i]):[],prompt:mine?prompt(s,i):null,
    submitted:!!(submittedNight||mine&&voting&&ballot.votes[i]!==null||mine&&s.phase==='day'&&s.day.passes.includes(i)),
    confirmedTargets:submittedNight?[...(s.segment==='late'?s.ravenMove:s.moves[i])]:[],
    choices:mine?choices(s,i):[],ballot:publicBallot,standings:s.phase==='day'||voting?structuredClone(s.day.standings):[],
    nominationStatus:mine&&s.phase==='day'?(s.day.passes.includes(i)?'passed':s.day.nominators.includes(i)?'used':null):null,
    revealed:s.phase==='finished'?[...s.actual]:null};
}


const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const fixed=list=>Array.isArray(list)&&list.length===WIDTH;
const subset=(a,items)=>Array.isArray(a)&&a.length<=items.length&&new Set(a).size===a.length&&a.every(i=>items.includes(i));
const exactRecords=(list,round,limit)=>Array.isArray(list)&&list.length<=limit&&list.every(row=>row&&
  integer(row.round,1,round)&&typeof row.text==='string'&&row.text.length>0&&row.text.length<=700);
function validate(s){
  if(!s||s.version!==1||!Array.isArray(s.ids)||!validateDeal(s.ids,s.plan)||
    !subset(s.seats,[0,1,2,3,4,5,6,7,8])||s.seats.length!==s.plan.roles.length||s.seats.some((i,k)=>k>0&&s.seats[k-1]>=i)||
    !['night','day','vote','finished'].includes(s.phase)||!integer(s.round,1,1e6)||!integer(s.stage,s.round,1e8)||
    ![null,'fog','light'].includes(s.winner)||(s.winner!==null)!==(s.phase==='finished')||
    !['main','late'].includes(s.segment)||s.segment==='late'&&(s.phase!=='night'||s.round===1))return false;
  if(![s.actual,s.shownAtDusk,s.alive,s.publicAlive,s.ghost,s.slayClaim,s.virginUsed,s.notes,s.moves].every(fixed)||
    !exactRecords(s.history,s.round,128)||!subset(s.nightDead,s.seats)||s.nightDead.some(i=>s.alive[i])||
    !occupied(s,s.red)||evil(s.plan.roles[s.seats.indexOf(s.red)]))return false;
  const flagsBy=[s.alive,s.publicAlive,s.ghost,s.slayClaim,s.virginUsed];
  for(let i=0;i<WIDTH;i++){
    const inGame=s.seats.includes(i);
    if(flagsBy.some(a=>typeof a[i]!=='boolean'||!inGame&&a[i])||!exactRecords(s.notes[i],s.round,40))return false;
    if(!inGame){if(s.actual[i]!==null||s.shownAtDusk[i]!==null||s.moves[i]!==null||s.notes[i].length)return false;continue;}
    const initial=s.plan.roles[s.seats.indexOf(i)];
    if(s.actual[i]!==initial&&(cat(initial)!=='minion'||s.actual[i]!=='imp')||
      s.shownAtDusk[i]!==seen(s,i)&&!(s.phase==='night'&&s.segment==='late'&&s.shownAtDusk[i]===initial&&cat(initial)==='minion')||
      s.ghost[i]&&s.alive[i])return false;
    if(s.publicAlive[i]!==s.alive[i]&&!(s.phase==='night'&&s.segment==='late'&&s.nightDead.includes(i)&&s.publicAlive[i]))return false;
    const move=s.moves[i];
    if(move!==null){
      if(s.phase!=='night'||!subset(move,s.seats))return false;
      const original={...s,segment:'main',alive:s.publicAlive,actual:s.shownAtDusk};
      const task=prompt(original,i);
      if(!task||move.length!==task.count||move.some(j=>!task.targets.includes(j)))return false;
    }
  }
  if(alive(s).filter(i=>s.actual[i]==='imp').length>1)return false;
  const isPresent=i=>i===null||occupied(s,i);
  if(!isPresent(s.previousExecution)||s.previousExecution!==null&&s.alive[s.previousExecution]||!isPresent(s.raven)||
    s.raven!==null&&(s.phase!=='night'||s.segment!=='late'||!s.nightDead.includes(s.raven)||s.shownAtDusk[s.raven]!=='ravenkeeper')||
    s.ravenMove!==null&&(s.raven===null||!subset(s.ravenMove,s.seats)||s.ravenMove.length!==1))return false;
  for(const [marker,role] of [['poison','poisoner'],['monk','monk'],['master','butler']]){
    const at=s[marker];
    if(at===null)continue;
    if(!at||!occupied(s,at.source)||!occupied(s,at.target)||s.shownAtDusk[at.source]!==role||
      marker!=='poison'&&at.target===at.source)return false;
  }
  const d=s.day;
  if(!d||!subset(d.nominators,s.seats)||!subset(d.nominees,s.seats)||!subset(d.passes,s.seats)||
    d.nominators.length!==d.nominees.length||!Array.isArray(d.standings)||d.standings.length>d.nominees.length||!isPresent(d.execution))return false;
  const legalBallot=row=>row&&occupied(s,row.nominee)&&occupied(s,row.nominator)&&integer(row.threshold,1,5)&&
    d.nominees.includes(row.nominee)&&d.nominators.includes(row.nominator);
  if(d.standings.some(row=>!legalBallot(row)||!subset(row.voters,s.seats)||row.votes!==row.voters.length)||
    new Set(d.standings.map(row=>row.nominee)).size!==d.standings.length)return false;
  if(s.phase==='vote'){
    const b=d.ballot;
    if(!legalBallot(b)||!fixed(b.votes)||b.votes.some((v,i)=>v!==null&&(typeof v!=='boolean'||!s.alive[i]&&!s.ghost[i])))return false;
  }else if(d.ballot!==null)return false;
  return true;
}

module.exports={create,act,advance,view,validate};
