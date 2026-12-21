'use strict';

const { OPEN } = require('ws');
const { isValidCard } = require('./engine/deck');
const { CLIENT_MSG:C, SERVER_MSG:S, CLUB_GAMES, PHASES, MAX_SEATS, isSettlementMs } = require('../../shared/protocol');

const handlers={
  [C.CONFIGURE_GAME]:(d,h,m)=>d._handleGameConfiguration(h,m.config,m.start),
  [C.END_GAME]:(d,h)=>d._handleEndGame(h),
  [C.START_HAND]:(d,h)=>d._handleStartHand(h),
  [C.SET_BLIND_MINUTES]:(d,h,m)=>d._handleSetBlindMinutes(h,m.minutes),
  [C.SNG_RESTART]:(d,h)=>d._handleSngRestart(h),
  [C.SNG_DECLINE]:(d,h)=>d._handleSngDecline(h),
  [C.ACTION]:(d,h,m)=>d._handleAction(h,m),
  [C.SHOW_CARDS]:(d,h,m)=>d._handleShowCards(h,m),
  [C.SET_TURN_TIME_LIMIT]:(d,h,m)=>d._handleSetTurnTimeLimit(h,m),
  [C.SET_SETTLEMENT_TIMES]:(d,h,m)=>d._handleSetSettlementTimes(h,m),
  [C.SET_DEALER]:(d,h,m)=>d._handleSetDealer(h,m),
  [C.ADD_AI]:(d,h,m)=>d._handleManageAi(h,m),
  [C.REMOVE_AI]:(d,h,m)=>d._handleManageAi(h,m),
  [C.REBUY]:(d,h,m)=>d._handleRebuy(h,m),
  [C.SEND_GIFT]:(d,h,m)=>d._handleSendGift(h,m)
};
const remaining=(at,now=Date.now())=>at==null?null:Math.max(0,at-now);
const validTime=n=>n==null||Number.isFinite(n)&&n>=0&&n<=86_400_000;
const capacity=n=>Number.isInteger(n)&&n>=2&&n<=MAX_SEATS;
const badSave=()=>new Error('德州牌桌存档无效。');
const identity=(person,uid)=>({clientUid:uid,playerId:uid,playerToken:uid,
  nickname:person?.nickname??uid,avatar:person?.avatar??'bear',walk:true});

// Use the same desk rules and clocks as the base table. These handles exist
// only in this adapter: never pass a real socket or a real reconnect token to
// the inner desk. The outer SocialFloors owns all authentication and routing.
class PokerFloorTable {
  constructor(changed,room){ this.changed=changed;this.room=room;this.reset(); }

  makeDesk(snapshot){
    // Lazy import: RoomServer itself builds the registered floor factories.
    const {RoomServer}=require('../../server/roomServer');
    const parent=this.room,opts=parent.opts??{};
    const d=new RoomServer({
      startGame:'poker',walkEnabled:true,maxSeats:CLUB_GAMES.poker.capacity,allowCoach:opts.allowCoach!==false,
      aiDelayMs:parent.aiDelayMs??420,aiDifficulty:opts.aiDifficulty,aiRng:opts.aiRng,
      allInRunoutDelayMs:parent.allInRunoutDelayMs??1500,steppedAllInRunout:true,
      ...(parent.handOverCooldownOverrideMs!=null?{handOverCooldownMs:parent.handOverCooldownOverrideMs}:{}),
      disableLanDiscovery:true,offlineLeaveMs:0,snapshot
    });
    d.hostSeatReserved=false;
    d._replaceOfflineHost=()=>{}; // The outer room grants management privileges.
    d.social.publishFloors=()=>{};
    d.social.hasPoolCue=uid=>this.room.social?.hasPoolCue?.(uid)===true;
    d.social.notice=(handle,message)=>this.notice?.(handle?.uid,message);
    const self=this;
    d.walk={get room(){return self.walk?.room??d;},get seatHits(){return self.walk?.seatHits;},
      reconfigureSeats:(...args)=>this.walk?.reconfigureSeats(...args),sync:()=>{},
      canSit:(handle,index)=>this.approved?.handle===handle&&this.approved.index===index};
    d._sendWelcome=handle=>this.seatChanged?.(handle.uid,handle.seatIndex);
    d._send=(handle,msg)=>{
      if(!handle)return;
      if(msg.type===S.ERROR){this.failed=true;this.notice?.(handle.uid,msg.message);}
      else if(msg.type===S.GIFT_EVENT&&this.lastGift!==msg.id){this.lastGift=msg.id;this.emit?.(msg);}
    };
    d._publishPokerViews=()=>this.changed();
    d._scheduleAiTurn=()=>this.scheduleAi(d);
    return d;
  }
  reset(){
    if(this.d){
      const d=this.d;d._stopped=true;d._clearAiTimer();d._clearTurnTimer();d._clearRunoutTimer();
      d._clearSngTimer();d._clearHandOverCooldown();d._clearOfflineTimers();
    }
    this.handles=new Map();this.aiKey=null;this.aiAt=null;this.aiLeft=null;this.d=this.makeDesk();
  }
  get engine(){return this.d.engine;}
  get config(){return this.d.config;}
  get players(){return this.d.players;}
  get offlineTimers(){return this.d.offlineTimers;}
  get walkProfiles(){return this.d.walkProfiles;}
  get sng(){return this.d.sng;}
  set sng(value){this.d.sng=value;}
  get deadline(){return this.d.turnDeadlineMs;}
  get paused(){return this.d.paused;}
  get pendingDeskSettings(){return this.d.pendingDeskSettings;}
  set pendingDeskSettings(v){this.d.pendingDeskSettings=v;}
  get settlementTimes(){return this.d.settlementTimes;}
  get cooldown(){return this.d.nextHandAllowedAt;}
  get timer(){return this.d.aiTimer??this.d.turnTimer??this.d.runoutTimer??this.d.handOverTimer;}
  get phase(){return this.engine.isHandInProgress()?'playing':this.engine.phase;}
  get members(){
    const out=new Map();
    for(const [seat,p] of this.players)if(!p.isAI&&(!p.leftTable||this.d.walkProfiles.has(p.clientUid))&&(!out.has(p.clientUid)||!p.leftTable))out.set(p.clientUid,seat);
    for(const [seat,p] of this.engine.seats.entries())if(p?.clientUid&&!p.isAI&&!p.leftTable&&!out.has(p.clientUid))out.set(p.clientUid,seat);
    return out;
  }
  get seats(){
    const known=this.members;
    return this.engine.seats.map((p,index)=>p&&!p.isAI&&known.get(p.clientUid)===index?p.clientUid:null);
  }
  get occupied(){return this.engine.seats.filter(p=>p&&!p.leftTable).length;}
  canResume(){return !this.d._savedPokerWaiting();}
  available(uid,seat){return this.d.canJoinSngSeat(uid,seat)||this.d.canMoveSeat(uid,seat)||this.d.canReturnToSeat(uid,seat);}

  register(person){
    if(!person?.clientUid)return null;
    const uid=person.clientUid;
    let h=this.handles.get(uid);
    if(!h){
      h={uid,seatIndex:null,readyState:OPEN};this.handles.set(uid,h);
      // Every inner handle belongs to this one table, with real recipients
      // narrowed to the actual floor by the outer event dispatcher.
      this.d.social.members.set(h,{floor:1});
    }
    if(!this.d._playerOf(h)&&!this.d.spectators.has(h)){
      const p=this.d.walkProfiles.get(uid)??identity(person,uid);
      Object.assign(p,{ws:h,seatIndex:null,walk:true});
      this.d.spectators.set(h,p);this.d.walkProfiles.set(uid,p);
    }
    return h;
  }
  enter(person,seat,manager=false){
    const h=this.register(person);if(!h||h.seatIndex!=null)return false;
    this.d.spectators.get(h).isHost=manager;
    this.approved={handle:h,index:seat};this.failed=false;
    try{this.d._handleTakeSeat(h,{seatIndex:seat});}finally{this.approved=null;}
    return !this.failed&&h.seatIndex===seat;
  }
  setAvatar(uid,avatar){
    const seat=this.members.get(uid),walk=this.d.walkProfiles.get(uid);
    if(walk)walk.avatar=avatar;
    if(seat!==undefined){const row=this.players.get(seat);row.avatar=avatar;this.engine.setPlayerAvatar(seat,avatar);}
  }
  setNickname(uid,nickname){
    const seat=this.members.get(uid),walk=this.d.walkProfiles.get(uid);
    if(walk)walk.nickname=nickname;
    if(seat!==undefined){
      this.players.get(seat).nickname=nickname;
      const row=this.sng?.state.rows.find(r=>r.clientUid===uid);if(row)row.nickname=nickname;
      return this.engine.setPlayerNickname(seat,nickname);
    }
    return !!walk;
  }
  setConnected(uid,connected){
    const seat=this.members.get(uid),walk=this.d.walkProfiles.get(uid);
    if(seat===undefined&&(connected||walk?.pokerSpectator!==true))return false;
    const player=this.players.get(seat),h=this.handles.get(uid);
    if(connected&&!player.leftTable){
      const next=h??this.register(player);
      this.d.spectators.delete(next);this.d.walkProfiles.delete(uid);
      next.seatIndex=seat;player.ws=next;
    }else if(!connected){
      if(h){this.d.spectators.delete(h);this.d.social.members.delete(h);this.handles.delete(uid);}
      if(walk)walk.ws=null;
      if(player)player.ws=null;
    }
    if(player)this.engine.setPlayerConnected(seat,connected&&!player.leftTable);
    this.publish();return true;
  }
  stand(uid){
    const h=this.handles.get(uid);if(!this.d._playerOf(h??{}))return false;
    this.failed=false;this.d._handleStandUp(h);return !this.failed&&h.seatIndex==null;
  }
  leave(uid,preserve=false){
    // Riding to another floor forfeits no tournament eligibility. Explicitly
    // leaving the room does remove a standing player from that tournament.
    const h=this.handles.get(uid),seat=this.members.get(uid),p=this.players.get(seat);
    if(h){this.d.spectators.delete(h);this.d.social.members.delete(h);this.handles.delete(uid);}
    const w=this.d.walkProfiles.get(uid);
    if(w)w.ws=null;
    if(!preserve)this.d.walkProfiles.delete(uid);
    if(p){
      p.ws=null;this.engine.setPlayerConnected(seat,false);
      if(!p.leftTable){
        this.d._forfeitSng(p.movedFromSeat??seat);
        this.engine.leavePlayer(seat);p.leftTable=true;
        if(!this.engine.seats[seat])this.players.delete(seat);
      }else if(!preserve)this.d._forfeitSng(p.movedFromSeat??seat);
      this.d.saveSeatHold?.delete(uid);
    }
    this.publish();
  }
  pause(value){
    if(typeof value!=='boolean'||value===this.paused||(!value&&!this.canResume()))return false;
    const d=this.d;
    if(value){
      this.aiLeft=remaining(this.aiAt);this.aiAt=null;
      d.pausedTurn=d.timedTurn;d.pausedRemainingMs=remaining(d.turnDeadlineMs);
      d.pausedRunoutMs=remaining(d.runoutDeadlineMs);
      d._clearAiTimer();d._clearTurnTimer();d._clearRunoutTimer();
    }else d.saveSeatHold=null;
    d.paused=value;this.publish();return true;
  }
  canPeekCards(uid){
    const h=this.handles.get(uid),d=this.d;
    if(h&&d._playerOf(h))return false;
    // Walkers already present when the game is installed may have no inner
    // handle yet. They are ordinary same-floor viewers, never former players.
    const spectator=h?d.spectators.get(h):{clientUid:uid,seatIndex:null};
    return d._canSpectatorPeekCards(spectator,this.room.cloud);
  }
  view(uid,canManage,meta={}){
    const h=this.handles.get(uid),d=this.d;
    const player=h&&d._memberOf(h)||{clientUid:uid,seatIndex:null};
    const info=d._memberMeta({...player,isHost:canManage},{...d._meta(),...meta});
    Object.assign(info,{isHost:meta.isHost??canManage,canManage:canManage,canManageTable:canManage,canManageSeats:canManage,
      canConfigureGame:canManage&&(d.engine.phase===PHASES.WAITING||d.sng?.state.phase==='finished'),
      canStart:canManage&&!d.paused&&this.canResume()&&d.engine.phase===PHASES.WAITING&&d.engine.canStartHand()});
    const v=d._seatView(player.seatIndex,info);
    if(d.paused)v.legalActions=null;
    return {type:S.STATE,view:v};
  }
  addAi(index){
    if(this.engine.isHandInProgress()||this.d._sngUnderwayOrFinished()||!this.d._vacantSeat(index))return false;
    this.d._addAi(index);
    const nickname=`陪练 ${index+1}`;
    this.players.get(index).nickname=nickname;this.engine.setPlayerNickname(index,nickname);
    return true;
  }
  handle(uid,msg,canManage,person){
    const fn=handlers[msg.type];if(!fn&&msg.type!==C.SET_PAUSED)return false;
    const h=this.register(person??{clientUid:uid});if(!h)return false;
    const player=this.d._memberOf(h);player.isHost=canManage;
    this.failed=false;
    if(msg.type===C.SET_PAUSED)return canManage&&this.pause(msg.paused);
    fn(this.d,h,msg);
    return !this.failed;
  }
  publish(){this.d._broadcast();}
  scheduleAi(d){
    const e=d.engine,seat=e.actingSeat,p=e.seats[seat];
    if(d.paused||!p?.isAI||!e.computeLegalActions(seat)||d._stopped){
      d._clearAiTimer();this.aiAt=null;
      if(!d.paused){this.aiKey=null;this.aiLeft=null;}
      return;
    }
    const key=[e.handId,e.phase,seat,e.handActions.length].join(':');
    if(d.aiTimer!==null&&key===this.aiKey)return;
    d._clearAiTimer();const delay=this.aiLeft??d.aiDelayMs;
    this.aiKey=key;this.aiLeft=null;this.aiAt=Date.now()+delay;
    const handId=e.handId;
    d.aiTimer=setTimeout(()=>{d.aiTimer=null;this.aiAt=null;d._runAiTurn(seat,handId);},delay);
    d.aiTimer.unref?.();
  }
  exportSave(){
    const d=this.d,now=Date.now(),e=d.engine;
    const {players,walkProfiles,departedPlayers,sng}=d._snapshot(now);
    const withoutToken=({playerToken,...p})=>p;
    return {version:1,engine:e.exportSnapshot(),members:[...this.members],players:players.map(withoutToken),
      walkProfiles:walkProfiles.map(withoutToken),departedPlayers,...(sng?{sng}:{}),settlementTimes:{...d.settlementTimes},
      pendingDeskSettings:d.pendingDeskSettings?{...d.pendingDeskSettings}:null,paused:d.paused,
      turnMs:d.paused?d.pausedRemainingMs:remaining(d.turnDeadlineMs,now),
      aiMs:d.paused?this.aiLeft:remaining(this.aiAt,now),cooldownMs:d._nextHandRemainingMs(),
      runoutMs:d.paused?d.pausedRunoutMs:remaining(d.runoutDeadlineMs,now)};
  }
  restoreSave(data,profiles){
    const e=data?.engine,c=e?.config,times=data?.settlementTimes,pending=data?.pendingDeskSettings;
    if(data?.version!==1||!(profiles instanceof Map)||!capacity(c?.maxSeats)||!Number.isSafeInteger(c.startingStack)||c.startingStack<1||
      !Object.values(PHASES).includes(e.phase)||!Array.isArray(e.seats)||e.seats.length!==c.maxSeats||
      !Number.isSafeInteger(e.handId)||e.handId<0||!Array.isArray(e.deck)||![0,52].includes(e.deck.length)||!e.deck.every(isValidCard)||
      new Set(e.deck).size!==e.deck.length||!Array.isArray(e.board)||!e.board.every(x=>e.deck.includes(x))||
      !Number.isInteger(e.deckPos)||e.deckPos<0||e.deckPos>e.deck.length||!Array.isArray(e.processedActionIds)||!Array.isArray(e.handActions)||
      !Array.isArray(e.actionLog)||!Array.isArray(data.members)||typeof data.paused!=='boolean'||!isSettlementMs(times?.foldMs)||!isSettlementMs(times?.showdownMs)||
      ![data.turnMs,data.aiMs,data.cooldownMs,data.runoutMs].every(validTime)||pending!==null&&(!capacity(pending?.maxSeats)||typeof pending.allowCoach!=='boolean')||
      (c.mode==='sng')!==Boolean(data.sng))throw badSave();
    const members=new Map();
    for(const row of data.members){
      if(!Array.isArray(row)||row.length!==2)throw badSave();
      const [uid,index]=row,p=e.seats[index];
      if(!Number.isInteger(index)||!p||p.isAI||p.clientUid!==uid||p.playerId!==uid||!profiles.has(uid)||members.has(uid))throw badSave();
      members.set(uid,index);
    }
    const indexed=new Map();
    if(data.players!==undefined){
      if(!Array.isArray(data.players)||data.players.length>c.maxSeats)throw badSave();
      for(const p of data.players){
        if(!p||!Number.isInteger(p.seatIndex)||indexed.has(p.seatIndex)||e.seats[p.seatIndex]?.clientUid!==p.clientUid||
          (e.seats[p.seatIndex]?.isAI===true)!==(p.isAI===true)||!(p.movedFromSeat==null||Number.isInteger(p.movedFromSeat)))throw badSave();
        indexed.set(p.seatIndex,p);
      }
    }
    const players=e.seats.flatMap((p,seatIndex)=>{
      if(!p)return [];
      const uid=p.clientUid,person=profiles.get(uid),source=indexed.get(seatIndex);
      if(p.seatIndex!==seatIndex||![p.stack,p.streetBet,p.totalBuyIn].every(x=>Number.isSafeInteger(x)&&x>=0)||
        p.holeCards!==null&&(!Array.isArray(p.holeCards)||p.holeCards.length!==2||!p.holeCards.every(x=>e.deck.includes(x)))||
        !p.isAI&&(!p.leftTable&&(!person||members.get(uid)!==seatIndex)))throw badSave();
      return [{...identity(person??p,uid),clientUid:uid,playerId:p.playerId,seatIndex,isAI:p.isAI,isHost:false,
        leftTable:p.leftTable,aiDifficulty:p.aiDifficulty,aiPersona:p.aiPersona,movedFromSeat:source?.movedFromSeat,
        ...(p.isAI?{aiId:source?.aiId}:{})}];
    });
    const walks=Array.isArray(data.walkProfiles)?data.walkProfiles.flatMap(w=>{
      if(!w||!profiles.has(w.clientUid))throw badSave();
      return [{...identity(profiles.get(w.clientUid),w.clientUid),lastSeatIndex:w.lastSeatIndex,peekBlockedHandId:w.peekBlockedHandId,
        pokerSpectator:w.pokerSpectator===true,seatIndex:null,isHost:false}];
    }):[];
    const live=e.phase!==PHASES.WAITING&&e.phase!==PHASES.HAND_OVER;
    if(live&&(!e.allInRunout&&!e.seats[e.actingSeat]||e.deck.length!==52||e.settlement))throw badSave();
    const frozen=data.paused||live;
    const snap={config:c,engine:e,players,walkProfiles:walks,departedPlayers:data.departedPlayers??[],
      ...(data.sng?{sng:data.sng}:{}),settlementTimes:times,pendingDeskSettings:pending,
      paused:frozen,pausedTurn:live&&e.actingSeat!=null?{handId:e.handId,seatIndex:e.actingSeat,phase:e.phase}:null,
      pausedRemainingMs:data.turnMs??null,pausedHandOverMs:frozen?data.cooldownMs:null,
      nextHandAllowedAt:Date.now()+(data.cooldownMs??0),walkEnabled:true,walkModeLocked:true,startGame:'poker'};
    this.reset();
    this.d=this.makeDesk(snap);
    this.d.pausedRunoutMs=data.runoutMs??null;
    this.d.saveSeatHold=new Set(players.filter(p=>!p.isAI&&!p.leftTable).map(p=>p.clientUid));
    this.aiLeft=data.aiMs??null;
    return true;
  }
}

module.exports={PokerFloorTable};