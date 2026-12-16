'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Shoupai } = require('@kobalab/majiang-core');
const { ShanghaiTable, createWall, scoreHand } = require('../src/games/shanghai/table');

function seededWall(seed = 15072026) {
  return createWall(max => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  });
}

// A full legal wall, with controlled deal positions, head draws, and tail supplements.
function fixedWall({deal = {}, draws = [], tail = [], keepHidden = []} = {}) {
  const deck = seededWall();
  for (const tile of [...Object.values(deal), ...draws, ...tail]) {
    const index = deck.indexOf(tile);
    assert.notEqual(index, -1, tile);
    deck.splice(index, 1);
  }
  const opening = Array.from({length: 52}, (_, index) => {
    if (Object.hasOwn(deal, index)) return deal[index];
    const next = deck.findIndex(tile => !tile.startsWith('f') && !keepHidden.includes(tile));
    assert.notEqual(next, -1);
    return deck.splice(next, 1)[0];
  });
  return [...opening, ...draws, ...deck, ...[...tail].reverse()];
}

function table(t, variant, wall, {dealer = 0, peer = false} = {}) {
  let now = 0;
  const game = new ShanghaiTable(() => {}, 100000, () => now, () => wall || seededWall());
  game.configure({variant});
  game.enter({clientUid: 'east', nickname: '东'}, 0);
  if (peer) game.enter({clientUid: 'peer', nickname: '牌友'}, 1);
  game.nextDealer = dealer;
  t.after(() => game.reset());
  assert.equal(game.start(), true);
  const next = () => {
    clearTimeout(game.timer);
    game.timer = null;
    game.game.next();
  };
  const view = () => game.view('east');
  const act = (action, form = {}) => game.act('east', {
    action, roundId: game.roundId, revision: game.revision, ...form
  });
  return {game, view, act, next, elapsed: (ms) => { now += ms; }};
}

test('Shanghai wall has 136 ordinary tiles and eight unique flower tiles in both variants', t => {
  const deck = seededWall();
  const counts = Object.create(null);
  for (const tile of deck) counts[tile] = (counts[tile] || 0) + 1;
  assert.equal(deck.length, 144);
  assert.equal(Object.keys(counts).length, 42);
  for (const suit of 'mpsz') {
    for (let rank = 1; rank <= (suit === 'z' ? 7 : 9); rank++) assert.equal(counts[suit+rank], 4);
  }
  for (let rank = 1; rank <= 8; rank++) assert.equal(counts['f'+rank], 1);
  const stack = fixedWall({deal:{0:'z5',1:'z6',2:'z7',3:'f1'}, draws:['s9'], tail:['p5']});
  for (const variant of ['qiao','qing']) {
    const {view} = table(t, variant, stack);
    const state = view();
    assert.equal(state.hand.length, 14);
    for (const tile of ['z5','z6','z7','p5']) assert.ok(state.hand.includes(tile), tile);
    assert.deepEqual(state.seats[0].flowers, ['f1']);
    assert.ok(!state.hand.some(tile => tile.startsWith('f')));
  }
});

test('opening deal is complete before dealer-order tail supplements, then normal draws resume at the head', t => {
  const stack = fixedWall({deal:{0:'f2',4:'f3',8:'f6',12:'f7'}, draws:['m9'],
    tail:['f4','p1','p2','p3','p4']});
  const {game, view} = table(t, 'qiao', stack, {dealer: 2});
  const state = view();
  assert.deepEqual(state.seats.map(s => s.flowers), [['f6'], ['f7'], ['f2','f4'], ['f3']]);
  assert.deepEqual(state.seats.map(s => s.count), [13, 13, 14, 13]);
  assert.equal(state.turn, 2);
  assert.equal(game.game.hands[2]._zimo, 'm9');
  for (const [seat,tile] of ['p3','p4','p1','p2'].entries()) {
    assert.ok(game.game.hands[seat]._bingpai.p[Number(tile[1])]);
  }
  assert.equal(game.game.wall.length, 144 - 52 - 5 - 1);
});

test('head spring then tail plum are public; the tail five-man replacement stays private', t => {
  for (const variant of ['qiao','qing']) {
    const stack = fixedWall({draws:['f5','s9'], tail:['f1','m5'], keepHidden:['m5']});
    const {game, view} = table(t, variant, stack, {peer:true});
    const owner = view(), other = game.view('peer'), spectator = game.view();
    assert.deepEqual(owner.seats[0].flowers, ['f5','f1']);
    assert.deepEqual(other.seats, owner.seats);
    assert.deepEqual(spectator.seats, owner.seats);
    assert.equal(owner.hand.at(-1), 'm5');
    assert.equal(owner.drawn, true);
    assert.equal(other.hand.length, 13);
    assert.ok(!other.hand.includes('m5'));
    assert.deepEqual(other.choices, []);
    assert.deepEqual(spectator.hand, []);
    assert.deepEqual(spectator.choices, []);
    assert.ok(!spectator.seats.some(seat => Object.hasOwn(seat, 'hand')));
    assert.equal(game.game.wall[0], 's9');
    assert.equal(owner.remaining, 89);
  }
});

test('kong supplements from the tail through flowers without consuming the wall head', t => {
  const {game, act, next, view} = table(t, 'qing', fixedWall({draws:['p6']}));
  game.game.hands[0] = Shoupai.fromString('m1111p147s147z1234');
  game.game.wall = ['s9','p5','f2'];
  game.openWindow('draw');
  assert.equal(act('kan', {meld:'m1111'}), true);
  next();
  assert.deepEqual(view().seats[0].flowers, ['f2']);
  assert.deepEqual(view().seats[0].melds, ['m1111']);
  assert.equal(view().hand.at(-1), 'p5');
  assert.deepEqual(game.game.wall, ['s9']);
  assert.equal(game.drawDetails(0).replacement, true);
});

test('eight flowers overrides the usual winning shape in both variants, even on the last tile', t => {
  const flowers = ['f1','f2','f3','f4','f5','f6','f7','f8'];
  const stack = fixedWall({deal:{0:'f1',1:'f2',2:'f3',3:'f4',16:'f5',17:'f6',18:'f7'}, tail:['f8','s9']});
  for (const variant of ['qiao','qing']) {
    const {game, view} = table(t, variant, stack);
    assert.equal(view().settling, true);
    assert.deepEqual(view().seats[0].flowers, flowers);
    assert.equal(view().remaining, 91);
    assert.equal(game.game.wall.at(-1), 's9');
    assert.deepEqual(view().result[0].hand, []);
    assert.equal(view().result[0].winTile, null);
    assert.ok(view().result[0].yaku.includes('八花齐'));
    assert.equal(view().result[0].delta.reduce((sum, n) => sum + n, 0), 0);

    const later = table(t, variant, fixedWall({draws:['p6']}));
    later.game.game.flowers[1] = flowers.slice(0,7);
    later.game.game.wall = ['f8'];
    later.game.draw(1);
    assert.deepEqual(later.view().seats[1].flowers, flowers);
    assert.equal(later.view().remaining, 0);
    assert.equal(later.view().result[0].winner, 1);
    later.next();
    assert.equal(later.game.nextDealer, 1);
    assert.equal(later.game.huang, 0);
  }
});

test('exhaustion during opening and normal flower chains settles as a draw', t => {
  const opening = fixedWall({deal:{0:'f5'}}).slice(0,52);
  const {view} = table(t, 'qing', [...opening, 'f2']);
  assert.deepEqual(view().seats[0].flowers, ['f5','f2']);
  assert.equal(view().result[0].name, '荒庄');
  assert.equal(view().remaining, 0);
  const later = table(t, 'qiao', fixedWall({draws:['p6']}));
  later.game.game.wall = ['f6','f8'];
  later.game.draw(1);
  assert.deepEqual(later.view().seats[1].flowers, ['f6','f8']);
  assert.equal(later.view().result[0].name, '荒庄');
  later.next();
  assert.equal(later.game.nextDealer, 0);
  assert.equal(later.game.huang, 1);
});

test('dragon pairs are not flowers, but dragon triplets and kongs retain their score in both variants', () => {
  const pair = Shoupai.fromString('m123456p123s123z55');
  assert.equal(scoreHand(pair, [], 'qiao', {discard:true}), null);
  assert.ok(scoreHand(pair, ['f1'], 'qiao', {discard:true}));
  for (const variant of ['qiao','qing']) {
    const hand = Shoupai.fromString('m123456z11,p777+,z555-');
    const kong = Shoupai.fromString('m123456z11,p777+,z555-5');
    const flowers = result => result.details.find(row => row.name === '花数').fan;
    assert.equal(flowers(scoreHand(hand, [], variant, {replacement:true})), '2 花');
    assert.equal(flowers(scoreHand(kong, ['f1'], variant, {replacement:true})), '4 花');
  }
});

test('empty slots do not get avatars or hands; only seats filled on start are displayed as AI', t => {
  const game = new ShanghaiTable(() => {}, 100000, () => 0, () => fixedWall({draws:['p6']}));
  t.after(() => game.reset());
  const empty = state => { assert.deepEqual({uid:state.uid, bot:state.bot, avatar:state.avatar, count:state.count},
    {uid:null, bot:false, avatar:null, count:0}); };
  game.view().seats.forEach(empty);
  game.enter({clientUid:'host', nickname:'房主'}, 0);
  game.enter({clientUid:'peer', nickname:'牌友'}, 1);
  game.configure({ai:1});
  assert.equal(game.start(), false);
  game.view().seats.slice(2).forEach(empty);
  game.configure({ai:2});
  assert.equal(game.start(), true);
  assert.deepEqual(game.view().seats.map(s => s.bot), [false,false,true,true]);
  game.pause(true);
  assert.deepEqual(game.view().seats.map(s => s.bot), [false,false,true,true]);
  game.leave('peer');
  empty(game.view().seats[1]);
  assert.deepEqual(game.view().seats.map(s => s.bot), [false,false,true,true]);
  game.end();
  game.view().seats.slice(1).forEach(empty);
});

test('qiao requires declaration, exposes only private waits, and knocks without a payment', t => {
  const {game, view, act, next} = table(t, 'qiao');
  game.game.hands[0] = Shoupai.fromString('m123456p123s123z12');
  game.openWindow('draw');
  const knock = view().choices.find(choice => choice.action === 'riichi' && choice.index === 13);
  assert.deepEqual(knock.waits, ['z1']);
  assert.deepEqual(game.view().hand, []);
  assert.deepEqual(game.view().choices, []);
  assert.ok(act('riichi', {index: 13}));
  next();
  const state = view();
  assert.equal(state.cue.action, 'riichi');
  assert.deepEqual(state.seats[0].river, ['z2*']);
  assert.equal(state.seats[0].points, 100);
  assert.equal(state.riichiSticks, 0);
  assert.equal(state.seats[0].riichi, true);
  game.game.wall.unshift('p9');
  game.draw(0);
  assert.equal(view().choices.filter(c => c.action === 'discard').length, 1);
  assert.equal(view().choices.filter(c => c.action === 'discard')[0].index, 13);
});

test('qing permits only qualifying shapes and settles exposed winner without leaking other hands', t => {
  const ordinary = Shoupai.fromString('m123456p123s123z11');
  assert.equal(scoreHand(ordinary, [], 'qing'), null);
  assert.ok(scoreHand(ordinary, [], 'qiao'));
  const {game, view, act, next} = table(t, 'qing');
  game.game.hands[0] = Shoupai.fromString('m11123456789999');
  game.openWindow('draw');
  assert.ok(view().choices.some(choice => choice.action === 'tsumo'));
  assert.ok(act('tsumo'));
  next();
  const state = game.view();
  assert.deepEqual(state.hand, []);
  assert.equal(state.cue.action, 'tsumo');
  const result = state.result[0];
  assert.equal(result.hand.length, 13);
  assert.equal(result.winTile, 'm9');
  assert.equal(result.winner, 0);
  assert.equal(result.delta.reduce((a,b) => a+b,0), 0);
  assert.equal(state.seats.reduce((a,b) => a+b.points,0), 400);
  assert.equal(state.seats[0].points, 100 + result.defen);
  next();
  assert.equal(view().phase, 'finished');
  assert.equal(view().ranking[0], 1);
  assert.ok(act('start'));
});

test('Shanghai arbitration awards a claimed tile and keeps only the meld public', t => {
  const {game, view, next} = table(t, 'qing');
  const g = game.game;
  g.turn = 3;
  g.hands[3] = Shoupai.fromString('m147p147s147z1234m3');
  g.hands[0] = Shoupai.fromString('m12p147s147z12345');
  for(const i of [1,2])g.hands[i]=Shoupai.fromString('m147p147s147z1234');
  game.applyDiscard({action:'discard', dapai:'m3_'});
  const state = view();
  assert.ok(state.choices.some(choice => choice.meld === 'm123-'));
  assert.ok(game.act('east', {action: 'chi', meld: 'm123-', revision: state.revision, roundId: state.roundId}));
  next();
  const after = game.view();
  assert.deepEqual(after.seats[3].riverSlots, [null]);
  assert.deepEqual(after.seats[0].melds, ['m123-']);
  assert.equal(after.cue.action, 'chi');
  assert.deepEqual(after.hand, []);
});

test('clock freezes on pause and expires to a legal action', t => {
  const {game, view, elapsed, next} = table(t, 'qing');
  assert.equal(view().clock.baseMs, 5000);
  elapsed(3000);
  game.pause(true);
  elapsed(10000);
  assert.equal(view().clock.baseMs, 2000);
  game.pause(false);
  elapsed(22001);
  game.expire(0);
  next();
  assert.equal(view().seats[0].river.length, 1);
});

test('both room variants complete an unassisted table within wall and score limits', t => {
  for (const variant of ['qing','qiao']) {
    for (let i = 0; i < 10; i++) {
      const {game, next, view} = table(t, variant, seededWall(15072026 + i));
      let steps = 0;
      while (view().phase === 'playing' && steps++ < 350) {
        if (game.pending.has(0)) game.answer(0, game.bot(0, game.pending.get(0)));
        next();
      }
      assert.equal(view().phase, 'finished', variant);
      assert.equal(view().seats.reduce((a,b) => a+b.points,0), 400);
      assert.deepEqual([...view().ranking].sort(), [1,2,3,4]);
    }
  }
});


test('first uninterrupted draw permits qiao heavenly or earthly win before knocking', t => {
  const {game, view} = table(t, 'qiao');
  const g = game.game;
  g.hands[0] = Shoupai.fromString('m123456p123s123z11');
  g.draws[0] = 1;
  game.openWindow('draw');
  assert.equal(game.drawDetails(0).first, '天胡');
  assert.ok(view().choices.some(choice => choice.action === 'tsumo'));
  g.interrupted = true;
  game.openWindow('draw');
  assert.ok(!view().choices.some(choice => choice.action === 'tsumo'));
  g.turn = 1;
  g.draws[1] = 1;
  g.hands[1] = Shoupai.fromString('m123456p123s123z11');
  g.interrupted = false;
  assert.equal(game.drawDetails(1).first, '地胡');
  assert.ok(game.options(1).some(choice => choice.action === 'tsumo'));
});

test('reciprocal feeds of three groups charge liability for self draw and a third-party discard', t => {
  const {game, next, act, view} = table(t, 'qiao');
  const g = game.game;
  g.calls[1][0] = 3;
  g.hands[0] = Shoupai.fromString('m123456p123s123z11');
  game.finishWinners([0], null, null, {});
  const unit = view().result[0].unit;
  assert.deepEqual(view().result[0].delta, [5*unit,-3*unit,-unit,-unit]);
  assert.ok(view().result[0].yaku.includes('包三口'));
  next();
  assert.ok(act('start'));
  const g2 = game.game;
  g2.calls[0][1] = 3;
  g2.knock[2] = true;
  g2.flowers[0] = ['f1'];
  g2.hands[0] = Shoupai.fromString('m123456p123s123z1');
  game.finishWinners([0], 2, 'z1', {});
  const result = view().result[0];
  assert.deepEqual(result.delta, [2*result.unit,-result.unit,-result.unit,0]);
});

test('exhausted wall carries dealer and yellow multiplier until someone wins', t => {
  const {game, next, act, view} = table(t, 'qiao');
  const dealer = game.game.dealer;
  game.finishDraw();
  next();
  assert.ok(act('start'));
  assert.equal(game.game.dealer, dealer);
  assert.equal(view().huang, 1);
  game.game.hands[1] = Shoupai.fromString('m123456p123s123z11');
  game.finishWinners([1], null, null, {});
  assert.deepEqual(view().result[0].yakuDetails.find(row=>row.name==='黄翻'), {name:'黄翻', fan:'1 番'});
  next();
  assert.ok(act('start'));
  assert.equal(game.game.dealer, (dealer+1)%4);
  assert.equal(view().huang, 0);
});
