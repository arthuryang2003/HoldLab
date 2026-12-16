'use strict';

const { randomInt } = require('node:crypto');
const { Shoupai, Util } = require('@kobalab/majiang-core');
const { MahjongTable, tiles } = require('../mahjong/table');
const { RIICHI_CLOCKS } = require('../../shared/protocol');
const checkpoint = require('../mahjong/checkpoint');

const winds = ['东', '南', '西', '北'];
const avatars = ['bear', 'fox', 'rabbit', 'shiba'];
const initialScore = 100;
const tileKinds = [...'mpsz'].flatMap(suit =>
  Array.from({length: suit === 'z' ? 7 : 9}, (_, i) => suit + (i + 1)));
const flowerTiles = Array.from({length: 8}, (_, i) => 'f' + (i + 1));
const distance = (a, b) => (a - b + 4) % 4;
const ownTurn = stage => stage === 'draw' || stage === 'called';

function createWall(pick = randomInt) {
  const wall = [...tileKinds.flatMap(tile => Array(4).fill(tile)), ...flowerTiles];
  for (let i = wall.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}
function isFlower(tile) {
  return flowerTiles.includes(tile);
}
function getTriplets(hand) {
  const groups = [...hand._fulou];
  for (const suit of 'mpsz') {
    hand._bingpai[suit].forEach((count, n) => {
      if (n && count >= 3) groups.push(suit + String(n).repeat(3));
    });
  }
  return groups.filter(isTriplet);
}
function isTriplet(meld) {
  return /^.([1-9])\1\1/.test(meld.replace(/[+=-]/g, ''));
}
function allTriplets(hand) {
  if (!hand._fulou.every(isTriplet)) return false;
  let pairs = 0;
  for (const suit of 'mpsz') {
    for (const count of hand._bingpai[suit].slice(1)) {
      if (count === 2) pairs++;
      else if (count && count !== 3) return false;
    }
  }
  return pairs === 1;
}
function handTraits(hand) {
  const suits = new Set([
    ...tiles(hand).map(tile => tile[0]), ...hand._fulou.map(meld => meld[0])
  ]);
  const honors = suits.delete('z');
  return { honorsOnly: honors && suits.size === 0,
    mixed: honors && suits.size === 1, pure: !honors && suits.size === 1,
    triplets: allTriplets(hand), standard: Util.xiangting_yiban(hand) === -1 };
}
function scoreHand(hand, playerFlowers, variant, extra = {}) {
  const traits = handTraits(hand);
  const {honorsOnly, mixed, pure, triplets, standard} = traits;
  const qiao = variant === 'qiao';
  const shapeAllowed = standard || (!qiao && honorsOnly);
  if (!extra.fullFlowers && !shapeAllowed) return null;

  const singleWait = hand._fulou.length === 4;
  const bigHand = pure || mixed || triplets || honorsOnly || extra.replacement || singleWait || extra.first;
  if (!qiao && !bigHand && !extra.fullFlowers) return null;
  const closed = hand._fulou.every(meld => !/[+=-]/.test(meld));
  const groups = getTriplets(hand);
  let flowers = playerFlowers.filter(isFlower).length;
  for (const meld of groups) {
    const count = (meld.match(/\d/g) || []).length;
    const quad = count === 4;
    const honor = meld[0] === 'z';
    const honorFlowers = honor ? (+meld[1] >= 5 ? 2 : 1) : 0;
    flowers += honorFlowers + (quad ? (/[+=-]/.test(meld) ? 1 : 2) : 0);
  }
  if (qiao && extra.discard && flowers === 0) return null;
  const limit = qiao ? 20 : 10;
  let fixed = 0;
  let doubles = 0;
  const details = [{name: '底花', fan: (qiao ? 1 : 2) + ' 花'}, {name: '花数', fan: flowers + ' 花'}];
  const add = (name, units = 0) => {
    details.push({name, fan: units ? units + ' 勒' : '1 番'});
    if (units) fixed = Math.max(fixed, units);
    else doubles++;
  };
  if (extra.fullFlowers) add('八花齐', 2);
  if (extra.first) add(extra.first, 2);
  if (honorsOnly) add(triplets ? '字碰' : '乱风向', triplets ? 4 : 2);
  if (pure) add(triplets ? '清碰' : '清一色', triplets || (!qiao && closed) ? 2 : 1);
  if (mixed) add(triplets ? '混碰' : '混一色', !qiao && triplets ? 1 : 0);
  if (triplets && !honorsOnly && !pure && !(mixed && !qiao)) add('碰碰胡');
  if (closed) add('门前清');
  if (singleWait) add('大吊车');
  if (extra.replacement) add('杠开');
  if (extra.last && !extra.discard) add('海底捞月');
  if (extra.huang) {
    details.push({name: '黄翻', fan: extra.huang + ' 番'});
    doubles += extra.huang;
  }
  return { unit: fixed ? fixed * limit : Math.min(limit, (flowers + (qiao ? 1 : 2)) * 2 ** doubles),
    details };
}
function shapeDistance(hand, variant) {
  if (variant === 'qiao') return Util.xiangting_yiban(hand);
  // Prefer progress towards a single suit with honors or an all-triplet hand.
  const openedSuits = new Set(hand._fulou.map(meld => meld[0]).filter(suit => suit !== 'z'));
  let best = 9;
  for (const suit of 'mps') {
    if ([...openedSuits].some(opened => opened !== suit)) continue;
    const target = hand.clone();
    for (const other of 'mps') {
      if (other !== suit) target._bingpai[other].fill(0);
    }
    best = Math.min(best, Util.xiangting_yiban(target));
  }
  if (hand._fulou.every(isTriplet)) {
    const groups = hand._fulou.length;
    let triples = 0;
    let pairs = 0;
    for (const suit of 'mpsz') {
      for (const count of hand._bingpai[suit].slice(1)) {
        if (count >= 3) triples++;
        else if (count === 2) pairs++;
      }
    }
    const open = Math.max(0, 4 - groups - triples);
    best = Math.min(best, 2 * open - Math.min(pairs, open + 1));
  }
  return best;
}

function shanghaiConfig(input,fallback={}){
  if(!input)return null;
  const {variant=fallback.variant,ai=fallback.ai,clock=fallback.clock}=input;
  if(!['qiao','qing'].includes(variant)||!Number.isInteger(ai)||ai<0||ai>3||typeof clock!=='string'||!Object.hasOwn(RIICHI_CLOCKS,clock))return null;
  return {variant,ai,clock};
}

function saveShanghai(game){
  return {
    stage:game.stage,wall:game.wall.slice(),hands:game.hands.map(checkpoint.saveHand),flowers:checkpoint.copy(game.flowers),
    rivers:checkpoint.copy(game.rivers),knock:game.knock.slice(),lockedWin:game.lockedWin.slice(),passed:game.passed.slice(),
    points:game.points.slice(),results:checkpoint.copy(game.results),turn:game.turn,dealer:game.dealer,huang:game.huang,
    discard:game.discard?{...game.discard}:null,replacement:game.replacement,pendingKan:game.pendingKan?{...game.pendingKan}:null,
    draws:game.draws.slice(),interrupted:game.interrupted,bots:game.bots.slice(),calls:checkpoint.copy(game.calls),
    reply:checkpoint.copy(game._reply),ranking:game.ranking?.slice()??null
  };
}
function readShanghai(data,phase){
  const c=checkpoint,g=c.record(data,'上海牌局');
  const wallTile=(p,label)=>{c.check(tileKinds.includes(p)||flowerTiles.includes(p),label);return p;};
  const flower=(p,label)=>{c.check(flowerTiles.includes(p),label);return p;};
  const stage=c.enumValue(g.stage,phase==='finished'?['settling']:['draw','called','claim','rob','settling'],'上海动作窗口');
  const result={
    stage,wall:c.list(g.wall,'上海牌墙',{max:144}).map(p=>wallTile(p,'上海牌墙')),
    hands:c.four(g.hands,'上海手牌',c.readHand),flowers:c.four(g.flowers,'上海花牌',v=>c.list(v,'上海花牌',{max:8}).map(p=>flower(p,'上海花牌'))),
    rivers:c.four(g.rivers,'上海牌河',v=>c.list(v,'上海牌河',{max:144}).map(p=>c.nullable(p,c.discard,'上海牌河'))),
    knock:c.four(g.knock,'敲牌',c.boolean),lockedWin:c.four(g.lockedWin,'锁手',c.boolean),passed:c.four(g.passed,'过胡',c.boolean),
    points:c.numericFour(g.points,'上海点数'),results:c.readResults(g.results),turn:c.seat(g.turn,'行动座位'),dealer:c.seat(g.dealer,'庄家'),huang:c.int(g.huang,'黄翻'),
    replacement:c.boolean(g.replacement,'补牌'),draws:c.four(g.draws,'摸牌计数',c.int),interrupted:c.boolean(g.interrupted,'起手状态'),
    bots:c.four(g.bots,'电脑座位',c.boolean),calls:c.four(g.calls,'包三口',v=>c.four(v,'包三口',c.int)),
    _reply:c.four(g.reply,'已提交动作',v=>c.readReply(v,'shanghai'))
  };
  result.discard=g.discard===null?null:(()=>{
    const p=c.record(g.discard,'上家弃牌');
    const seat=c.seat(p.seat,'弃牌座位'),slot=c.int(p.slot,'弃牌位置',0,result.rivers[seat].length-1);
    return {seat,slot,tile:c.tile(p.tile,'弃牌')};
  })();
  result.pendingKan=g.pendingKan===null?null:(()=>{
    const p=c.record(g.pendingKan,'待抢杠'),meld=c.meld(p.meld,'待抢杠'),tile=c.tile(p.tile,'抢杠牌');
    c.check(/[+=-]\d$/.test(meld)&&meld[0]+meld.at(-1)===tile,'待抢杠');return {meld,tile};
  })();
  if(stage==='claim')c.check(result.discard&&result.turn===result.discard.seat
    &&result.rivers[result.turn][result.discard.slot]?.slice(0,2)===result.discard.tile,'响应弃牌');
  if(stage==='rob')c.check(result.pendingKan,'待抢杠');
  if(phase==='finished')result.ranking=c.ranking(g.ranking,'上海名次');else c.check(g.ranking===null,'未完赛名次');
  return result;
}

class ShanghaiTable extends MahjongTable {
  constructor(changed, delay, now, makeWall = createWall) {
    super(changed, delay, now);
    this.config = {variant: 'qiao', ai: 3, clock: 'standard'};
    this.makeWall = makeWall;
  }
  reset() {
    super.reset();
    this.huang = 0;
    this.nextDealer = 0;
  }
  configure(config) {
    if(this.phase==='playing')return false;
    const next=shanghaiConfig(config,this.config);if(!next)return false;
    if(next.variant!==this.config.variant){this.huang=0;this.nextDealer=0;}
    this.config=next;this.changed();return true;
  }
  exportSave(){
    return {...checkpoint.exportTable(this,'shanghai',this.game?saveShanghai(this.game):null),
      huang:this.huang,nextDealer:this.nextDealer};
  }
  restoreSave(data,profiles){
    const state=checkpoint.readTable(data,'shanghai',profiles,shanghaiConfig);
    const huang=checkpoint.int(data.huang,'黄翻'),nextDealer=checkpoint.seat(data.nextDealer,'下局庄家');
    let game=null;
    if(state.game){
      game=readShanghai(state.game,state.phase);
      // Validate private candidates against the restored hand without mutating
      // the current table or starting any timers.
      const probe=new ShanghaiTable(()=>{},this.delay,this.now,this.makeWall);
      probe.config=state.config;probe.game=game;
      checkpoint.validateDecisions(state,game._reply,i=>probe.options(i));
      game.next=()=>this.advance(game);
    }
    checkpoint.installTable(this,state,game);
    this.huang=huang;this.nextDealer=nextDealer;
    return true;
  }
  leave(id) {
    this.members.delete(id);
    const seat = this.seats.indexOf(id);
    if (seat >= 0) this.seats[seat] = null;
    if (!this.members.size) this.reset();
    else if (this.phase === 'playing' && this.pending.has(seat)) {
      this.answer(seat, this.bot(seat, this.pending.get(seat)));
    }
    this.changed();
  }
  start() {
    const seats = this.seats.slice();
    if (seats.filter(Boolean).length + this.config.ai < 4) return false;
    const {huang, nextDealer} = this;
    this.reset();
    this.huang = huang;
    this.nextDealer = nextDealer;
    this.seats = seats;
    this.roundId++;
    this.phase = 'playing';
    const game = this.game = {
      wall: this.makeWall().slice(), hands: [], flowers: Array.from({length: 4}, () => []),
      rivers: Array.from({length: 4}, () => []), knock: Array(4).fill(false),
      lockedWin: Array(4).fill(false), passed: Array(4).fill(false),
      points: Array(4).fill(initialScore), results: [], turn: nextDealer, dealer: nextDealer, huang,
      discard: null, replacement: false, pendingKan: null,
      draws: Array(4).fill(0), interrupted: false, bots: seats.map(uid => !uid),
      calls: Array.from({length: 4}, () => Array(4).fill(0)),
      next: () => this.advance(game)
    };
    this.deal();
    return true;
  }
  deal() {
    const game = this.game;
    const dealt = Array.from({length: 4}, () => []);
    const order = [0, 1, 2, 3].map(offset => (game.dealer + offset) % 4);
    // Finish dealing from the head before anyone exposes flowers or draws from the tail.
    for (const size of [4, 4, 4, 1]) {
      for (const seat of order) dealt[seat].push(...game.wall.splice(0, size));
    }
    const exposed = dealt.map(hand => hand.filter(isFlower));
    const concealed = dealt.map(hand => hand.filter(tile => !isFlower(tile)));
    game.hands = concealed.map(hand => new Shoupai(hand));
    for (const seat of order) {
      game.flowers[seat].push(...exposed[seat]);
      if (this.hasFlowers(game.flowers[seat])) {
        return this.finishWinners([seat], null, null, {fullFlowers: true});
      }
      for (let i = 0; i < exposed[seat].length; i++) {
        const tile = this.take(seat, true);
        if (this.hasFlowers(game.flowers[seat])) {
          return this.finishWinners([seat], null, null, {fullFlowers: true});
        }
        if (!tile) return this.finishDraw();
        // An opening replacement fills a concealed slot; it is not a turn draw.
        concealed[seat].push(tile);
        game.hands[seat] = new Shoupai(concealed[seat]);
      }
      if (dealt[seat].length < 13) return this.finishDraw();
    }
    return this.draw(game.dealer);
  }
  take(seat, replacement = false) {
    const game = this.game;
    while (game.wall.length) {
      const tile = replacement ? game.wall.pop() : game.wall.shift();
      if (!isFlower(tile)) return tile;
      game.flowers[seat].push(tile);
      // Eight Flowers wins immediately, even if the eighth was the wall's last tile.
      if (this.hasFlowers(game.flowers[seat])) return null;
      replacement = true;
    }
    return null;
  }
  hasFlowers(flowers) {
    return flowerTiles.every(tile => flowers.includes(tile));
  }
  draw(seat, supplement = false, cue = null) {
    const game = this.game;
    game.turn = seat;
    game.passed[seat] = false;
    game.draws[seat]++;
    const count = game.flowers[seat].length;
    const tile = this.take(seat, supplement);
    game.replacement = supplement || game.flowers[seat].length > count;
    if (this.hasFlowers(game.flowers[seat])) return this.finishWinners([seat], null, null, {fullFlowers: true});
    if (!tile) return this.finishDraw();
    game.hands[seat].zimo(tile);
    this.openWindow('draw', cue);
  }
  drawDetails(seat) {
    const game = this.game;
    const first = game.interrupted || game.draws[seat] !== 1 ? null :
      seat === game.dealer ? '天胡' : '地胡';
    return {first, replacement: game.replacement, last: !game.wall.length};
  }
  checkWin(seat, tile, extra = {}) {
    const game = this.game;
    if (game.lockedWin[seat] || (tile && game.passed[seat])) return null;
    if (this.config.variant === 'qiao' && !game.knock[seat] && !extra.first) return null;
    const hand = game.hands[seat];
    if (!tile) return scoreHand(hand, game.flowers[seat], this.config.variant, extra);
    return scoreHand(hand.clone().zimo(tile), game.flowers[seat], this.config.variant, {...extra, discard: true});
  }
  waitsAfter(hand, discard, locked = false) {
    const ready = discard ? hand.clone().dapai(discard) : hand;
    return tileKinds.filter(tile => {
      if (ready._bingpai[tile[0]][+tile[1]] >= 4) return false;
      const won = ready.clone().zimo(tile);
      return this.config.variant === 'qiao'
        ? Util.xiangting_yiban(won) === -1
        : Boolean(scoreHand(won, [], 'qing', {replacement: locked}));
    });
  }
  options(seat) {
    const game = this.game;
    const hand = game.hands[seat];
    const choices = [];
    const add = (action, data = {}) => choices.push({action, ...data, reply: {action, ...data}});
    if (ownTurn(game.stage) && seat === game.turn) {
      const drawn = game.stage === 'draw';
      const qiao = this.config.variant === 'qiao';
      const before = game.knock[seat] && drawn ? this.waitsAfter(hand, hand._zimo + '_').join() : null;
      if (drawn && this.checkWin(seat, null, this.drawDetails(seat))) add('tsumo');
      if (drawn && game.wall.length) {
        for (const meld of hand.get_gang_mianzi()) {
          if (before != null) {
            if (meld.slice(0, 1) + meld.slice(-1) !== hand._zimo) continue;
            if (this.waitsAfter(hand.clone().gang(meld)).join() !== before) continue;
          }
          add('kan', {meld});
        }
      }
      const legal = hand.get_dapai();
      const cards = tiles(hand);
      for (const [index, tile] of cards.entries()) {
        const discard = tile + (drawn && index === cards.length - 1 ? '_' : '');
        if (!legal.includes(discard) || (game.knock[seat] && !discard.endsWith('_'))) continue;
        add('discard', {index, dapai: discard});
        if (qiao && !game.knock[seat] && game.wall.length) {
          const waits = this.waitsAfter(hand, discard);
          if (waits.length) add('riichi', {index, dapai: discard, waits});
        }
      }
    } else if (seat !== game.turn && ['claim', 'rob'].includes(game.stage)) {
      const tile = game.stage === 'rob' ? game.pendingKan.tile : game.discard.tile;
      if (this.checkWin(seat, tile)) add('ron');
      if (game.stage === 'claim' && !game.knock[seat] && game.wall.length) {
        const marked = tile + ['','-','=','+'][distance(seat,game.turn)];
        for (const [action, choices] of [
          ['pon', hand.get_peng_mianzi(marked)], ['kan', hand.get_gang_mianzi(marked)],
          ['chi', hand.get_chi_mianzi(marked)]
        ]) for (const meld of choices) add(action, {meld});
      }
      if (choices.length) add('skip');
    }
    return choices;
  }
  bot(seat, options) {
    const hand = this.game.hands[seat];
    const win = options.find(c => c.action === 'ron' || c.action === 'tsumo');
    if (win) return win;
    const skip = options.find(c => c.action === 'skip');
    const variant = this.config.variant;
    const rank = candidate => shapeDistance(candidate, variant);
    if (skip) {
      let best = skip;
      let bestDistance = rank(hand);
      for (const choice of options) {
        if (!choice.meld) continue;
        const after = hand.clone().fulou(choice.meld);
        const d = choice.action === 'kan' ? rank(after) :
          Math.min(...after.get_dapai().map(p => rank(after.clone().dapai(p))));
        if (d < bestDistance) {
          best = choice;
          bestDistance = d;
        }
      }
      return best;
    }
    const knock = options.find(c => c.action === 'riichi');
    if (knock) return knock;
    const kan = options.find(c => c.action === 'kan');
    if (kan) return kan;
    let best, bestDistance = Infinity;
    for (const choice of options) {
      if (choice.action !== 'discard') continue;
      const after = hand.clone().dapai(choice.dapai);
      const d = rank(after);
      if (d < bestDistance) {
        best = choice;
        bestDistance = d;
      }
    }
    return best;
  }
  openWindow(stage, cue = null) {
    const game = this.game;
    game.stage = stage;
    this.revision++;
    this.cue = cue ? {id: this.revision, ...cue} : null;
    this.pending.clear();
    this.clearClocks();
    game._reply = Array.from({length: 4}, () => ({}));
    if (stage !== 'settling') {
      for (let seat = 0; seat < 4; seat++) {
        const options = this.options(seat);
        if (!options.length) continue;
        if (!this.seats[seat]) game._reply[seat] = this.bot(seat, options)?.reply || {};
        else {
          this.pending.set(seat, options);
          const base = RIICHI_CLOCKS[this.config.clock].base * 1000;
          if (base) {
            const clock = {base, elapsed: 0, since: this.now(), timer: null};
            this.clocks.set(seat, clock);
            this.scheduleClock(seat, clock);
          }
        }
      }
    }
    this.changed();
    this.advanceIfReady();
  }
  advanceIfReady() {
    if (this.pending.size || this.timer || this.paused || this.phase !== 'playing' || !this.game) return;
    const game = this.game;
    const wait = game.stage === 'settling' ? Math.min(9600, this.delay * 23)
      : this.delay;
    this.scheduleAdvance(game,wait);
  }
  applyDiscard(reply) {
    const game = this.game, seat = game.turn;
    const hand = game.hands[seat];
    hand.dapai(reply.dapai);
    const knock = reply.action === 'riichi';
    if (knock) game.knock[seat] = true;
    const river = game.rivers[seat], tile = reply.dapai.slice(0, 2);
    game.discard = {tile, seat, slot: river.length};
    river.push(tile + (knock ? '*' : ''));
    this.openWindow('claim', knock ? {action: 'riichi', seat} : null);
  }
  markPass(seat) {
    const game = this.game;
    if (!this.options(seat).some(choice => choice.action === 'ron')) return;
    game.passed[seat] = true;
    if (game.knock[seat]) game.lockedWin[seat] = true;
  }
  advance(game) {
    if (game.stage === 'settling') {
      this.phase = 'finished';
      this.cue = null;
      const winners = game.results.filter(r=>r.winner != null);
      this.huang = winners.length ? 0 : game.huang + 1;
      this.nextDealer = winners.length && !winners.some(r=>r.winner === game.dealer)
        ? (game.dealer + 1) % 4 : game.dealer;
      const order = [0,1,2,3].sort((a, b) => game.points[b] - game.points[a] ||
        distance(a, game.dealer) - distance(b, game.dealer));
      game.ranking = game.points.map((_, i) => order.indexOf(i) + 1);
      this.revision++;
      this.changed();
      return;
    }
    const turn = game.turn;
    const replies = game._reply;
    if (ownTurn(game.stage)) {
      const reply = replies[turn];
      if (reply.action === 'tsumo') return this.finishWinners([turn], null, null, this.drawDetails(turn));
      if (reply.action === 'kan') {
        game.interrupted = true;
        if (/[+=-]\d$/.test(reply.meld)) {
          game.pendingKan = {meld: reply.meld, tile: reply.meld[0] + reply.meld.at(-1)};
          return this.openWindow('rob');
        }
        game.hands[turn].gang(reply.meld);
        return this.draw(turn, true, {action: 'kan', seat: turn});
      }
      if (reply.action) {
        if (game.knock[turn] && this.options(turn).some(choice => choice.action === 'tsumo')) {
          game.lockedWin[turn] = true;
        }
        return this.applyDiscard(reply);
      }
      return this.finishDraw();
    }
    const order = [1,2,3].map(offset => (turn + offset) % 4);
    const winners = order.filter(seat => replies[seat].action === 'ron');
    if (winners.length) return this.finishWinners(winners, turn,
      game.stage === 'rob' ? game.pendingKan.tile : game.discard.tile, {rob: game.stage === 'rob'});
    for (const seat of order) this.markPass(seat);
    if (game.stage === 'rob') {
      game.hands[turn].gang(game.pendingKan.meld);
      game.pendingKan = null;
      return this.draw(turn, true, {action: 'kan', seat: turn});
    }
    const caller = order.find(seat => ['kan','pon'].includes(replies[seat].action)) ??
      order.find(seat => replies[seat].action === 'chi');
    if (caller == null) return this.draw((turn + 1) % 4);
    const {action, meld} = replies[caller];
    game.rivers[turn][game.discard.slot] = null;
    game.calls[caller][turn]++;
    game.interrupted = true;
    game.turn = caller;
    game.hands[caller].fulou(meld);
    if (action === 'kan') return this.draw(caller, true, {action, seat: caller});
    this.openWindow('called', {action, seat: caller});
  }
  finishWinners(winners, from, tile, extra) {
    const game = this.game;
    for (const winner of winners) {
      const hand = game.hands[winner].clone();
      if (tile) hand.zimo(tile);
      const {unit, details} = scoreHand(hand, game.flowers[winner], this.config.variant,
        {...extra, discard: from != null, huang: game.huang});
      const delta = Array(4).fill(0);
      const liable = [0,1,2,3].filter(seat =>
        game.calls[winner][seat] >= 3 || game.calls[seat][winner] >= 3);
      if (from == null) {
        for (let seat = 0; seat < 4; seat++) {
          if (seat !== winner) delta[seat] = -unit * (liable.includes(seat) ? 3 : 1);
        }
      } else if (extra.rob) {
        delta[from] = -3 * unit;
        details.push({name: '抢杠胡', fan: '三份'});
      } else {
        delta[from] = -unit;
        for (const seat of liable) {
          if (seat !== from) delta[game.knock[from] ? seat : from] -= unit;
        }
      }
      if (liable.length && !extra.rob) details.push({name: '包三口', fan: ''});
      delta[winner] = -delta.reduce((sum, amount) => sum + amount, 0);
      game.points = game.points.map((points, i) => points + delta[i]);
      // Winning by flowers does not reveal a separate concealed hand.
      const concealed = extra.fullFlowers ? [] : tiles(hand);
      const winTile = !extra.fullFlowers && hand._zimo?.length === 2 ? concealed.pop() : null;
      game.results.push({winner, from, defen: delta[winner], unit, delta,
        hand: concealed, winTile, melds: hand._fulou.slice(), ura: [], yakuDetails: details,
        yaku: details.map(row => row.name)});
    }
    this.openWindow('settling', {action: from == null ? 'tsumo' : 'ron', seat: winners.at(-1)});
  }
  finishDraw() {
    this.game.results = [{name: '荒庄', winner: null, from: null, delta: Array(4).fill(0)}];
    this.openWindow('settling', {action: 'draw', seat: -1});
  }
  view(id) {
    const game = this.game;
    const selfSeat = id == null ? -1 : this.seats.indexOf(id);
    const own = game?.hands[selfSeat];
    const settling = game?.stage === 'settling' && this.phase === 'playing';
    const playing = this.phase === 'playing' && !settling;
    const timing = this.clocks.get(selfSeat);
    const elapsed = timing ? this.elapsed(timing) : 0;
    const clock = timing ? {baseMs: Math.max(0, timing.base - elapsed),
      reserveMs: Math.max(0, this.reserve[selfSeat] - Math.max(0, elapsed - timing.base))} : null;
    const choices = this.paused ? [] : this.pending.get(selfSeat) || [];
    const dealer = game?.dealer ?? this.nextDealer;
    const drawn = playing && own?._zimo?.length === 2;
    const waits = playing && own && game.knock[selfSeat]
      ? this.waitsAfter(own, drawn ? own._zimo + '_' : null) : [];
    return {
      type: 'mahjong_state', game: 'shanghai', phase: this.phase, paused: this.paused,
      config: {...this.config}, roundId: this.roundId, revision: this.revision,
      handNumber: 1, honba: game?.huang ?? this.huang, huang: game?.huang ?? this.huang, riichiSticks: 0, ranking: game?.ranking ?? null, settling,
      selfSeat, turn: playing ? game.turn : -1, remaining: game?.wall.length ?? 91, dora: [],
      hand: playing && own ? tiles(own) : [], waits, clock, drawn,
      choices: choices.map(({action, index, meld, waits}) => ({action,index,meld,waits})),
      result: game?.results.slice() || [], cue: this.cue,
      lastDiscard: game?.stage === 'claim' ? {seat: game.discard.seat, slot: game.discard.slot} : null,
      seats: this.seats.map((uid, seat) => {
        const member = this.members.get(uid), hand = game?.hands[seat], wind = distance(seat, dealer);
        const river = game?.rivers[seat] ?? [];
        const bot = !uid && Boolean(game?.bots[seat]);
        return {uid, wind, name: member?.nickname ?? (bot ? 'AI · ' + winds[wind] : '空位'),
          bot, avatar: member?.avatar ?? (uid || bot ? avatars[seat] : null),
          points: game?.points[seat] ?? initialScore, count: uid || bot ? tiles(hand).length : 0,
          river: river.filter(Boolean), riverSlots: river.slice(), melds: hand?._fulou.slice() || [],
          riichi: Boolean(game?.knock[seat]), flowers: game?.flowers[seat].slice() || []};
      })
    };
  }
}

module.exports = { ShanghaiTable, createWall, scoreHand };
