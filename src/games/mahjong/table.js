'use strict';

const Mahjong = require('@kobalab/majiang-core');
const { RIICHI_CLOCKS } = require('../../shared/protocol');
const checkpoint = require('./checkpoint');

// Drive core's real turn arbitration, furiten and settlement using one
// revision per decision window, instead of its internal UI timers.
const DEFAULT_RULES = { length: 'east', startPoints: 25000, targetPoints: 30000, bust: true };
const MATCH_LENGTHS = { single: 0, east: 1, south: 2 };

function riichiConfig(input, fallback={}){
  if(!input||!Number.isInteger(input.ai)||input.ai<0||input.ai>3||typeof input.red!=='boolean'||typeof input.open!=='boolean')return null;
  const {clock=fallback.clock,length=fallback.length,startPoints=fallback.startPoints,targetPoints=fallback.targetPoints,bust=fallback.bust}=input;
  const validPoints=n=>Number.isInteger(n)&&n>=100&&n<=200000&&n%100===0;
  if(typeof clock!=='string'||!Object.hasOwn(RIICHI_CLOCKS,clock)||typeof length!=='string'||!Object.hasOwn(MATCH_LENGTHS,length)
    ||!validPoints(startPoints)||!validPoints(targetPoints)||targetPoints<startPoints||typeof bust!=='boolean')return null;
  return {ai:input.ai,red:input.red,open:input.open,clock,length,startPoints,targetPoints,bust};
}

class EastMatch extends Mahjong.Game {
  constructor(onEvent, config = {}) {
    const n = config.red === false ? 0 : 1;
    const rules = { ...DEFAULT_RULES, ...config };
    super([], null, Mahjong.rule({
      '場数': Math.max(1, MATCH_LENGTHS[rules.length]), '延長戦方式': 2,
      '配給原点': rules.startPoints, 'トビ終了あり': rules.bust,
      '赤牌': { m:n,p:n,s:n }, 'クイタンあり': config.open !== false
    }), 'HoldLab · 日本麻将');
    this.targetPoints = rules.targetPoints;
    this.single = rules.length === 'single';
    this._sync = true;
    this.onEvent = onEvent;
    this.results = [];
  }
  notify_players() {} // The wall model already tracks indicator changes.
  // The core uses a fixed 30000-point target. Resolve this boundary with
  // our configured threshold while retaining its seat order and dealer rules.
  last() {
    const model = this.model;
    model.lunban = -1;
    if (!this._lianzhuang) {
      model.jushu++;
      model.zhuangfeng += Math.floor(model.jushu / 4);
      model.jushu %= 4;
    }

    const rounds = this._rule['場数'];
    const hand = model.zhuangfeng * 4 + model.jushu;
    let leader = -1;
    for (let i = 0; i < 4; i++) {
      const id = (model.qijia + i) % 4;
      if (model.defen[id] >= this.targetPoints
          && (leader < 0 || model.defen[id] > model.defen[leader])) leader = id;
    }
    const busted = this._rule['トビ終了あり'] && model.defen.some(points => points < 0);
    const finalDealerLeads = hand === this._max_jushu && this._lianzhuang && !this._no_game
      && this._rule['オーラス止めあり'] && leader === model.player_id[0];
    const end = busted || (this.single
      ? this._status === 'hule' || hand >= 12
      : hand >= (rounds + 1) * 4 || finalDealerLeads || (hand > this._max_jushu && leader >= 0));
    if (end) return this.delay(() => this.jieju(), 0);
    if (hand > this._max_jushu) this._max_jushu++;
    this.delay(() => this.qipai(), 0);
  }
  call_players(type, messages) {
    this._status = type;
    this._reply = [{}, {}, {}, {}];
    if (type === 'hule' || type === 'pingju') {
      const { name, l, baojia, fu, fanshu, defen, hupai, fenpei, shoupai, fubaopai, damanguan } = messages[0][type];
      const order=this.model.player_id, delta=Array(4).fill(0);
      fenpei?.forEach((amount,wind)=>{delta[order[wind]]=amount;});
      const result = {name,winner:l==null?null:order[l],from:baojia==null?null:order[baojia],fu,fanshu,defen,yaku:hupai?.map(y=>y.name),delta};
      if (type === 'pingju' && name === '荒牌平局') {
        result.tenpai = order.filter((_,wind)=>!!shoupai?.[wind]);
      }
      if (type === 'hule' && shoupai) {
        const winnerHand = Mahjong.Shoupai.fromString(shoupai);
        const hand = tiles(winnerHand);
        const winTile = winnerHand._zimo?.length === 2 ? hand.pop() : null;
        Object.assign(result, {
          hand, winTile, melds: winnerHand._fulou.slice(), ura: fubaopai ?? [],
          yakuDetails: (hupai ?? []).map(y => ({ name: y.name, fan: y.fanshu })),
          yakuman: damanguan ?? 0
        });
      }
      this.results.push(result);
    }
    if(type==='qipai')this.results=[];
    if(type==='jieju')this.rank=[...messages[0].jieju.rank];
    this.onEvent(type, messages[0]?.[type]);
  }
}

function tiles(hand) {
  if (!hand) return [];
  const list = [];
  for (const suit of 'mpsz') {
    const counts = hand._bingpai[suit];
    for (let n = 1; n < counts.length; n++) {
      for (let i = 0; i < counts[n]; i++) list.push(suit + (n === 5 && suit !== 'z' && i < counts[0] ? 0 : n));
    }
  }
  const p = hand._zimo;
  if (p?.length === 2) list.push(...list.splice(list.indexOf(p), 1));
  return list;
}

function options(game, seat) {
  const type = game._status;
  const { lunban, shoupai } = game.model;
  const actions = [];
  const add = (action, reply, extra = {}) => actions.push({ action, reply, ...extra });
  const draw = type === 'zimo' || type === 'gangzimo';
  if (seat === lunban && (draw || (type === 'fulou' && !game._gang))) {
    if (draw) {
      if (game.allow_hule()) add('tsumo', { hule: '-' });
      if (game.allow_pingju()) add('abort', { daopai: '-' });
      for (const m of game.get_gang_mianzi()) add('kan', { gang: m }, { meld: m });
    }
    const legal = game.get_dapai();
    const ready = (draw && game.allow_lizhi()) || [];
    const hand = tiles(shoupai[seat]);
    hand.forEach((tile, index) => {
      const p = tile + (draw && index === hand.length - 1 ? '_' : '');
      if (legal.includes(p)) add('discard', { dapai: p }, { index });
      if (ready.includes(p)) {
        const waits = Mahjong.Util.tingpai(shoupai[seat].clone().dapai(p)) || [];
        add('riichi', { dapai: p + '*' }, { index, waits });
      }
    });
  } else if (seat !== lunban && (type === 'dapai' || (type === 'gang' && !/^[mpsz]\d{4}$/.test(game._gang)))) {
    if (game.allow_hule(seat)) add('ron', { hule: '-' });
    if (type === 'dapai') {
      for (const [action, melds] of [['chi', game.get_chi_mianzi(seat)], ['pon', game.get_peng_mianzi(seat)], ['kan', game.get_gang_mianzi(seat)]]) {
        for (const meld of melds) add(action, { fulou: meld }, { meld });
      }
    }
    if (actions.length) add('skip', {});
  }
  return actions;
}

function botChoice(hand, choices, wind, roundWind) {
  const instant = choices.find(c => ['ron', 'tsumo', 'riichi'].includes(c.action));
  if (instant) return instant;
  const skip = choices.find(c => c.action === 'skip');
  if (skip) {
    // Only open for a guaranteed yaku and a genuine improvement in shanten.
    const value = m => m[0]==='z' && (+m[1]>=5 || +m[1]===wind+1 || +m[1]===roundWind+1);
    const hasValue = hand._fulou.some(value);
    let best=skip, distance=Mahjong.Util.xiangting(hand);
    for(const c of choices){
      if(!c.meld || !(hasValue || value(c.meld)))continue;
      const called=hand.clone().fulou(c.meld);
      const after=c.action==='kan' ? Mahjong.Util.xiangting(called)
        : Math.min(...called.get_dapai().map(p=>Mahjong.Util.xiangting(called.clone().dapai(p))));
      if(after<distance){distance=after;best=c;}
    }
    return best;
  }
  let best, score = Infinity;
  for (const c of choices.filter(c => c.action === 'discard')) {
    const n = Mahjong.Util.xiangting(hand.clone().dapai(c.reply.dapai));
    if (n < score) { best = c; score = n; }
  }
  return best;
}

class MahjongTable {
  constructor(changed, delay = 420, now = () => performance.now()) {
    this.changed = changed;
    this.delay = delay;
    this.roundId = 0;
    this.revision = 0;
    this.members = new Map();
    this.config = { ai: 3, red: true, open: true, clock: 'standard', ...DEFAULT_RULES };
    this.now = now; this.clocks = new Map();
    this.reset();
  }
  reset() {
    clearTimeout(this.timer);
    this.timer = null;
    this.advanceDeadline = null;
    this.advanceMs = null;
    this.clearClocks();
    this.reserve = Array(4).fill(RIICHI_CLOCKS[this.config.clock].reserve * 1000);
    this.game = null;
    this.cue = null;
    this.handNumber = 1;
    this.phase = 'waiting';
    this.paused = false;
    this.pending = new Map();
    this.seats = Array(4).fill(null);
    this.revision++;
  }
  enter(member, place) {
    if (this.phase === 'playing' || (place != null && this.seats[place])) return false;
    this.members.set(member.clientUid, member);
    if (place == null) this.fill();
    else this.seats[place] = member.clientUid;
    this.changed();
    return true;
  }
  pause(paused) {
    if (this.phase !== 'playing' || this.paused === paused) return false;
    const now=this.now();this.paused=paused;
    for(const [seat,clock] of this.clocks){
      clearTimeout(clock.timer);clock.timer=null;
      if(paused){clock.elapsed+=Math.max(0,now-clock.since);clock.since=null;}
      else {clock.since=now;this.scheduleClock(seat,clock);}
    }
    if(paused)this.advanceMs=this.advanceRemaining();
    clearTimeout(this.timer);this.timer=null;this.advanceDeadline=null;
    this.advanceIfReady();this.changed();return true;
  }
  configure(config) {
    if(this.phase==='playing')return false;
    const next=riichiConfig(config,this.config);if(!next)return false;
    this.config=next;this.changed();return true;
  }
  exportSave(){
    return checkpoint.exportTable(this,'riichi',this.game?checkpoint.saveRiichi(this.game):null);
  }
  restoreSave(data,profiles){
    const state=checkpoint.readTable(data,'riichi',profiles,riichiConfig);
    let game=null;
    if(state.game){
      game=new EastMatch((type,payload)=>this.event(type,payload),state.config);
      checkpoint.restoreRiichi(game,state.game,state.phase);
      checkpoint.validateDecisions(state,game._reply,i=>options(game,game.model.player_id.indexOf(i)));
    }
    checkpoint.installTable(this,state,game);
    return true;
  }
  fill() {
    for (const id of this.members.keys()) {
      const spot = this.seats.indexOf(null);
      if (spot !== -1 && !this.seats.includes(id)) this.seats[spot] = id;
    }
  }
  leave(id) {
    this.members.delete(id);
    const seat = this.seats.indexOf(id);
    if (seat >= 0) this.seats[seat] = null;
    if (!this.members.size) this.reset();
    else if (this.phase === 'playing') {
      if (this.pending.has(seat)) this.answer(seat, botChoice(this.game.model.shoupai[this.windFor(seat)], this.pending.get(seat)));
    }
    this.changed();
  }
  end(keepIds=new Set(this.members.keys())) {
    if(this.phase!=='playing')return false;
    const seats=this.seats.map(uid=>keepIds.has(uid)?uid:null);
    for(const uid of this.members.keys())if(!keepIds.has(uid))this.members.delete(uid);
    this.reset();this.seats=seats;this.changed();return true;
  }
  start() {
    const assigned = this.seats.slice();
    if (assigned.filter(Boolean).length + this.config.ai < 4) return false;
    this.reset();
    this.seats = assigned;
    this.roundId++;
    this.phase = 'playing';
    this.game = new EastMatch((type, payload) => this.event(type, payload), this.config);
    this.game.kaiju(0);
    return true;
  }
  windFor(seat){return this.game?.model?.player_id?.indexOf(seat)??seat;}
  event(type, payload) {
    this.revision++;
    const g = this.game;
    let action;
    if (type === 'dapai' && payload?.p?.endsWith('*')) action = 'riichi';
    if (type === 'fulou' && payload?.m) {
      const meld = payload.m.replace(/0/g, '5').replace(/[+=-]/g, '');
      action = /^[mpsz]\d{4}/.test(meld) ? 'kan' : /^[mpsz]([0-9])\1\1/.test(meld) ? 'pon' : 'chi';
    }
    if (type === 'gang') action = 'kan';
    if (type === 'hule') action = payload?.baojia == null ? 'tsumo' : 'ron';
    if (type === 'pingju') action = 'draw';
    this.cue = action
      ? { id: this.revision, action, seat: g.model.player_id[payload?.l ?? g.model.lunban] ?? -1 }
      : null;
    if (action === 'draw') this.cue.seat = -1;
    this.pending.clear();
    this.clearClocks();
    if (type === 'jieju') {
      this.phase = 'finished';
      this.changed();
      return;
    }
    if(type==='kaiju')return g.next();
    if(type==='qipai'){
      this.handNumber = g.model.zhuangfeng * 4 + g.model.jushu + 1;
      this.reserve.fill(RIICHI_CLOCKS[this.config.clock].reserve*1000);
      return g.next();
    }
    if(type==='hule'||type==='pingju'){
      this.changed();this.advanceIfReady();return;
    }
    for (let seat = 0; seat < 4; seat++) {
      const wind=this.windFor(seat), choices = options(g, wind);
      if (!choices.length) continue;
      if (this.seats[seat]) {
        this.pending.set(seat, choices);
        const base=RIICHI_CLOCKS[this.config.clock].base*1000;
        if(base){const clock={base,elapsed:0,since:this.now(),timer:null};this.clocks.set(seat,clock);this.scheduleClock(seat,clock);}
      }
      else g._reply[seat] = botChoice(g.model.shoupai[wind], choices, wind, g.model.zhuangfeng)?.reply || {};
    }
    this.changed();
    this.advanceIfReady();
  }
  advanceIfReady() {
    if(this.pending.size||this.timer||this.paused||this.phase!=='playing'||!this.game)return;
    const g=this.game;
    const duration=['hule','pingju'].includes(g._status)?Math.min(9600,this.delay*23):g._status==='dapai'?Math.round(this.delay*.35):this.delay;
    this.scheduleAdvance(g,duration);
  }
  advanceRemaining(){
    if(this.timer&&this.advanceDeadline!=null)return Math.max(0,this.advanceDeadline-this.now());
    return this.advanceMs;
  }
  scheduleAdvance(game,duration){
    const wait=this.advanceMs??duration;
    this.advanceMs=null;this.advanceDeadline=this.now()+wait;
    this.timer=setTimeout(()=>{
      this.timer=null;this.advanceDeadline=null;
      if(this.game===game&&!this.paused)game.next();
    },wait);
    this.timer.unref?.();
  }
  elapsed(clock) { return clock.elapsed + (clock.since==null?0:Math.max(0,this.now()-clock.since)); }
  clearClocks() {
    for(const clock of this.clocks.values())clearTimeout(clock.timer);
    this.clocks.clear();
  }
  scheduleClock(seat,clock) {
    const revision=this.revision;
    clock.timer=setTimeout(()=>{
      if(this.paused||revision!==this.revision||this.clocks.get(seat)!==clock)return;
      if(this.elapsed(clock)<clock.base+this.reserve[seat]){this.scheduleClock(seat,clock);return;}
      this.expire(seat);
    },Math.max(1,Math.ceil(clock.base+this.reserve[seat]-this.elapsed(clock))));
    clock.timer.unref?.();
  }
  expire(seat) {
    const choices=this.pending.get(seat)||[];
    const choice=choices.find(c=>c.action==='skip')||choices.find(c=>c.action==='discard'&&c.reply.dapai.endsWith('_'))||choices.find(c=>c.action==='discard');
    if(choice){this.answer(seat,choice);this.changed();}
  }
  answer(seat, choice) {
    const clock=this.clocks.get(seat);
    if(clock){
      this.reserve[seat]=Math.max(0,this.reserve[seat]-Math.max(0,this.elapsed(clock)-clock.base));
      clearTimeout(clock.timer);this.clocks.delete(seat);
    }
    this.game._reply[seat] = choice?.reply || {};
    this.pending.delete(seat);
    this.advanceIfReady();
  }
  act(id, msg) {
    const seat = this.seats.indexOf(id);
    if (this.paused || !this.members.has(id) || msg.roundId !== this.roundId || msg.revision !== this.revision) return false;
    if (msg.action === 'start' && this.phase !== 'playing' && (seat >= 0 || !this.seats.some(Boolean))) {
      return this.start();
    }
    const choice = this.pending.get(seat)?.find(c => c.action === msg.action && c.index === msg.index && c.meld === msg.meld);
    if (!choice) return false;
    const clock=this.clocks.get(seat);
    if(clock&&this.elapsed(clock)>=clock.base+this.reserve[seat]){this.expire(seat);return false;}
    this.answer(seat, choice);
    this.changed();
    return true;
  }
  view(id) {
    const selfSeat = id == null ? -1 : this.seats.indexOf(id);
    const m = this.game?.model, ownWind=this.windFor(selfSeat);
    const settling=['hule','pingju'].includes(this.game?._status);
    const hand = selfSeat < 0 || this.phase !== 'playing' || settling ? [] : tiles(m?.shoupai[ownWind]);
    const choices = this.paused ? [] : this.pending.get(selfSeat) || [];
    let waits=[];
    if(hand.length){
      const own=m.shoupai[ownWind], drawn=own._zimo;
      // For a draw show the tiles the player was waiting on before drawing.
      // After a call, no thirteen-tile state exists until a discard is made.
      const ready=drawn?.length===2?own.clone().dapai(drawn+'_'):drawn?null:own;
      if(ready&&Mahjong.Util.xiangting(ready)===0)waits=Mahjong.Util.tingpai(ready)||[];
    }
    const timing=this.clocks.get(selfSeat);
    const elapsed=timing?this.elapsed(timing):0;
    const clock=timing?{baseMs:Math.max(0,timing.base-elapsed),reserveMs:Math.max(0,this.reserve[selfSeat]-Math.max(0,elapsed-timing.base))}:null;
    return {
      type: 'mahjong_state', phase: this.phase, paused: this.paused, config: { ...this.config }, roundId: this.roundId, revision: this.revision,
      handNumber:this.handNumber,honba:m?.changbang??0,riichiSticks:this.phase==='finished'?0:m?.lizhibang??0,
      ranking:this.game?.rank??null,settling,
      selfSeat, turn: m?.player_id[m.lunban] ?? -1, remaining: m?.shan?.paishu ?? 70, dora: m?.shan?.baopai ?? [],
      hand, waits, clock,
      drawn: selfSeat >= 0 && m?.shoupai[ownWind]?._zimo?.length === 2,
      choices: choices.map(({ reply, ...choice }) => choice),
      result: this.game?.results.slice() || [], cue: this.cue,
      lastDiscard:this.game?._status==='dapai'?{seat:m.player_id[m.lunban],slot:m.he[m.lunban]._pai.length-1}:null,
      seats: this.seats.map((uid,i)=>{
        const wind=this.windFor(i), pai=m?.shoupai[wind], river=m?.he[wind]?._pai??[];
        return {uid,wind,name:this.members.get(uid)?.nickname||(m?`AI · ${'东南西北'[wind]}`:'空位'),bot:!uid&&!!m,
          avatar:this.members.get(uid)?.avatar||(m&&!uid?['bear','fox','rabbit','shiba'][i]:null),
          points:(m?.defen[i]??this.config.startPoints)+(settling?(this.game?._fenpei?.[wind]??0):0),count:tiles(pai).length,
          river:river.filter(p=>!/[+=-]$/.test(p)),riverSlots:river.map(p=>/[+=-]$/.test(p)?null:p),melds:pai?._fulou.slice()??[],riichi:!!pai?.lizhi};
      })
    };
  }
}
module.exports = { MahjongTable, EastMatch, tiles, options, botChoice };
