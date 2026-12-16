'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('@kobalab/majiang-core');
const { MahjongTable, botChoice } = require('../src/games/mahjong/table');

function fixture(t, config = {}) {
  const desk = new MahjongTable(() => {}, 10);
  desk.enter({ clientUid: 'east', nickname: '东家' }, 0);
  assert.ok(desk.configure({ ...desk.config, clock: 'off', ...config }));
  assert.ok(desk.start());
  t.after(() => desk.reset());
  const game = desk.game;
  const model = game.model;
  const view = () => desk.view('east');
  const next = () => {
    clearTimeout(desk.timer);
    desk.timer = null;
    game.next();
  };
  for (let wind = 1; wind < 4; wind++) model.shoupai[wind] = M.Shoupai.fromString('m147p147s147z3456');
  return { desk, game, model, view, next };
}

test('riichi preview stays private and its committed discard has a public cue', t => {
  const { desk, game, model, view, next } = fixture(t);
  model.shoupai[0] = M.Shoupai.fromString('m123456p123s123z12');
  game._diyizimo = false;
  desk.event('zimo');
  const state = view();
  const choice = state.choices.find(c => c.action === 'riichi' && c.index === 13);
  assert.deepEqual(choice.waits, ['z1']);
  assert.deepEqual(desk.view(null).choices, []);
  assert.ok(desk.act('east', { ...state, ...choice }));
  assert.equal(view().cue, null);
  next();
  const cue = { id: view().revision, action: 'riichi', seat: 0 };
  assert.deepEqual(view().cue, cue);
  assert.deepEqual(desk.view(null).cue, cue);
  next();
  assert.equal(view().cue, null);
  assert.equal(view().riichiSticks, 1);
});

test('winning detail reveals the winner only, separates the last tile and includes yaku', t => {
  const { desk, game, model, view, next } = fixture(t, { length: 'single', startPoints: 35000, targetPoints: 40000 });
  assert.deepEqual(model.defen, [35000, 35000, 35000, 35000]);
  model.shoupai[0] = M.Shoupai.fromString('m123456p123s123z11');
  game._diyizimo = false;
  desk.event('zimo');
  const state = view();
  assert.ok(desk.act('east', { ...state, action: 'tsumo' }));
  next();
  const settled = desk.view(null);
  assert.deepEqual(settled.hand, []);
  assert.deepEqual(settled.cue, { id: settled.revision, action: 'tsumo', seat: 0 });
  const [result] = settled.result;
  assert.equal(result.hand.length, 13);
  assert.equal(result.winTile, 'z1');
  assert.equal(result.winner, 0);
  assert.equal(result.from, null);
  assert.deepEqual(result.ura, []);
  assert.deepEqual(result.melds, []);
  assert.ok(result.yakuDetails.every(yaku => yaku.name && yaku.fan));
  assert.equal(result.yakuman, 0);
  next();
  assert.equal(view().phase, 'finished');
  assert.equal(view().cue, null);
});

test('public calls indicate the absolute caller and leave opponent tiles hidden', t => {
  const { desk, game, model } = fixture(t);
  for (const [meld, action, hand] of [
    ['m123-', 'chi', 'm12p147s147z12345'],
    ['m333-', 'pon', 'm33p147s147z12345'],
    ['m3333-', 'kan', 'm333p147s147z1234']
  ]) {
    model.lunban = 0;
    model.shoupai[0] = M.Shoupai.fromString('m234567p456s456z13');
    model.shoupai[1] = M.Shoupai.fromString(hand);
    game._gang = null;
    game.dapai('m3');
    game.fulou(meld);
    const publicState = desk.view(null);
    assert.equal(publicState.cue.action, action);
    assert.equal(publicState.cue.seat, model.player_id[1]);
    assert.deepEqual(publicState.hand, []);
    assert.deepEqual(publicState.result, []);
  }
});

test('table settings validate increments and determine extensions and busts', t => {
  const { desk, game, model } = fixture(t, { length: 'south', targetPoints: 31000, bust: false });
  assert.equal(desk.configure({ ...desk.config, length: 'single' }), false);
  assert.equal(game._max_jushu, 7);
  game._lianzhuang = false;
  game.delay = callback => callback();
  game.qipai = () => desk.event('qipai');
  game.next = () => {};
  let finished = false;
  game.jieju = () => { finished = true; };
  model.zhuangfeng = 1;
  model.jushu = 3;
  model.defen = [30000, 25000, 22000, -1000];
  game.last();
  assert.equal(finished, false);
  assert.equal(desk.view('east').handNumber, 9);
  assert.equal(game._max_jushu, 8);
  model.defen[0] = 31000;
  game.last();
  assert.equal(finished, true);
  desk.reset();
  for (const invalid of [{ length: 'constructor' }, { startPoints: 25125 }, { targetPoints: 24900 }, { bust: 'false' }]) {
    assert.equal(desk.configure({ ...desk.config, ...invalid }), false);
  }
});


test('single-hand format continues after a draw and retains honba', t => {
  const { game, model, view, next } = fixture(t, { length: 'single' });
  game.pingju();
  const state = view();
  assert.equal(state.cue.action, 'draw');
  assert.equal(state.cue.seat, -1);
  assert.equal(state.settling, true);
  next();
  assert.equal(view().phase, 'playing');
  assert.equal(view().honba, 1);
  assert.equal(view().handNumber, 2);
  assert.deepEqual(view().result, []);
  assert.equal(view().cue, null);
});

test('double ron publishes two distinct winning cues and awards the deposit once', t => {
  const { desk, game, model, view, next } = fixture(t);
  const claimant = 'south';
  desk.seats[1] = claimant;
  desk.members.set(claimant, { clientUid: claimant, nickname: '南家' });
  model.shoupai[0] = M.Shoupai.fromString('m123456p123s123z1');
  model.shoupai[1] = M.Shoupai.fromString('m123456p123s123z1');
  model.shoupai[2] = M.Shoupai.fromString('m234567p456s456z12');
  model.lunban = 2;
  model.defen[2] -= 1000;
  model.lizhibang = 1;
  game._diyizimo = false;
  game.dapai('z1');
  for (const id of ['east', claimant]) {
    const state = desk.view(id);
    assert.ok(state.choices.some(c => c.action === 'ron'));
    assert.ok(desk.act(id, { ...state, action: 'ron' }));
  }
  next();
  const first = view();
  assert.equal(first.cue.action, 'ron');
  assert.equal(first.result[0].winTile, 'z1');
  assert.equal(first.result[0].hand.length, 13);
  assert.equal(first.result[0].from, 2);
  assert.equal(first.result[0].delta.reduce((sum,n) => sum+n, 0), 1000);
  next();
  const second = view();
  assert.ok(second.cue.id > first.cue.id);
  assert.notEqual(second.cue.seat, first.cue.seat);
  assert.equal(second.result.length, 2);
  assert.equal(second.result[1].delta.reduce((sum,n) => sum+n, 0), 0);
  assert.equal(second.seats.reduce((sum,p) => sum+p.points, 0), 100000);
  next();
  assert.deepEqual(view().result, []);
  assert.equal(view().riichiSticks, 0);
});

test('bots can call for a guaranteed value honor, but prioritize a legal win',()=>{
  const hand=M.Shoupai.fromString('m123p345s578z1123');
  const pass={action:'skip'}, win={action:'ron'}, call={action:'pon',meld:'z111-'};
  assert.equal(botChoice(hand,[call,pass],1,0),call);
  assert.equal(botChoice(hand,[call,pass],1,1),pass);
  assert.equal(botChoice(hand,[win,call,pass],1,0),win);
  assert.equal(hand._fulou.length,0);
});

test('exhaustive draw publishes ready seats without exposing concealed tiles',t=>{
  const {game,model,desk}=fixture(t);
  model.shoupai[0]=M.Shoupai.fromString('m123456p123s123z1');
  for (const h of model.he)h.dapai('p4');
  game.pingju('');
  const result=desk.view(null).result[0];
  assert.deepEqual(result.tenpai,[0]);
  assert.equal(result.hand,undefined);
});
