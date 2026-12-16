'use strict';

const Mahjong=require('@kobalab/majiang-core');
const {RIICHI_CLOCKS}=require('../../shared/protocol');
const actions=['discard','riichi','chi','pon','kan','ron','tsumo','skip','abort'];

function check(ok,label='牌桌状态') {if(!ok) throw new Error(`麻将存档无效：${label}。`);}
function record(value,label) {check(value&&typeof value==='object'&&!Array.isArray(value),label);return value;}
function list(value,label,{length,max=128}={}) {
  check(Array.isArray(value)&&value.length<=(length??max)&&(length===undefined||value.length===length),label);
  // Reject sparse arrays before inspecting individual entries.
  for(let i=0;i<value.length;i++)check(Object.hasOwn(value,i),label);
  return value;
}
function int(value,label,min=0,max=Number.MAX_SAFE_INTEGER) {check(Number.isSafeInteger(value)&&value>=min&&value<=max,label);return value;}
function boolean(value,label) {check(typeof value==='boolean',label);return value;}
function flag(value,label) {check(typeof value==='boolean'||value===0||value===1,label);return value;}
function text(value,label,max=120) {check(typeof value==='string'&&value.length<=max,label);return value;}
function seat(value,label) {return int(value,label,0,3);}
function enumValue(value,options,label) {check(options.includes(value),label);return value;}
function four(value,label,read) {return list(value,label,{length:4}).map(v=>read(v,label));}
function numericFour(value,label) {return four(value,label,(v,l)=>int(v,l,-1e9,1e9));}
function ranking(value,label) {
  const ranks=four(value,label,(v,l)=>int(v,l,1,4));check(new Set(ranks).size===4,label);return ranks;
}
function tile(value,label) {
  check(typeof value==='string'&&/^(?:[mps][0-9]|z[1-7])$/.test(value),label);return value;
}
function discard(value,label) {check(typeof value==='string'&&Mahjong.Shoupai.valid_pai(value),label);return value;}
function meld(value,label) {check(typeof value==='string'&&value.length<=7&&Mahjong.Shoupai.valid_mianzi(value),label);return value;}
const copy=value=>JSON.parse(JSON.stringify(value));
const nullable=(value,read,label)=>value===null?null:read(value,label);

function readHand(data) {
  const label='暗手',hand=record(data,label),counts=record(hand.counts,label),result=new Mahjong.Shoupai();
  result._bingpai._=int(counts._,label,0,14);
  let total=result._bingpai._;
  for(const suit of 'mpsz'){
    const ranks=list(counts[suit],label,{length:suit==='z'?8:10}).map(n=>int(n,label,0,4));
    check(suit==='z'?ranks[0]===0:ranks[0]<=ranks[5],label);
    result._bingpai[suit]=ranks;
    total+=ranks.slice(1).reduce((sum,n)=>sum+n,0);
  }
  result._fulou=list(hand.melds,label,{max:4}).map(value=>meld(value,label));
  check(total+result._fulou.length*3<=14,label);
  if(hand.drawn!==null){
    if(hand.drawn==='_')check(result._bingpai._>0,label);
    else if(typeof hand.drawn==='string'&&hand.drawn.length===2){
      const code=tile(hand.drawn,label);check(result._bingpai[code[0]][+code[1]]>0,label);
    }else check(result._fulou.includes(hand.drawn),label);
  }
  result._zimo=hand.drawn;
  result._lizhi=boolean(hand.riichi,label);
  return result;
}
function saveHand(hand) {return {counts:copy(hand._bingpai),melds:hand._fulou.slice(),drawn:hand._zimo,riichi:hand._lizhi};}
function readRiver(value) {
  const river=new Mahjong.He();
  for(const p of list(value,'牌河',{max:136})){
    discard(p,'牌河');river.dapai(p);river._pai[river._pai.length-1]=p;
  }
  return river;
}
function saveWall(wall){return {tiles:wall._pai.slice(),dora:wall._baopai.slice(),ura:wall._fubaopai?.slice()??null,
  pendingKanDora:wall._weikaigang,closed:wall._closed};}
function readWall(data,rule){
  const label='日麻牌墙',wall=record(data,label);
  // Attach only the pinned library's known state; do not shuffle a new wall.
  const result=Object.create(Mahjong.Shan.prototype);
  result._rule=rule;
  result._pai=list(wall.tiles,label,{max:136}).map(p=>tile(p,label));
  check(result._pai.length>=14,label);
  result._baopai=list(wall.dora,label,{max:5}).map(p=>p===''?'':tile(p,label));
  check(result._baopai.length>0,label);
  result._fubaopai=wall.ura===null?null:list(wall.ura,label,{max:5}).map(p=>tile(p,label));
  result._weikaigang=boolean(wall.pendingKanDora,label);
  result._closed=boolean(wall.closed,label);
  return result;
}

function readReply(value,game) {
  const label='已提交动作',reply=record(value,label),keys=Object.keys(reply);
  if(!keys.length)return {};
  if(game==='shanghai'){
    const action=enumValue(reply.action,actions.filter(a=>a!=='abort'),label);
    const result={action};
    if(action==='discard'||action==='riichi'){
      result.index=int(reply.index,label,0,13);result.dapai=discard(reply.dapai,label);
      if(action==='riichi')result.waits=list(reply.waits,label,{max:34}).map(p=>tile(p,label));
    }
    if(['chi','pon','kan'].includes(action))result.meld=meld(reply.meld,label);
    check(keys.length===Object.keys(result).length,label);
    return result;
  }
  check(keys.length===1,label);
  const key=enumValue(keys[0],['dapai','fulou','gang','daopai','hule'],label),v=reply[key];
  if(key==='dapai')return {dapai:discard(v,label)};
  if(key==='fulou'||key==='gang')return {[key]:meld(v,label)};
  check(v==='-',label);return {[key]:v};
}
function readChoice(value,game) {
  const label='未答动作',choice=record(value,label),action=enumValue(choice.action,actions,label);
  const result={action,reply:readReply(choice.reply,game)};
  if(action==='discard'||action==='riichi'){
    result.index=int(choice.index,label,0,13);
    if(game==='shanghai')result.dapai=discard(choice.dapai,label);
  }
  if(action==='riichi')result.waits=list(choice.waits,label,{max:34}).map(p=>tile(p,label));
  if(['chi','pon','kan'].includes(action))result.meld=meld(choice.meld,label);
  return result;
}
function validateDecisions(state,replies,getOptions){
  if(state.phase!=='playing')return;
  for(let i=0;i<4;i++){
    const choices=state.pending.get(i),reply=replies[i],answered=Object.keys(reply).length>0;
    let options;
    // Core errors may include a hand string; never return those from the
    // user-facing restore path when a damaged archive causes derivation to fail.
    try{options=getOptions(i);}catch(_){check(false,'不能从存档牌面重建合法操作');}
    const legal=options.map(choice=>readChoice(choice,state.type));
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    if(choices)check(!answered&&choices.length>0&&same(choices,legal),'未答动作与牌面不符');
    else if(answered)check(legal.some(c=>same(c.reply,reply)),'已提交动作与牌面不符');
    else if(state.seats[i])check(!legal.length,'缺少待回答动作');
  }
}
function readResults(value){
  return list(value,'结算',{max:4}).map(v=>{
    const r=record(v,'结算'),result={winner:nullable(r.winner,seat,'和牌座位'),from:nullable(r.from,seat,'放铳座位'),
      delta:numericFour(r.delta,'结算点数')};
    if(r.name!==undefined)result.name=text(r.name,'结算名称');
    for(const k of ['fu','fanshu','defen','unit','yakuman'])if(r[k]!==undefined)result[k]=int(r[k],'结算数值',0,1e9);
    if(r.yaku!==undefined)result.yaku=list(r.yaku,'役种',{max:32}).map(n=>text(n,'役种'));
    if(r.tenpai!==undefined)result.tenpai=list(r.tenpai,'听牌',{max:4}).map(s=>seat(s,'听牌'));
    if(r.yakuDetails!==undefined)result.yakuDetails=list(r.yakuDetails,'役种明细',{max:32}).map(value=>{
      const item=record(value,'役种明细'),detail={name:text(item.name,'役种')};
      if(item.fan!==undefined)detail.fan=typeof item.fan==='number'?int(item.fan,'番数',0,100):text(item.fan,'番数');
      return detail;
    });
    // Only a winner can carry exposed hand fields in a client-visible result.
    if(result.winner!==null){
      if(r.hand!==undefined)result.hand=list(r.hand,'和牌',{max:14}).map(p=>tile(p,'和牌'));
      if(r.winTile!==undefined)result.winTile=nullable(r.winTile,tile,'和牌张');
      if(r.melds!==undefined)result.melds=list(r.melds,'副露',{max:4}).map(m=>meld(m,'副露'));
      if(r.ura!==undefined)result.ura=list(r.ura,'里宝牌',{max:5}).map(p=>tile(p,'里宝牌'));
    }
    return result;
  });
}

function exportTable(table,type,game){
  return {version:1,type,config:{...table.config},phase:table.phase,paused:table.paused,roundId:table.roundId,
    revision:table.revision,handNumber:table.handNumber,seats:table.seats.slice(),members:[...table.members.keys()],
    cue:table.cue?{...table.cue}:null,reserve:table.reserve.slice(),
    clocks:[...table.clocks].map(([seat,clock])=>({seat,base:clock.base,elapsed:Math.min(clock.base+table.reserve[seat],table.elapsed(clock))})),
    pending:copy([...table.pending]),advanceMs:table.advanceRemaining(),game};
}
function readTable(data,type,profiles,readConfig){
  const v=record(data,'牌桌');
  check(v.version===1&&v.type===type,'牌桌版本或玩法');
  check(profiles instanceof Map,'玩家档案');
  const config=readConfig(record(v.config,'桌规'));
  check(config,'桌规');
  const phase=enumValue(v.phase,['waiting','playing','finished'],'阶段');
  boolean(v.paused,'暂停标记');
  check(phase==='waiting'?v.game===null:!!v.game,'牌局阶段');
  const state={type,config,phase,paused:phase==='playing',game:v.game};
  state.roundId=int(v.roundId,'对局编号');state.revision=int(v.revision,'操作版本');
  state.handNumber=int(v.handNumber,'小局编号',1);
  const members=state.members=new Map();
  for(const id of list(v.members,'保留玩家',{max:64})){
    check(typeof id==='string'&&id.length>0&&!members.has(id),'保留玩家');
    const member=profiles.get(id);check(member?.clientUid===id,'找不到保留玩家档案');members.set(id,member);
  }
  state.seats=four(v.seats,'座位',id=>{
    check(id===null||members.has(id),'座位身份');return id;
  });
  const seated=state.seats.filter(Boolean);check(new Set(seated).size===seated.length,'重复座位');
  state.cue=v.cue===null?null:(()=>{
    const c=record(v.cue,'公开动作');return {id:int(c.id,'公开动作版本',0,state.revision),
      seat:int(c.seat,'公开动作座位',-1,3),action:enumValue(c.action,['chi','pon','kan','riichi','ron','tsumo','draw'],'公开动作')};
  })();
  const preset=RIICHI_CLOCKS[config.clock],base=preset.base*1000;
  state.reserve=four(v.reserve,'储备时间',(n,label)=>{check(Number.isFinite(n)&&n>=0&&n<=60000,label);return n;});
  if(phase==='playing')check(state.reserve.every(n=>n<=preset.reserve*1000),'储备时间与桌规不符');
  const pending=state.pending=new Map();
  for(const pair of list(v.pending,'未答动作',{max:4})){
    list(pair,'未答动作',{length:2});const s=seat(pair[0],'未答动作座位');
    check(phase==='playing'&&state.seats[s]&&!pending.has(s),'未答动作座位');
    const choices=list(pair[1],'未答动作',{max:48}).map(c=>readChoice(c,type));
    check(choices.length,'未答动作');pending.set(s,choices);
  }
  const clocks=state.clocks=new Map();
  for(const item of list(v.clocks,'计时',{max:4})){
    const c=record(item,'计时'),s=seat(c.seat,'计时座位');
    check(base>0&&c.base===base&&!clocks.has(s)&&pending.has(s),'计时座位');
    const elapsed=c.elapsed;
    check(Number.isFinite(elapsed)&&elapsed>=0&&elapsed<=base+state.reserve[s],'已用时间');
    clocks.set(s,{base,elapsed,since:null,timer:null});
  }
  check(!base||clocks.size===pending.size,'计时窗口');
  state.advanceMs=v.advanceMs;
  check(v.advanceMs===null||(phase==='playing'&&!pending.size&&Number.isFinite(v.advanceMs)&&v.advanceMs>=0&&v.advanceMs<2**31),'推进剩余时间');
  return state;
}
function installTable(table,state,game){
  clearTimeout(table.timer);table.clearClocks();
  table.timer=null;table.advanceDeadline=null;table.advanceMs=state.advanceMs;
  table.config=state.config;table.phase=state.phase;table.paused=state.paused;
  table.roundId=state.roundId;table.revision=state.revision;table.handNumber=state.handNumber;
  table.seats=state.seats;table.members=state.members;table.cue=state.cue;
  table.reserve=state.reserve;table.clocks=state.clocks;table.pending=state.pending;
  table.game=game;
}

// Snapshot only fields used by the pinned @kobalab/majiang-core 1.4.1 state
// machine. Timer handles, hooks, player callbacks, rules and prototypes are not
// imported from the file.
const RIICHI_CORE_FIELDS={
  _max_jushu:int,_diyizimo:boolean,_fengpai:flag,
  _dapai:(v,l)=>nullable(v,discard,l),_gang:(v,l)=>nullable(v,meld,l),
  _lizhi:(v,l)=>four(v,l,(n,label)=>int(n,label,0,2)),_yifa:(v,l)=>four(v,l,flag),
  _n_gang:(v,l)=>four(v,l,(n,label)=>int(n,label,0,4)),_neng_rong:(v,l)=>four(v,l,flag),
  _hule:(v,l)=>list(v,l,{max:3}).map(n=>seat(n,l)),
  _hule_option:(v,l)=>enumValue(v,[null,'qianggang','lingshang'],l),
  _no_game:boolean,_lianzhuang:boolean,_changbang:int,_fenpei:(v,l)=>nullable(v,numericFour,l)
};
function saveRiichi(game){
  const m=game.model;
  const state=Object.fromEntries(Object.keys(RIICHI_CORE_FIELDS).map(key=>[key,game[key]]));
  return {status:game._status,state:copy(state),reply:copy(game._reply),results:copy(game.results),rank:game.rank?.slice()??null,
    paipu:copy(game._paipu),model:{title:m.title,player:m.player.slice(),qijia:m.qijia,zhuangfeng:m.zhuangfeng,jushu:m.jushu,
      changbang:m.changbang,lizhibang:m.lizhibang,lunban:m.lunban,defen:m.defen.slice(),playerId:m.player_id.slice(),
      shan:saveWall(m.shan),shoupai:m.shoupai.map(saveHand),he:m.he.map(h=>h._pai.slice())}};
}
function restoreRiichi(game,data,phase){
  const root=record(data,'日麻牌局'), saved=record(root.model,'日麻牌面'),state=record(root.state,'日麻引擎进度');
  const m=game.model;
  m.title=text(saved.title,'牌局名称');m.player=four(saved.player,'牌谱玩家',text);
  m.qijia=seat(saved.qijia,'起家');m.zhuangfeng=int(saved.zhuangfeng,'场风',0,4);m.jushu=seat(saved.jushu,'局数');
  m.changbang=int(saved.changbang,'本场');m.lizhibang=int(saved.lizhibang,'供托');
  m.lunban=int(saved.lunban,'当前风位',-1,3);m.defen=numericFour(saved.defen,'点数');
  m.player_id=four(saved.playerId,'绝对座位',seat);check(new Set(m.player_id).size===4,'风位重复');
  m.shan=readWall(saved.shan,game._rule);
  m.shoupai=four(saved.shoupai,'手牌',readHand);m.he=four(saved.he,'牌河',readRiver);
  game._status=enumValue(root.status,phase==='finished'?['jieju']:['zimo','dapai','fulou','gang','gangzimo','hule','pingju'],'日麻动作窗口');
  for(const [key,read] of Object.entries(RIICHI_CORE_FIELDS))game[key]=read(state[key],`日麻进度 ${key}`);
  game._reply=four(root.reply,'已提交动作',v=>readReply(v,'riichi'));
  game.results=readResults(root.results);
  if(phase==='finished')game.rank=ranking(root.rank,'名次');else check(root.rank===null,'未完赛名次');
  const p=record(root.paipu,'牌谱'),log=list(p.log,'牌谱记录',{max:2048});
  check(log.length>0,'牌谱记录');log.forEach(row=>list(row,'牌谱手牌记录',{max:256}));
  game._paipu={title:text(p.title,'牌谱名称'),player:four(p.player,'牌谱玩家',text),qijia:seat(p.qijia,'牌谱起家'),
    log:copy(log),defen:numericFour(p.defen,'牌谱点数'),
    point:list(p.point,'牌谱比分',{max:4}).map(v=>text(v,'牌谱比分')),
    rank:list(p.rank,'牌谱名次',{max:4}).map(v=>int(v,'牌谱名次',1,4))};
  return game;
}

module.exports={check,record,list,int,boolean,flag,text,seat,enumValue,four,numericFour,ranking,tile,discard,meld,copy,nullable,
  readHand,saveHand,readRiver,saveWall,readWall,readReply,validateDecisions,readResults,exportTable,readTable,installTable,saveRiichi,restoreRiichi};
