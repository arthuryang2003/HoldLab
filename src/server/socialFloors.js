'use strict';

const { randomUUID } = require('node:crypto');
const { applyDeskSettings } = require('../games/poker/deskSettings');
const { WalkRoom } = require('./walk');
const { validateClubSave } = require('./socialSave');
const { CLIENT_MSG: C, SERVER_MSG: S, CLUB_LAYOUT: L, clubGame, AVATARS } = require('../shared/protocol');
const { MAX_VOICE_BACKLOG, validVoiceFrame } = require('./voicePacket');
const RESUME_MS = 60_000, FLOOR_LIMIT = 8;
const MAHJONG_GAMES = new Set(['riichi','shanghai']);
const reconnectSeat = game => game==='poker'||game==='fogbell';
const fogActive = table => ['night','day','vote'].includes(table?.phase);
const walkPoint = ({x,z,yaw}) => ({x,z,yaw});
const GAME_MODULES = require('../games/server');

const POKER_COMMANDS = new Set([C.TAKE_SEAT,C.STAND_UP,C.ACTION,C.START_HAND,C.END_GAME,C.CONFIGURE_GAME,C.SET_BLIND_MINUTES,C.SNG_DECLINE,C.SNG_RESTART,C.SEND_GIFT,C.PEEK_CARDS,C.ADD_AI,C.REMOVE_AI,C.SET_PAUSED,C.REBUY,C.SHOW_CARDS,C.SET_TURN_TIME_LIMIT,C.SET_DEALER,C.SET_SETTLEMENT_TIMES]);

class SocialFloors {
  constructor(room, delay) {
    this.room = room; this.delay = delay;
    this.members = new Map(); this.resume = new Map(); this.timers = new Set();
    this.savedMembers = new Map();
    const { opts } = room, snapshot = opts.snapshot;
    this.crossFloor = snapshot?.voiceCrossFloor === true;
    this.practiceGame = clubGame(snapshot?.practiceGame ?? opts.practiceGame)?.id;
    this.practice = clubGame(this.practiceGame)?.supports2D === false;
    this.clubPractice = (snapshot?.clubPractice ?? opts.clubPractice) === true;
    const requested = this.practice ? this.practiceGame : snapshot?.startGame ?? opts.startGame;
    this.startGame = requested === 'empty' ? requested : clubGame(requested)?.id || 'poker';
    this.flatTable = MAHJONG_GAMES.has(this.startGame) && (snapshot?.flatTable ?? opts.flatTable) === true;
    this.startFloor=1;this.nextFloorId=1;
    this.liftTimes = opts.liftTimes ?? { open:420, close:480, travel:1250 };
    this.floors = new Map();
    this.cabins=L.lifts.map(()=>({floor:1,phase:'idle',since:Date.now(),target:null}));
    if(this.startGame==='poker'){
      const service=this;
      this.floors.set(1,{id:1,number:1,instance:randomUUID(),game:'poker',label:'德州扑克',get lifts(){return service.liftsAt(1);}});
      this.nextFloorId=2;
    }else{
      const floor=this.addFloor(null,this.startGame);
      const rules=(this.flatTable?snapshot?.flatTableConfig:undefined) ?? opts.mahjongConfig;
      if(rules&&floor.table&&!floor.table.configure(this.practice&&MAHJONG_GAMES.has(this.startGame)?{...rules,ai:3}:rules))throw new Error('桌规无效，请检查游戏和房间设置。');
    }
    if(typeof snapshot?.startFloorInstance==='string')this.floors.get(1).instance=snapshot.startFloorInstance;
    if(Number.isSafeInteger(snapshot?.nextFloorId))this.nextFloorId=Math.max(this.nextFloorId,snapshot.nextFloorId);
  }
  exportSave(){
    if([...this.members.values()].some(e=>e.ride)||this.cabins.some(c=>c.target!==null)){
      throw new Error('请等所有电梯到站后再保存。');
    }
    const floors=[...this.floors.values()].map(f=>({
      id:f.id,instance:f.instance,number:f.number,owner:f.owner??null,game:f.game,
      capacity:this.isBasePoker(f.id)?this.room.config.maxSeats:f.capacity,
      lifts:f.lifts.map(l=>l.phase),practiceSeeded:!!f.practiceSeeded,
      table:f.table?f.table.exportSave():null
    }));
    const roster=new Map(this.savedMembers);
    const remember=(uid,f,seated,held,walk,baseSeat=null)=>{
      const index=f.table?f.table.seats.indexOf(uid):baseSeat??-1;
      roster.set(uid,{clientUid:uid,floor:f.id,instance:f.instance,seat:index<0?null:index,
        seated:!!seated&&index>=0,holdingCue:!!held,cueFloor:held?.floor??null,cueSlot:held?.slot??null,
        cueInstance:held?.instance??null,walk:this.safeLiftPose(f.id,walk)});
    };
    for(const [uid,r] of this.resume){
      const f=this.floors.get(r.floor);
      if(r.expiry>Date.now()&&f&&f.instance===r.instance)remember(uid,f,r.seated??r.reserve,false,r.walk);
    }
    for(const [ws,e] of this.members){
      const actor=this.world(e.floor)?.actors.get(ws),base=this.isBasePoker(e.floor);
      remember(e.player.clientUid,this.floors.get(e.floor),base?e.player.seatIndex!=null:e.seated,e.poolCue,
        actor?walkPoint(actor):null,base?e.player.seatIndex:null);
    }
    const base=this.floors.get(this.startFloor);
    for(const p of this.room.players.values())if(this.isBasePoker(base.id)&&p.clientUid&&!p.isAI&&!p.leftTable&&!roster.has(p.clientUid)){
      remember(p.clientUid,base,true,false,null,p.seatIndex);
    }
    // Dormant wandering identities remain eligible to reconnect, but do not reserve a seat.
    for(const p of this.room.walkProfiles.values())if(p.playerToken&&!roster.has(p.clientUid))remember(p.clientUid,base,false,false,null);
    return {startGame:this.startGame,practice:this.practice,clubPractice:this.clubPractice,flatTable:this.flatTable,
      nextFloorId:this.nextFloorId,cabins:this.cabins.map(({floor,phase})=>({floor,phase})),
      floors,members:[...roster.values()].map(m=>({...m,walk:m.walk&&{...m.walk}}))};
  }
  restoreSave(club){
    if(this.room.wss||this.members.size)throw new Error('只能在启动房间前恢复会所。');
    const profiles=this.room.saveProfiles;
    if(!(profiles instanceof Map))throw new Error('存档缺少原有玩家身份。');
    const roster=validateClubSave(club,this,profiles,FLOOR_LIMIT);
    const base=this.isBasePoker(this.startFloor)?this.floors.get(this.startFloor):null;
    for(const f of this.floors.values())if(f!==base)this.disposeFloor(f);
    this.floors.clear();this.nextFloorId=club.nextFloorId;
    for(const saved of club.floors){
      const {id,instance,number,owner,game,capacity,table,practiceSeeded}=saved;
      const restoredOwner=profiles.has(owner)?owner:null;
      const f=this.isBasePoker(id)?base:this.addFloor(restoredOwner,game,{id,instance});
      f.owner=restoredOwner;f.instance=instance;f.number=number;f.practiceSeeded=practiceSeeded;
      this.floors.set(id,f);
      if(!f.table){
        if(f.capacity!==capacity&&!(this.isBasePoker(id)&&this.room.config.maxSeats===capacity))throw new Error('存档房间的桌位数不匹配。');
        continue;
      }
      if(game==='fogbell'&&table.practice!==Boolean(this.practice||this.clubPractice))throw new Error('血染钟楼存档练习模式不一致。');
      if(f.table.restoreSave(table,profiles)===false)throw new Error('无法恢复楼层牌桌。');
      const descriptor=clubGame(game),limit=game==='poker'?f.table.config.maxSeats:descriptor.capacity;
      if(limit!==capacity)throw new Error('存档楼层的桌位数不匹配。');
      f.capacity=limit;f.walkPhase=f.table.phase;
      f.walk.room.config.maxSeats=limit;f.walk.reconfigureSeats(limit,descriptor.layout==='square',game==='pool');
      const botSeats=new Set(game==='fogbell'?table.botSeats:[]);
      if(f.table.seats.some((uid,seat)=>{
        if(!uid||botSeats.has(seat))return false;
        const m=roster.get(uid);
        if(game==='pool')return m?.cueFloor!==id||m.cueSlot!==seat;
        if(game==='poker'&&f.table.players.get(seat)?.leftTable&&(m?.floor!==id||m.seat!==seat))return !profiles.has(uid);
        return m?.floor!==id||m.seat!==seat;
      }))throw new Error('存档中有牌桌座位找不到对应的玩家。');
    }
    for(const m of roster.values()){
      const f=this.floors.get(m.floor);
      if(f.table&&m.seat!==null&&f.table.seats[m.seat]!==m.clientUid)throw new Error('存档中有玩家找不到对应的牌桌座位。');
      if(m.holdingCue&&this.floors.get(m.cueFloor).table.seats[m.cueSlot]!==m.clientUid)throw new Error('存档中有玩家找不到所属球杆。');
    }
    this.cabins=L.lifts.map((_,i)=>{
      const people=[...roster.values()].filter(m=>this.inside(m.walk,i));
      const saved=club.cabins?.[i];
      const oldOpen=club.floors.find(f=>f.lifts[i]==='open');
      const floor=saved?.floor??people[0]?.floor??oldOpen?.id??this.startFloor;
      if(saved&&people.some(m=>m.floor!==floor))throw new Error('存档玩家与电梯轿厢位置不一致。');
      // Legacy saves could have actors in the same shaft on different floors.
      // Keep one real cabin and place the other passengers outside their doors.
      for(const m of people)if(m.floor!==floor)m.walk={...m.walk,z:L.doorZ-1.1};
      const phase=people.some(m=>m.floor===floor)?'open':saved?.phase??(oldOpen?'open':'idle');
      return {floor,phase,since:Date.now(),target:null};
    });
    this.savedMembers=roster;
  }
  liftsAt(id){
    return this.cabins.map(c=>({
      phase:c.floor===id?c.phase:c.target===id?'moving':'away',since:c.since,
      here:c.floor===id&&(c.phase!=='moving'||c.target===id),
      carFloor:c.floor,carFloorNumber:this.floors.get(c.floor)?.number??1
    }));
  }
  addFloor(owner=null,game='empty',identity=null) {
    if(this.floors.size>=FLOOR_LIMIT)return null;
    // A number is presentation only. Never recycle IDs, including after a migration.
    const id=identity?.id??this.nextFloorId++;
    const service=this;
    const floor={id,number:this.floors.size+1,instance:identity?.instance??randomUUID(),game:'empty',label:'未设置',capacity:0,
      get lifts(){return service.liftsAt(id);},owner,walkers:new Map(),table:null};
    const facade={config:{maxSeats:0},players:new Map(),spectators:floor.walkers,
      get walkRules(){return service.room.walkRules;},social:{blocks:(...a)=>service.blocks(...a),projection:(...a)=>service.projection(...a)},
      walkObservers:()=>this.seatedScene(floor)?this.walkObservers(id):[],
      occupiedWalkSeats:()=>this.seatedScene(floor)?this.sceneWalkSeats(floor):undefined,
      poolCueSlots:()=>floor.game==='pool'?floor.table.seats.flatMap((uid,index)=>uid?[]:[index]):[],
      hasPoolCue:uid=>this.hasPoolCue(uid),
      poolCueSlot:ws=>{
        const e=this.members.get(ws),slot=e?.poolCue?.slot;
        return e?.floor===id&&e.seated&&!e.ride&&this.cueHome(e)===floor&&floor.table.seats[slot]===e.player.clientUid?slot:null;
      },
      canJoinSngSeat:(uid,seat)=>this.canApproachSlot(floor,uid,seat),
      _send:(ws,msg)=>this.send(ws,msg)};
    floor.walk=new WalkRoom(facade,{floor:id});this.floors.set(id,floor);
    if(game!=='empty')this.installGame(floor,game);
    return floor;
  }
  canApproachSlot(floor,uid,seat){
    const {table,game}=floor;
    if(!table||this.hasPoolCue(uid))return false;
    if(game==='pool')return table.phase!=='playing'&&table.seats[seat]===null&&
      !((table.config.mode!=='duel'||table.localDuel)&&table.occupied);
    const reserved=table.seats.indexOf(uid);
    if(game==='poker')return table.available(uid,seat);
    if(reserved>=0)return seat===reserved;
    if(game==='fogbell')return table.phase==='waiting'&&!table.draw.some(i=>i!==null)&&table.seats.filter(Boolean).length<table.capacity&&table.seats[seat]===null;
    // Null identities are bots until a Mahjong match and its final board have
    // been cleared. A newcomer must not claim a bot's previous private hand.
    if(MAHJONG_GAMES.has(game))return table.phase==='waiting'&&table.seats[seat]===null;
    return false;
  }
  installGame(floor,game){
    const descriptor=clubGame(game);
    if(!descriptor||floor.game!=='empty'||!Object.hasOwn(GAME_MODULES,game))return false;
    floor.game=game;floor.label=descriptor.label;floor.capacity=descriptor.capacity;
    floor.table=GAME_MODULES[game](deskResult=>{
      if(this.floors.get(floor.id)!==floor)return;
      if(game==='fogbell'&&Array.isArray(deskResult?.privateTo)){
        this.publishTable(floor.id,new Set(deskResult.privateTo));return;
      }
      let seatingChanged=false;
      if(game==='poker'){
        floor.capacity=floor.table.config.maxSeats;
        seatingChanged=this.syncPokerFloor(floor);
        if(deskResult?.message){
          for(const [ws,e] of this.members)if(e.floor===floor.id&&this.owner(ws,e,floor))this.notice(ws,deskResult.message);
        }
      }
      if(game!=='fogbell')this.publishTable(floor.id);
      const phase=floor.table.phase;
      const key=[floor.capacity,phase,floor.table.seats.join('|'),this.tableOccupancy(floor),floor.table.paused].join(':');
      if(seatingChanged||key!==floor.lastKey){
        floor.lastKey=key;this.publishFloors();
      }
      // A fog viewer changes from public to private only after its seating frame.
      if(game==='fogbell')this.publishTable(floor.id);
      // sync() emits immediately, so publish the seat change before the actor.
      if(seatingChanged)floor.walk.sync();
      else if(game==='poker'&&deskResult?.message)floor.walk.send();
      if(phase!==floor.walkPhase){
        floor.walkPhase=phase;
        // Starting a match replaces unclaimed chairs with AI, even for a walker
        // holding still beside one. Refresh their E prompt with the new rule.
        if(this.seatedScene(floor))floor.walk.send();
      }
    },this);
    floor.walkPhase=floor.table.phase;
    if(game==='poker'){
      const table=floor.table;
      table.walk=floor.walk;
      table.emit=event=>{for(const [ws,e] of this.members)if(e.floor===floor.id&&!e.ride)this.send(ws,{...event,floorId:floor.id});};
      table.notice=(uid,message)=>{for(const [ws,e] of this.members)if(e.floor===floor.id&&e.player.clientUid===uid)this.notice(ws,message);};
      Object.defineProperty(floor.walk.room,'engine',{get:()=>table.engine});
      Object.defineProperty(floor.walk.room,'players',{get:()=>{
        const seated=new Map([...this.members].filter(([,e])=>e.floor===floor.id&&e.seated&&!e.ride)
          .map(([ws,e])=>[e.player.clientUid,ws]));
        return new Map([...table.players].map(([seat,p])=>[seat,{...p,ws:p.leftTable?null:seated.get(p.clientUid)}]));
      }});
      Object.defineProperty(floor.walk.room,'sng',{get:()=>table.sng});
      floor.walk.room.canReturnToSeat=(uid,seat)=>!this.hasPoolCue(uid)&&table.d.canReturnToSeat(uid,seat);
      floor.walk.room.canMoveSeat=(uid,seat)=>!this.hasPoolCue(uid)&&table.d.canMoveSeat(uid,seat);
      floor.walk.room.canPeekCards=ws=>{
        const e=this.members.get(ws);
        return e?.floor===floor.id&&!e.seated&&!e.ride&&!e.joining&&table.canPeekCards(e.player.clientUid);
      };
      floor.walk.room._send=(ws,msg)=>{if(this.members.get(ws)?.floor===floor.id)this.send(ws,msg);};
    }
    floor.walk.room.config.maxSeats=descriptor.capacity;
    floor.walk.reconfigureSeats(descriptor.capacity,descriptor.layout==='square',game==='pool');
    if(game==='pool'&&this.clubPractice)floor.table.configure({mode:'solo'});
    for(const p of floor.walk.actors.values()){
      if(!floor.walk.blocked(p,p.y))continue;
      const spawn=[5.2,6.5,7.8,9.1,10.4].flatMap(z=>[p.x,-4,-2,0,2,4].map(x=>({x,z}))).find(q=>!floor.walk.movementBlocked(p,q));
      if(spawn)Object.assign(p,spawn,{y:0,dx:0,dz:0,expires:0});
    }
    return true;
  }
  syncPokerFloor(f){
    let changed=false;
    for(const [ws,e] of this.members){
      if(e.floor!==f.id||e.joining||e.ride)continue;
      const h=f.table.handles.get(e.player.clientUid);
      if(!h)continue;
      const seated=!!f.table.d._playerOf(h);
      if(seated===e.seated)continue;
      e.seated=seated;
      if(seated)f.walkers.delete(ws);
      else f.walkers.set(ws,{...e.player,walk:true,lastSeatIndex:f.table.d.walkProfiles.get(e.player.clientUid)?.lastSeatIndex,
        peekBlockedHandId:f.table.d.walkProfiles.get(e.player.clientUid)?.peekBlockedHandId});
      changed=true;
    }
    return changed;
  }
  isBasePoker(id){return id===1&&this.startGame==='poker';}
  isUpstairs(ws) { const e=this.members.get(ws);return !!e&&!this.isBasePoker(e.floor); }
  send(ws,msg) { this.room._send(ws,msg); }
  notice(ws,message) { this.send(ws,{type:S.FLOOR_NOTICE,message}); }
  world(id) { return this.isBasePoker(id)?this.room.walk:this.floors.get(id)?.walk; }
  actor(ws,entry=this.members.get(ws)) { return entry && (!entry.seated||entry.poolCue) && this.world(entry.floor)?.actors.get(ws); }
  hasPoolCue(uid){return [...this.members.values()].some(e=>e.player.clientUid===uid&&e.poolCue);}
  cueHome(entry){
    const cue=entry?.poolCue,f=this.floors.get(cue?.floor);
    return f?.game==='pool'&&f.instance===cue.instance?f:null;
  }
  allowsJoin(uid, token) {
    if(this.savedMembers.has(uid)&&this.room.saveProfiles?.get(uid)?.playerToken!==token)return false;
    const record=this.resume.get(uid); if(record?.expiry>Date.now()&&record.token!==token)return false;
    // A dormant upper-floor profile must never confer private cards by UID alone.
    const pokerSpectator=[...this.floors.values()].some(f=>
      f.game==='poker'&&f.table?.walkProfiles.get(uid)?.pokerSpectator===true);
    if(pokerSpectator&&(!token||this.room.walkProfiles.get(uid)?.playerToken!==token))return false;
    const entry=[...this.members.values()].find(e=>!this.isBasePoker(e.floor)&&e.player.clientUid===uid);
    return !entry || entry.player.playerToken===token;
  }
  join(ws,player) {
    const existing=this.members.get(ws);
    if(existing){
      existing.player=player;
      if(this.isBasePoker(existing.floor))existing.seated=player.seatIndex!=null;
      this.publishFloors();return;
    }
    const now=Date.now(), uid=player.clientUid, token=player.playerToken;
    const checkpoint=this.savedMembers.get(uid);
    if(checkpoint&&token&&this.room.saveProfiles?.get(uid)?.playerToken===token&&ws.socialJoinToken===token){
      this.joinSaved(ws,player,checkpoint,now);return;
    }
    for(const [key,{expiry}] of this.resume)if(expiry<now)this.resume.delete(key);
    const previous=[...this.members].find(([s,e])=>s!==ws&&e.player.clientUid===uid);
    const record=this.resume.get(uid);
    const authenticated=player.walk&&player.seatIndex==null&&token&&ws.socialJoinToken===token;
    const saved=authenticated?(previous?.[1] ?? record):null;
    const restored=saved&&(!saved.instance||this.floors.get(saved.floor)?.instance===saved.instance)?saved.floor:null;
    const playableFloor=this.floors.get(restored);
    const keepSeat=this.flatTable||reconnectSeat(playableFloor?.game)&&!!playableFloor.table;
    const retainOnlineSeat=keepSeat&&authenticated&&previous?.[1].seated;
    const retainPokerSpectator=authenticated&&playableFloor?.game==='poker'&&
      playableFloor.table?.walkProfiles.get(uid)?.pokerSpectator===true;
    if(previous)this.remove(previous[0],false,retainOnlineSeat||retainPokerSpectator,authenticated);
    this.resume.delete(uid);
    const solo=this.practice&&this.startGame!=='pool'&&player.isHost;
    const floor=solo?this.startFloor:this.floors.has(restored)?restored:this.startFloor;
    const entry={player,floor,seated:false,tokens:12,last:now,ride:null,joining:true};
    this.members.set(ws,entry);
    if(this.flatTable)this.sitFlat(entry,solo?0:undefined);
    else if(reconnectSeat(playableFloor?.game)&&playableFloor.table&&(saved.seated??saved.reserve)&&playableFloor.table.seats.includes(uid)){
      entry.seated=true;
      if(playableFloor.game==='fogbell')playableFloor.table.members.set(uid,player);
      playableFloor.table.setConnected(uid,true);
    }else if(solo){const f=this.floors.get(floor);entry.seated=f.table.enter(player,0)!==false;if(entry.seated)f.owner=uid;}
    if(!entry.seated&&playableFloor?.game==='poker'&&floor===restored)playableFloor.table?.register(player);
    entry.joining=false;
    this.publishFloors();
    if(!this.isBasePoker(floor)){
      this.publishOne(ws,entry);
      if(entry.seated&&this.seatedScene(this.floors.get(floor)))this.world(floor).send();
      else if(!entry.seated&&!this.flatTable)this.attachWalk(ws,entry,saved?.walk);
    }
  }
  joinSaved(ws,player,checkpoint,now){
    const {floor,seated,holdingCue,cueFloor,cueSlot,cueInstance,walk}=checkpoint,f=this.floors.get(floor);
    const entry={player,floor,seated,tokens:12,last:now,ride:null,joining:true};
    if(holdingCue)entry.poolCue={slot:cueSlot,floor:cueFloor,instance:cueInstance,origin:{...walk}};
    this.savedMembers.delete(player.clientUid);
    this.members.set(ws,entry);
    if(seated&&f.table){
      if(f.game==='fogbell')f.table.members.set(player.clientUid,player);
      f.table.setConnected?.(player.clientUid,true);
    }
    entry.joining=false;
    this.publishFloors();
    if(!this.flatTable&&(!seated||holdingCue)&&player.walk)this.attachWalk(ws,entry,walk,true);
    if(f.table)this.publishTable(floor);
    if(seated&&this.seatedScene(f))f.walk.send();
  }
  missingSaved(floor){
    return floor.table?.seats.some(uid=>{
      const saved=this.savedMembers.get(uid);
      return saved&&(floor.game==='pool'?saved.cueFloor:saved.floor)===floor.id;
    })===true;
  }
  waitingSaved(ws){this.notice(ws,'请让存档中的玩家用原连接凭据返回原座，再继续这桌。');}
  seatedScene(floor){return !this.flatTable&&(MAHJONG_GAMES.has(floor.game)||floor.game==='fogbell');}
  sceneWalkSeats(floor){
    const seated=new Set([...this.walkObservers(floor.id)].map(ws=>this.members.get(ws).player.clientUid));
    if(floor.game==='fogbell')return floor.table.view(null).seats.flatMap((seat,index)=>seat&&(seat.bot||seated.has(seat.uid))?[index]:[]);
    return floor.table.seats.flatMap((uid,index)=>((uid?seated.has(uid):!!floor.table.game)?[index]:[]));
  }
  *walkObservers(floorId){
    for(const [ws,e] of this.members)if(e.floor===floorId&&e.seated&&!e.ride&&!e.joining)yield ws;
  }
  attachWalk(ws,entry,point,restoring=false) {
    const floor=this.floors.get(entry.floor);
    if(!this.isBasePoker(entry.floor)){
      if(floor.game==='poker')floor.table.register(entry.player);
      const pokerWalk=floor.game==='poker'?floor.table.d.walkProfiles.get(entry.player.clientUid):null;
      floor.walkers.set(ws,{...entry.player,walk:true,lastSeatIndex:pokerWalk?.lastSeatIndex,peekBlockedHandId:pokerWalk?.peekBlockedHandId});
    }
    const world=this.world(entry.floor); world?.sync();
    const actor=world?.actors.get(ws);
    if(point&&actor){
      point=this.safeLiftPose(floor.id,point);
      const fits=!restoring||!world.movementBlocked(actor,point);
      Object.assign(actor,{...(fits?{x:point.x,z:point.z}:{}),y:0,yaw:point.yaw??Math.PI,aimYaw:null,dx:0,dz:0,expires:0});
    }
    world?.send();
  }
  remove(ws,remember=true,retainSeat=false,replacing=false) {
    const entry=this.members.get(ws); if(!entry)return;
    this.members.delete(ws);
    if(!remember&&!replacing){
      // A standing tournament player can visit other floors without withdrawing.
      // Explicitly leaving the room must remove those dormant floor profiles too.
      const uid=entry.player.clientUid;
      for(const f of this.floors.values()){
        if(f.id!==entry.floor&&f.game==='poker'&&f.table?.walkProfiles.has(uid))this.releaseSeat(f,uid);
      }
    }
    const cueHome=this.cueHome(entry);
    if(cueHome&&cueHome.id!==entry.floor){
      this.releaseSeat(cueHome,entry.player.clientUid);
      cueHome.walk.send();
    }
    if(!this.isBasePoker(entry.floor)){
      const floor=this.floors.get(entry.floor),uid=entry.player.clientUid;
      const reserve=retainSeat||(remember&&(this.flatTable&&entry.seated||reconnectSeat(floor.game)&&floor.table.seats.includes(uid)));
      const pokerSpectator=remember&&floor.game==='poker'&&floor.table?.walkProfiles.get(uid)?.pokerSpectator===true;
      if(remember&&entry.player.playerToken){
        const actor=floor.walk.actors.get(ws);
        const record={token:entry.player.playerToken,expiry:Date.now()+RESUME_MS,floor:entry.floor,instance:floor.instance,reserve,
          pokerSpectator,seated:entry.seated,walk:actor?walkPoint(actor):null};
        this.resume.set(uid,record);
        this.later(RESUME_MS,()=>{
          if(this.resume.get(uid)!==record)return;
          this.resume.delete(uid);
          if(record.reserve||record.pokerSpectator)this.releaseSeat(floor,uid);
          this.publishFloors();
        });
      }
      floor.walkers.delete(ws);
      if(!reserve&&!pokerSpectator)this.releaseSeat(floor,uid);
      else if(!retainSeat&&reconnectSeat(floor.game))floor.table.setConnected(uid,false);
      else this.publishTable(floor.id);
      // Release a cue before sending the frame that removes its previous holder.
      floor.walk.sync();
    }
    this.publishFloors();
  }
  releaseSeat(floor,uid,preservePoker=false){
    if(floor.game==='poker')floor.table?.leave(uid,preservePoker);
    else floor.table?.leave(uid);
    if(floor.game!=='empty'&&floor.owner===uid)floor.owner=[...this.members.values()].find(e=>e.floor===floor.id&&e.seated)?.player.clientUid ?? null;
  }
  close() {
    for(const timer of this.timers)clearTimeout(timer);this.timers.clear();this.members.clear();this.resume.clear();this.savedMembers.clear();
    for(const floor of this.floors.values())this.disposeFloor(floor);
  }
  disposeFloor(floor){
    floor.walk?.stop();floor.walkers?.clear();floor.table?.members.clear();
    if(floor.game==='pool'&&floor.table?.destroy)floor.table.destroy();
    else floor.table?.reset();
  }
  deleteBlock(floor, now=Date.now()){
    if(floor.id===this.startFloor)return '首层不能删除';
    for(const e of this.members.values())if(e.ride&&(e.ride.from===floor.id||e.ride.to===floor.id))return '有乘客正在进出本层';
    if(this.cabins.some(c=>c.target!==null&&(c.floor===floor.id||c.target===floor.id)))return '电梯正在运行';
    if([...this.members.values()].some(e=>e.floor===floor.id))return '还有玩家在本层';
    if(floor.table?.phase==='playing'||floor.table?.paused||fogActive(floor.table))return '牌局尚未结束';
    if(floor.table?.seats.some(Boolean))return '还有玩家保留座位';
    if([...this.savedMembers.values()].some(r=>r.floor===floor.id))return '正在等待存档玩家返回';
    if([...this.resume.values()].some(r=>r.floor===floor.id&&r.expiry>now))return '正在等待断线玩家重连';
    return null;
  }
  deleteFloor(ws,e,msg){
    if(!e||!this.host(ws)||this.practice||this.flatTable){if(e)this.notice(ws,'只有联机房主可以管理楼层。');return;}
    if(e.ride||msg.floorId!==e.floor){this.notice(ws,'请在到站后管理楼层。');return;}
    const floor=this.floors.get(msg.targetFloor);
    if(!floor||msg.instance!==floor.instance){this.notice(ws,'楼层已变化，请重新确认。');return;}
    const reason=this.deleteBlock(floor);
    if(reason){this.notice(ws,`无法删除 ${floor.number}F：${reason}。`);return;}
    const deletedNumber=floor.number;
    this.floors.delete(floor.id);this.disposeFloor(floor);
    for(const c of this.cabins)if(c.floor===floor.id)Object.assign(c,{floor:this.startFloor,phase:'idle',since:Date.now()});
    let number=1;for(const remaining of this.floors.values())remaining.number=number++;
    for(const [uid,r] of this.resume)if(r.floor===floor.id)this.resume.delete(uid);
    this.publishFloors();this.publishLifts();this.notice(ws,`已删除 ${deletedNumber}F · ${floor.label}。`);
  }
  later(ms,fn){const timer=setTimeout(()=>{this.timers.delete(timer);fn();},ms);this.timers.add(timer);timer.unref?.();}
  host(ws){return this.room._memberOf(ws)?.isHost===true;}
  owner(ws,entry,floor){return this.host(ws)||floor.owner===entry.player.clientUid;}
  tableOccupancy(f){
    const t=f.table;
    return f.game==='fogbell'?t.seats.filter(Boolean).length:t.occupied??(t.phase==='playing'?4:t.seats.filter(Boolean).length);
  }
  descriptors() {
    return [...this.floors.values()].map(f=>({id:f.id,instance:f.instance,number:f.number,deleteBlocked:this.deleteBlock(f),game:f.game,label:f.label,
      people:[...this.members.values()].filter(e=>e.floor===f.id).length,capacity:this.isBasePoker(f.id)?this.room.config.maxSeats:f.capacity,
      occupied:f.table?this.tableOccupancy(f):this.isBasePoker(f.id)?[...this.room.players.values()].filter(p=>!p.leftTable).length:0,
      phase:f.table?.phase??(this.isBasePoker(f.id)?this.room.engine.phase:'waiting'),paused:f.table?.paused??(this.isBasePoker(f.id)&&this.room.paused),ownerUid:f.owner??null}));
  }
  voiceOpus(floor, crossFloor = this.crossFloor) {
    for (const e of this.members.values()) if ((crossFloor || e.floor === floor) && e.voiceOpus !== true) return false;
    return true;
  }
  publishFloors() {
    if(!this.members.size)return;
    const members=[...this.members.values()].map(e=>({uid:e.player.clientUid,nickname:e.player.nickname,floor:e.floor,
      micOn:e.micOn===true,seat:this.isBasePoker(e.floor)?e.player.seatIndex??null:e.seated?this.floors.get(e.floor).table.seats.indexOf(e.player.clientUid):null}));
    const floors=this.descriptors();
    for(const [ws,e] of this.members)this.send(ws,{type:S.FLOOR_STATE,floor:e.floor,game:this.floors.get(e.floor).game,floors,counts:floors.map(f=>f.people),walkRules:{...this.room.walkRules},canManageTable:this.owner(ws,e,this.floors.get(e.floor)),members:members.map(p=>({...p,micOn:p.micOn&&(this.crossFloor||p.floor===e.floor)})),
      seated:this.isBasePoker(e.floor)?e.player.seatIndex!=null:e.seated,practice:this.practice&&this.host(ws),
      basePoker:this.isBasePoker(e.floor),clubPractice:this.clubPractice,flatTable:this.flatTable,holdingCue:!!e.poolCue,cueFloor:e.poolCue?.floor??null,
      waitingForSavedPlayers:this.missingSaved(this.floors.get(e.floor)),crossFloor:this.crossFloor,voiceOpus:this.voiceOpus(e.floor),isHost:this.host(ws),canManageFloors:!this.practice&&!this.flatTable&&this.host(ws)});
  }
  publishOne(ws,e){
    const f=this.floors.get(e.floor);if(e.joining||!f.table)return;
    const missing=this.missingSaved(f),waitReason='等待存档中的玩家回到原座';
    if(f.game==='poker'){
      const meta=this.room.info||{};
      const msg=f.table.view(e.player.clientUid,this.owner(ws,e,f),{
        roomId:this.room.roomId,roomCode:this.room.roomCode,inviteText:meta.inviteText,inviteAddress:meta.inviteAddress,
        isHost:this.host(ws),walkEnabled:true,canPause:this.owner(ws,e,f),walkRules:{...this.room.walkRules}
      });
      if(missing)Object.assign(msg.view,{canStart:false,waitReason});
      this.send(ws,{...msg,floorId:f.id});
      return;
    }
    if(f.game==='fogbell'){
      const canManage=this.owner(ws,e,f),uid=e.seated&&!e.ride?e.player.clientUid:null;
      this.send(ws,{...f.table.view(uid),type:S.FOG_STATE,floorId:f.id,canManage,
        canStart:canManage&&!missing&&f.table.ready,canStand:e.seated&&!fogActive(f.table),
        ...(missing?{waitReason}:{})});
      return;
    }
    const view=f.table.view(e.seated?e.player.clientUid:null);
    if(f.game==='pool'&&!missing&&!f.table.canResume()){
      view.waitReason=view.notice='等待持杆者回到所属球桌';
    }
    const seated=new Set([...this.members.values()].filter(p=>p.floor===f.id&&p.seated&&!p.ride).map(p=>p.player.clientUid));
    view.seats=view.seats.map(s=>({...s,away:!!s.uid&&!s.isAI&&!seated.has(s.uid)}));
    const actor=e.poolCue&&f.walk.actors.get(ws);
    this.send(ws,{...view,floorId:f.id,
      ...(actor?{walkOrigin:e.poolCue.origin,walk:walkPoint(actor)}:{}),...(missing?{waitReason}:{}),
      canManage:this.owner(ws,e,f),canStart:!missing&&(f.game==='pool'?this.owner(ws,e,f)&&f.table.ready&&f.table.phase!=='playing':
        e.seated&&(this.practice||this.owner(ws,e,f))),reserved:f.table.seats.includes(e.player.clientUid)});
  }
  publishTable(id,only){
    for(const [ws,e] of this.members)if(e.floor===id&&(!only||e.seated&&!e.ride&&only.has(e.player.clientUid)))this.publishOne(ws,e);
  }
  inside(p,i){return p&&Math.abs(p.x-L.lifts[i])<L.cabinHalf&&p.z>=L.doorZ+.62&&p.z<L.cabinBack;}
  safeLiftPose(id,point){
    if(!point)return null;
    const i=L.lifts.findIndex((_,index)=>this.inside(point,index));
    const cabin=this.cabins[i];
    return cabin&&(cabin.floor!==id||cabin.phase!=='open')?{...point,z:L.doorZ-1.1}:point;
  }
  atKeypad(p,i){return this.inside(p,i)&&Math.hypot(p.x-(L.lifts[i]+L.keypadOffset),p.z-(L.doorZ+L.keypadDepth))<=L.keypadReach;}
  atCall(p,i){return p&&p.z<L.doorZ+.32&&Math.hypot(p.x-L.liftCalls[i],p.z-L.doorZ)<2.85;}
  zone(p,i){return this.inside(p,i)||this.atCall(p,i)||p&&Math.abs(p.x-L.lifts[i])<L.doorHalf&&Math.abs(p.z-L.doorZ)<1.55;}
  terminal(id,p){const q=['riichi','shanghai','pool'].includes(this.floors.get(id)?.game)?L.terminalMahjong:L.terminalPoker;return p&&Math.hypot(p.x-q.x,p.z-q.z)<1.75;}
  blocks(id,p,r){
    const floor=this.floors.get(id);if(!floor||p.z<=L.roomBack)return false;
    return !L.lifts.some((x,i)=>{
      const dx=Math.abs(p.x-x);
      if(p.z>L.cabinBack-r)return false;
      if(p.z<L.doorZ-r-.12)return dx<L.cabinHalf-r;
      const c=this.cabins[i];
      if(c.floor!==id||c.phase!=='open')return false;
      return dx<(p.z>L.doorZ+r+.12?L.cabinHalf:L.doorHalf)-r;
    });
  }
  projection(id,ws,p){
    const f=this.floors.get(id);if(!f)return {};
    const i=L.lifts.findIndex((_,n)=>this.zone(p,n));
    const localOpen=i>=0&&f.lifts[i].phase==='open';
    return { floorCount:this.floors.size, lifts:f.lifts, nearLift:i>=0?i:null,
      insideLift:i>=0&&this.cabins[i].floor===id&&!!this.inside(p,i), atKeypad:localOpen&&!!this.atKeypad(p,i),
      atLiftCall:i>=0&&!!this.atCall(p,i), nearTerminal:!!this.terminal(id,p) };
  }
  publishLifts(){for(const f of this.floors.values())this.world(f.id)?.send();}
  updateCabin(c,fields){Object.assign(c,fields,{since:Date.now()});this.publishLifts();}
  onThreshold(a,i){return Math.abs(a.x-L.lifts[i])<L.doorHalf+.5&&Math.abs(a.z-L.doorZ)<.63;}
  savedPassenger(floor,i){return [...this.savedMembers.values()].some(m=>m.floor===floor&&this.inside(m.walk,i));}
  callCabin(ws,e,i){
    const c=this.cabins[i],p=this.actor(ws,e);
    if(!c||e.ride||!this.atCall(p,i))return;
    if(c.target!==null){this.notice(ws,'电梯正在运行，请等轿厢到站。');return;}
    if(c.floor===e.floor){
      if(c.phase==='idle')this.updateCabin(c,{phase:'open'});
      return;
    }
    if(this.savedPassenger(c.floor,i)||[...this.world(c.floor).actors.values()].some(a=>this.inside(a,i)||this.onThreshold(a,i))){
      this.notice(ws,'轿厢有人，请等乘客离开或完成乘梯。');return;
    }
    this.moveCabin(c,e.floor);
  }
  moveCabin(c,target,onArrive=()=>{},onOpen=()=>{}){
    this.updateCabin(c,{target,phase:'closing'});
    this.later(this.liftTimes.close,()=>{
      this.updateCabin(c,{phase:'moving'});
      this.later(this.liftTimes.travel,()=>{
        Object.assign(c,{floor:target,since:Date.now()});
        onArrive();this.publishLifts();
        this.later(this.liftTimes.open??210,()=>{
          this.updateCabin(c,{target:null,phase:'open'});onOpen();
        });
      });
    });
  }
  showTerminal(ws,e){
    const f=this.floors.get(e.floor);
    if(!this.owner(ws,e,f)){this.notice(ws,'只有房主或本桌桌主可以修改牌桌设置。');return;}
    this.send(ws,{type:S.WORLD_PANEL,panel:'table',floor:e.floor});
  }
  authorizePoolTerminal(ws,e,f){
    if(!this.owner(ws,e,f)){this.notice(ws,'只有房主或本桌桌主可以操作桌球。');return false;}
    const p=this.actor(ws,e);
    if(e.ride||!p||p.airborne||p.y>0||!this.terminal(f.id,p)){
      this.notice(ws,'请走到壁画下的设置终端操作。');return false;
    }
    return true;
  }
  startPool(ws,e,f,msg){
    if(!this.authorizePoolTerminal(ws,e,f))return;
    if(msg.roundId!==f.table.roundId||msg.revision!==f.table.revision){this.notice(ws,'桌球局面已变化，请重新打开终端。');return;}
    if(this.missingSaved(f)){this.waitingSaved(ws);return;}
    if(!f.table.start())this.notice(ws,'请等所需持杆者回到此层后再开始。');
  }
  configureAndStartPool(ws,e,f,msg){
    if(!e||e.ride||msg.floorId!==e.floor||!this.authorizePoolTerminal(ws,e,f))return;
    const t=f.table,mode=msg.config?.mode;
    if(!['solo','duel','ai'].includes(mode)||Object.hasOwn(msg,'end')||Object.hasOwn(msg,'paused')||
       msg.roundId!==t.roundId||msg.revision!==t.revision||!['waiting','finished'].includes(t.phase)){
      this.notice(ws,'牌桌已变化，请重新打开终端确认。');return;
    }
    if(e.poolCue?(this.cueHome(e)!==f||msg.heldPool!==true||msg.confirmRestart!==false):msg.heldPool!==undefined){
      this.notice(ws,'请使用本层终端确认桌球设置。');return;
    }
    if(this.missingSaved(f)||!t.canResume()||t.occupied!==(mode!=='duel'||t.practice?1:2)){
      this.notice(ws,'请等所需持杆者回到此层后再开始。');return;
    }
    const config=mode==='ai'?{mode,difficulty:msg.config.difficulty??'normal'}:{mode};
    const changed=mode!==t.config.mode||(mode==='ai'&&config.difficulty!==t.config.difficulty);
    if(changed&&!(e.poolCue?t.configureHeld(config,msg):t.configure(config)))return;
    t.start();f.walk.send();
  }
  configureHeldPool(ws,e,f,msg){
    if(!e)return;
    if(msg.heldPool!==true||e.ride||msg.floorId!==e.floor||f?.game!=='pool'||this.cueHome(e)!==f||!e.seated||!f.walk.actors.has(ws)||!this.owner(ws,e,f)){
      this.notice(ws,'只有本层持杆的房主或桌主可以更改桌球玩法。');return;
    }
    if(Object.hasOwn(msg,'end')||Object.hasOwn(msg,'paused')||typeof msg.confirmRestart!=='boolean'){
      this.notice(ws,'请单独确认要切换的桌球玩法。');return;
    }
    if(this.missingSaved(f)){this.waitingSaved(ws);return;}
    const {config,roundId,revision,confirmRestart}=msg;
    if(!f.table.configureHeld({mode:config?.mode,difficulty:config?.difficulty},{roundId,revision,confirmRestart})){
      this.notice(ws,f.table.phase==='waiting'?'未更改玩法：请核对当前设置，单人清台和 AI 对战只需一位持杆者。':'未更改玩法：请先在终端结束本局，再切换玩法。');
    }else f.walk.send();
  }
  interact(ws,e){
    const p=this.actor(ws,e);if(!p||e.ride||!p.clientUid)return;
    const f=this.floors.get(e.floor),i=L.lifts.findIndex((_,n)=>this.zone(p,n));
    if(i>=0){
      this.callCabin(ws,e,i);return;
    }
    if(this.terminal(e.floor,p)){this.showTerminal(ws,e);return;}
    // Pool cues use F, and carrying one does not grant a seat at another table.
    if(e.poolCue){if(f.game==='pool')this.notice(ws,'走近壁画下的设置终端，再按 E。');return;}
    if(f.game!=='pool'&&!this.isBasePoker(e.floor))this.sit(ws,e);
  }
  sitFlat(e,preferred){
    const f=this.floors.get(e.floor),uid=e.player.clientUid;
    const reserved=f.table.seats.indexOf(uid);
    if(reserved>=0){
      e.seated=true;f.table.members.set(uid,e.player);return true;
    }
    const seat=preferred??f.table.seats.indexOf(null);
    if(!this.canApproachSlot(f,uid,seat))return false;
    e.seated=true;
    if(!f.table.enter(e.player,seat)){e.seated=false;return false;}
    // In the flat room, configuration belongs to the room host, not the first
    // player who happened to connect and claim an empty seat.
    return true;
  }
  cue(ws,e,take){
    const f=this.floors.get(e.floor),uid=e.player.clientUid;
    if(e.ride)return;
    if(!take){
      if(!e.poolCue)return;
      const home=this.cueHome(e);
      if(home!==f){this.notice(ws,`请回到 ${home?.number??'原'} 楼的球杆架归还。`);return;}
      if(!f.walk.nearPoolReturn(ws)){this.notice(ws,'请走到球杆架旁，归还原来的球杆。');return;}
      e.poolCue=null;e.seated=false;this.releaseSeat(f,uid);
      this.publishFloors();this.publishTable(f.id);f.walk.send();return;
    }
    if(f.game!=='pool'||e.poolCue)return;
    const p=this.actor(ws,e),seat=f.walk.nearPoolCue(ws);
    if(!p||seat==null)return;
    e.seated=true;e.poolCue={slot:seat,floor:f.id,instance:f.instance,origin:walkPoint(p)};
    Object.assign(p,{dx:0,dz:0,expires:0,aimYaw:null,attack:false,pickup:false,sprint:false,running:false,jump:false});
    if(!f.table.enter(e.player,seat)){e.seated=false;e.poolCue=null;return;}
    if(!f.owner)f.owner=uid;
    this.publishFloors();this.publishTable(f.id);f.walk.send();
  }
  sit(ws,e){
    const f=this.floors.get(e.floor),p=this.actor(ws,e);if(!f.table||f.game==='pool'||!p||e.ride||e.poolCue)return;
    const seat=f.walk.near(p);if(seat==null){this.notice(ws,'走到可用座位旁再按 E 入座。');return;}
    const uid=e.player.clientUid, reserved=f.table.seats.indexOf(uid);
    if(f.game==='poker'){
      if(!f.table.enter(e.player,seat,this.owner(ws,e,f)))return;
    }else{
      if(f.table.phase==='playing'&&reserved!==seat){this.notice(ws,'本局进行中，打完后可入座。');return;}
      if(reserved>=0&&reserved!==seat){this.notice(ws,'请回到你原来的座位。');return;}
      e.seated=true;
      if(reserved<0&&!f.table.enter(e.player,seat)){e.seated=false;return;}
    }
    if(!f.owner)f.owner=uid;
    if(f.game==='poker'&&this.clubPractice&&!f.practiceSeeded){
      f.practiceSeeded=true;
      const requested=this.room.opts.aiCount;
      let bots=Math.min(f.table.config.maxSeats-1,Number.isInteger(requested)&&requested>=0?requested:3);
      for(let i=0;i<f.table.config.maxSeats&&bots>0;i++)if(f.table.addAi(i))bots--;
      f.table.publish();
    }
    f.walkers.delete(ws);
    this.publishFloors();this.publishTable(e.floor);
    const switchingScene=this.seatedScene(f),hadWalkTimer=f.walk.timer;
    f.walk.sync();
    if(switchingScene&&!hadWalkTimer&&!f.walk.actors.size)f.walk.send();
  }
  stand(ws,e,pauseFirst=false){
    const f=this.floors.get(e.floor);if(!f.table||!e.seated||e.ride)return;
    if(e.poolCue){this.cue(ws,e,false);return;}
    if(f.game==='poker'){f.table.stand(e.player.clientUid);return;}
    if(f.game==='fogbell'&&fogActive(f.table)){this.notice(ws,'请等本局结束后再离座。');return;}
    if((this.practice&&f.game!=='fogbell')||this.flatTable)return;
    if(f.game!=='poker'&&f.table.phase==='playing'&&!f.table.paused){
      if(!pauseFirst||!this.owner(ws,e,f)){this.notice(ws,'请先暂停本局，再离座。');return;}
      f.table.pause(true);
    }
    e.seated=false;
    const uid=e.player.clientUid,seat=f.table.seats.indexOf(uid),q=f.walk.seats[seat];
    if(!f.table.paused)f.table.leave(uid);
    this.publishFloors();this.publishTable(e.floor);
    this.attachWalk(ws,e,q?{x:q.x*(1+1.8/Math.hypot(q.x,q.z)),z:q.z*(1+1.8/Math.hypot(q.x,q.z))}:{x:0,z:5});
  }
  ride(ws,e,msg){
    if(this.flatTable||msg.floorId!==e.floor)return;
    const i=msg.lift,p=this.actor(ws,e),from=this.floors.get(e.floor),c=this.cabins[i];
    if(!Number.isInteger(i)||c?.floor!==from.id||!this.atKeypad(p,i)||c.phase!=='open'||e.ride){this.notice(ws,'请先走进轿厢，到按键面板旁操作。');return;}
    const onThreshold=a=>this.onThreshold(a,i);
    if([...this.world(from.id).actors.values()].some(onThreshold)){this.notice(ws,'等门口的乘客走进轿厢再关门。');return;}
    if(this.savedPassenger(from.id,i)){this.notice(ws,'请等轿厢内的存档玩家回来后再乘梯。');return;}
    const target=msg.create===true?(msg.game===undefined?this.addFloor(e.player.clientUid):null):this.floors.get(msg.floor);
    if(!target||(!msg.create&&msg.instance!==undefined&&msg.instance!==target.instance)||target===from){
      this.notice(ws,target===from?'已经在这一层。':'无法新建或前往该楼层。');return;
    }
    const occupants=[...this.members].filter(([socket,entry])=>entry.floor===from.id&&!entry.ride&&this.inside(this.actor(socket,entry),i));
    const ride={from:from.id,to:target.id,lift:i};
    for(const [socket,entry] of occupants){
      entry.ride=ride;const a=this.actor(socket,entry);
      Object.assign(a,{dx:0,dz:0,expires:0,sprint:false,jump:false,attack:false,pickup:false,knockX:0,knockZ:0});
      if(this.cueHome(entry)===from){from.table.pause(true);from.table.setConnected(entry.player.clientUid,false);}
      this.send(socket,{type:S.LIFT_RIDE,...ride,phase:'closing'});
    }
    this.publishFloors();
    let arrived;
    this.moveCabin(c,target.id,()=>{
      arrived=occupants.filter(([socket,entry])=>this.members.get(socket)===entry&&entry.ride===ride);
      for(const [socket,entry] of arrived){
        this.world(from.id).transferWalker(socket,this.world(target.id));
        from.walkers?.delete(socket);
        const home=this.cueHome(entry),uid=entry.player.clientUid;
        if(home!==from)this.releaseSeat(from,uid,true);
        entry.floor=target.id;entry.micOn=false;entry.seated=home===target;
        if(entry.seated&&!target.owner)target.owner=uid;
        target.walkers?.set(socket,{...entry.player,walk:true});
      }
      this.world(from.id).sync();this.publishFloors();this.room._broadcast();
      for(const [socket,entry] of arrived){this.attachWalk(socket,entry);this.publishOne(socket,entry);}
    },()=>{
      for(const [socket,entry] of arrived)if(this.members.get(socket)===entry){
        entry.ride=null;
        if(this.cueHome(entry)===target)target.table.setConnected(entry.player.clientUid,true);
        this.send(socket,{type:S.LIFT_RIDE,...ride,phase:'arrived'});
      }
      this.publishFloors();
    });
  }
  setPause(ws,floor,paused){
    if(!paused&&this.missingSaved(floor)){this.waitingSaved(ws);return;}
    if(!paused&&floor.table.canResume?.()===false){
      if(floor.game==='pool')this.notice(ws,'请等持杆者回到所属球桌，再继续本局。');else this.waitingSaved(ws);
      return;
    }
    if(!paused&&[...this.members.values()].some(e=>e.floor===floor.id&&!e.seated&&floor.table.seats.includes(e.player.clientUid))){this.notice(ws,'请先让暂离的玩家回到原座，再继续本局。');return;}
    floor.table.pause(paused);
  }
  configureFog(ws,e,f,msg){
    if(!this.owner(ws,e,f)){this.notice(ws,'只有房主或本桌桌主可以设置剧本。');return;}
    const t=f.table;
    if((msg.roundId!==undefined&&msg.roundId!==t.roundId)||(msg.revision!==undefined&&msg.revision!==t.revision)){
      this.notice(ws,'系统说书人状态已变化，请重新确认。');return;
    }
    if(Object.hasOwn(msg,'narration')||Object.hasOwn(msg,'stepTest')){
      if(this.missingSaved(f)){this.waitingSaved(ws);return;}
      const step=Object.hasOwn(msg,'stepTest');
      if(msg.roundId!==t.roundId||msg.revision!==t.revision||
        ['start','end','paused','config','draw','reference'].some(k=>Object.hasOwn(msg,k))||
        step&&(msg.stepTest!==true||Object.hasOwn(msg,'narration'))){
        this.notice(ws,'本桌状态已变化，请重新确认。');return;
      }
      if(step){
        if(!t.stepTest())this.notice(ws,'只有进行中的 AI 测试局可以快进。');
      }else if(!t.startNarration(msg.narration)){
        this.notice(ws,'请检查技能配置及在线人数。AI 测试需至少一人入座，联机正式局需两位真人。');
      }
      return;
    }
    if(Object.hasOwn(msg,'draw')){
      this.notice(ws,'本桌只支持系统说书人开局，不再单独分配身份。');return;
    }
    if(Object.hasOwn(msg,'reference')){
      if(this.missingSaved(f)){this.waitingSaved(ws);return;}
      if(msg.roundId!==t.roundId||msg.revision!==t.revision||!t.setReference(msg.reference)){
        this.notice(ws,'无法应用剧本，请确认本桌仍在等待开局。');
      }
      return;
    }
    if(Object.hasOwn(msg,'paused')){
      if(typeof msg.paused==='boolean'&&msg.config===undefined&&msg.start!==true&&msg.end!==true)this.setPause(ws,f,msg.paused);
      return;
    }
    if(this.missingSaved(f)){this.waitingSaved(ws);return;}
    if(msg.end===true){
      if(msg.start!==true&&msg.config===undefined&&t.phase!=='waiting')t.end();
      return;
    }
    if(msg.config!==undefined&&(!msg.config||!t.configure({script:msg.config.script}))){
      this.notice(ws,'无法应用血染钟楼剧本。请检查剧本及当前座位，并在开局前设置。');return;
    }
    if(msg.start===true&&!t.start())this.notice(ws,'无法开始。请等所需玩家入座，缺位会由电脑补齐。');
  }
  handle(ws,msg){
    const e=this.members.get(ws);
    if(msg.type===C.FLOOR_CHANGE){if(e)this.notice(ws,'请在电梯轿厢内操作楼层按键。');return true;}
    if(msg.type===C.WORLD_INTERACT){
      if(!e||this.flatTable||(msg.floorId!==undefined&&msg.floorId!==e.floor))return true;
      if(msg.poolCue!==undefined){
        if(msg.floorId===e.floor&&typeof msg.poolCue==='boolean'&&msg.liftCall===undefined)this.cue(ws,e,msg.poolCue);
      }else if(msg.liftCall!==undefined){
        const i=msg.liftCall;
        if(msg.floorId===e.floor&&Number.isInteger(i))this.callCabin(ws,e,i);
      }else this.interact(ws,e);
      return true;
    }
    if(msg.type===C.LIFT_SELECT){if(e)this.ride(ws,e,msg);return true;}
    if(msg.type===C.WALK_INPUT&&e?.ride)return true;
    if(msg.type===C.WALK_INPUT&&e&&!this.isBasePoker(e.floor)){
      if(this.flatTable||msg.poolWalk!==undefined||(msg.floorId!==undefined&&msg.floorId!==e.floor))return true;
      // A cue changes allowed gestures, not the movement protocol or actor.
      if(e.poolCue?msg.floorId===e.floor:!e.seated)this.world(e.floor).input(ws,msg);
      return true;
    }
    const floor=this.floors.get(e?.floor);
    if(msg.type===C.FOG_ACTION||msg.type===C.FOG_CONFIG){
      if(!e||e.ride||floor?.game!=='fogbell'||msg.floorId!==e.floor)return true;
      if(msg.type===C.FOG_CONFIG)this.configureFog(ws,e,floor,msg);
      else if(msg.kind==='stand')this.stand(ws,e);
      else if(e.seated&&floor.table.seats.includes(e.player.clientUid)){
        if(!floor.table.act(e.player.clientUid,msg)){
          this.notice(ws,msg.kind==='whisper'?'私聊未发送：请确认对方仍在线并已入座。':'操作未生效：请检查当前阶段和可选目标。');
          this.publishOne(ws,e);
        }
      }
      return true;
    }
    if(msg.type===C.SET_AVATAR&&e&&!this.isBasePoker(e.floor)){
      if(e.ride||msg.floorId!==e.floor||!AVATARS.some(a=>a.id===msg.avatar))return true;
      e.player.avatar=msg.avatar;
      const walker=floor.walkers.get(ws);
      if(walker)walker.avatar=msg.avatar;
      if(e.seated&&floor.game==='poker')floor.table.setAvatar(e.player.clientUid,msg.avatar);
      this.world(e.floor).sync();this.world(e.floor).send();this.publishTable(e.floor);
      return true;
    }
    if(msg.type===C.DESK_CONFIG){
      if(!e||e.ride||msg.floorId!==e.floor||floor.game!=='poker'||!this.owner(ws,e,floor))return true;
      if(this.missingSaved(floor)){this.waitingSaved(ws);return true;}
      const desk=floor.table||this.room;
      const result=applyDeskSettings(desk,this.world(e.floor),msg);
      if(result.message)this.notice(ws,result.message);
      if(!result.ok)return true;
      if(floor.table)floor.table.publish();else this.room._broadcast();
      this.publishFloors();this.world(e.floor).send();return true;
    }
    if(floor?.game==='poker'&&floor.table&&POKER_COMMANDS.has(msg.type)){
      if(e.ride||msg.floorId!==e.floor)return true;
      if(msg.type===C.TAKE_SEAT){
        const p=this.actor(ws,e);
        if(!p||floor.walk.near(p)!==msg.seatIndex){this.notice(ws,'请走到该座位旁再入座。');return true;}
        this.sit(ws,e);
      }else if(msg.type===C.PEEK_CARDS){
        const near=!e.seated?floor.walk.nearPeekSeat(ws):null,t=floor.table.engine;
        const allowed=Number.isInteger(near)&&near===msg.seatIndex&&t.handId===msg.handId;
        this.send(ws,{type:S.PEEK_CARDS,floorId:floor.id,handId:t.handId,seatIndex:allowed?near:null,
          cards:allowed?t.seats[near].holeCards.slice():null});
      }else if(msg.type===C.STAND_UP)this.stand(ws,e);
      else if(msg.type===C.SET_PAUSED&&this.owner(ws,e,floor)&&typeof msg.paused==='boolean')this.setPause(ws,floor,msg.paused);
      else if(msg.type===C.START_HAND&&this.missingSaved(floor))this.waitingSaved(ws);
      else if(!floor.table.handle(e.player.clientUid,msg,this.owner(ws,e,floor),e.player))this.publishOne(ws,e);
      return true;
    }
    if(msg.type===C.MAHJONG_SEAT){
      if(floor?.table&&floor.game!=='poker'&&floor.game!=='fogbell'&&!e.ride&&msg.floorId===e.floor){
        if(this.flatTable){
          if(!e.seated&&msg.stand!==true&&this.sitFlat(e)){this.publishFloors();this.publishTable(e.floor);}
        }else if(msg.stand===true)this.stand(ws,e,msg.pauseFirst===true);
        else if(floor.game!=='pool')this.sit(ws,e);
      }
      return true;
    }
    if(msg.type===C.MAHJONG_CONFIG){
      if(floor?.game==='pool'&&msg.start===true){this.configureAndStartPool(ws,e,floor,msg);return true;}
      if(msg.heldPool!==undefined){this.configureHeldPool(ws,e,floor,msg);return true;}
      if(floor?.table&&floor.game!=='poker'&&floor.game!=='fogbell'&&msg.floorId===e.floor&&!e.ride){
        const f=this.floors.get(e.floor);
        if(this.owner(ws,e,f)){
          if(this.missingSaved(f)&&(msg.end===true&&f.game!=='pool'||msg.config!==undefined)){this.waitingSaved(ws);return true;}
          if(msg.end===true){
            if(f.game==='pool'&&!this.authorizePoolTerminal(ws,e,f))return true;
            const canEnd=f.game==='pool'?f.table.phase!=='waiting':f.table.phase==='playing';
            if(!canEnd||msg.roundId!==f.table.roundId||!Number.isSafeInteger(msg.revision)||
               msg.revision<0||msg.revision>f.table.revision||(f.game==='pool'&&msg.revision!==f.table.revision)){
              this.notice(ws,'牌局已变化，请重新确认结束。');return true;
            }
            const seated=this.flatTable||f.game==='pool'?new Set(f.table.seats.filter(Boolean)):
              new Set([...this.members.values()].filter(p=>p.floor===f.id&&p.seated).map(p=>p.player.clientUid));
            f.table.end(seated);
          }else if(typeof msg.paused==='boolean')this.setPause(ws,f,msg.paused);
          else if(f.game==='pool'&&e.poolCue&&msg.config!==undefined){
            this.notice(ws,'持杆时切换玩法，请先确认当前桌球局面。');
          }else if(msg.config!==undefined&&(!msg.config||!f.table.configure(this.practice&&MAHJONG_GAMES.has(f.game)?{...msg.config,ai:3}:msg.config))){
            this.notice(ws,f.game==='pool'?'请先结束对局，且仅留一位持杆者后再切换到单人清台或 AI 对战。':'当前无法应用牌桌设置。规则和时间只能在开局前修改。');
          }
        }else if(msg.end===true)this.notice(ws,'只有房主或本桌桌主可以结束牌局。');
      }
      return true;
    }
    if(msg.type===C.MAHJONG_ACTION||msg.type===C.POOL_ACTION){
      if((msg.type===C.POOL_ACTION)!==(floor?.game==='pool'))return true;
      if(floor?.table&&floor.game!=='poker'&&floor.game!=='fogbell'&&!e.ride&&msg.floorId===e.floor){
        const canManage=this.owner(ws,e,floor);
        if(floor.game==='pool'&&['aim','cue_preview'].includes(msg.action)){
          // A transient cue preview is not a move or a save-worthy table change.
          // Only the current holder can produce one; avoid echoing it to its source.
          if(!e.seated||this.cueHome(e)!==floor)return true;
          const now=Date.now();
          // Allow a quick cancel/re-aim, but don't let alternating packets
          // evade the rate limit for full-table broadcasts.
          const credits=Math.min(3,(e.poolAimCredits??3)+Math.max(0,now-(e.poolAimAt??now))/40);
          if(msg.cancel!==true&&credits<1)return true;
          if(floor.table.act(e.player.clientUid,msg)){
            e.poolAimAt=now;e.poolAimCredits=credits-(msg.cancel===true?0:1);
            for(const [peer,entry] of this.members){
              if(peer!==ws&&entry.floor===floor.id&&!entry.ride)this.publishOne(peer,entry);
            }
          }
        }else if(floor.game==='pool'&&msg.action==='start')this.startPool(ws,e,floor,msg);
        else if(msg.action==='pause'||msg.action==='resume'){
          if(canManage&&(e.seated||this.flatTable||floor.game==='pool'))this.setPause(ws,floor,msg.action==='pause');
        }else if(e.seated&&(msg.action!=='start'||canManage)){
          if(msg.action==='start'&&this.missingSaved(floor)){this.waitingSaved(ws);return true;}
          if(floor.game==='pool' && msg.action==='cue_pickup' &&
              (this.cueHome(e)!==floor || !floor.table.canPickUpCueAt(floor.walk.actors.get(ws)))) {
            this.publishOne(ws,e);
            return true;
          }
          if(!floor.table.act(e.player.clientUid,msg))this.publishOne(ws,e);
        }
      }
      return true;
    }
    if(msg.type===C.FLOOR_DELETE){this.deleteFloor(ws,e,msg);return true;}
    if(msg.type===C.FLOOR_ASSIGN){
      if(e&&msg.floorId===e.floor&&!e.ride&&floor.game==='empty'&&this.owner(ws,e,floor)&&this.installGame(floor,msg.game)){
        this.publishFloors();this.publishTable(e.floor);floor.walk.send();
      }else if(e)this.notice(ws,'只能在本层到站后，为未设置楼层指定一次玩法。');
      return true;
    }
    if(msg.type===C.VOICE_PRESENCE){
      if(e&&msg.floorId===e.floor){
        let changed=false;
        // A connection may announce support once, and downgrade once if its encoder fails.
        if((msg.opus===true&&e.voiceOpus===undefined)||(msg.opus===false&&e.voiceOpus===true)){
          e.voiceOpus=msg.opus;changed=true;
        }
        if(!e.ride&&typeof msg.enabled==='boolean'&&!!e.micOn!==msg.enabled){e.micOn=msg.enabled;changed=true;}
        if(changed)this.publishFloors();
      }
      return true;
    }
    if(msg.type===C.SET_VOICE_SCOPE){
      if(e&&this.host(ws)&&typeof msg.crossFloor==='boolean'&&msg.crossFloor!==this.crossFloor){this.crossFloor=msg.crossFloor;if(this.crossFloor)for(const peer of this.members.values())peer.micOn=false;this.publishFloors();}return true;
    }
    if(msg.type===C.VOICE_FRAME){
      const { audio, codec }=msg;
      if(!e?.micOn||e.ride||e.joining||(msg.floorId!==undefined&&msg.floorId!==e.floor))return true;
      // Charge invalid packets too; do not repeatedly decode hostile base64.
      const now=Date.now();e.tokens=Math.min(12,e.tokens+Math.max(0,now-e.last)*.055);e.last=now;if(e.tokens<1)return true;e.tokens--;
      const crossFloor=this.crossFloor&&msg.crossFloor===true;
      if(codec==='opus'&&(msg.floorId!==e.floor||!this.voiceOpus(e.floor,crossFloor)))return true;
      if(!validVoiceFrame(audio,codec))return true;
      const packet={type:S.VOICE_FRAME,speaker:e.player.clientUid,floor:e.floor,audio,...(codec?{codec}:{})};
      for(const [other,peer] of this.members){
        if(other!==ws&&!peer.joining&&(crossFloor||peer.floor===e.floor)&&other.bufferedAmount<MAX_VOICE_BACKLOG)this.send(other,packet);
      }
      return true;
    }
    return false;
  }
}
module.exports={SocialFloors,GAME_MODULES};
