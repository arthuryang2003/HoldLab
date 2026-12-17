'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const { parse, maxBytes } = require('../src/games/fogbell/reference');

test('reads array metadata, keeps role order and preserves the original JSON', () => {
  const source = '\uFEFF' + JSON.stringify([
    { id: '_meta', name: '星空', author: '作者' },
    'star',
    { id: 'lake', name: '湖', ability: '泛舟', firstNight: 1 },
    { id: 'lake', name: '湖', ability: '停舟', otherNight: 2, reminders: ['已停舟'] }
  ], null, 2) + '\n';
  const result = parse(source);
  assert.equal(result.ok, true);
  assert.equal(result.missing, 1);
  assert.equal(result.script.title, '星空');
  assert.equal(result.script.author, '作者');
  assert.equal(result.script.source, source);
  assert.deepEqual(result.script.roles.map((role) => role.id), ['star', 'lake', 'lake']);
  assert.deepEqual(result.script.roles[0], {
    id: 'star', name: 'star', team: '', ability: '',
    firstNight: null, otherNight: null, firstNightReminder: '', otherNightReminder: '', reminders: []
  });
  assert.equal(result.script.roles[1].firstNight, 1);
  assert.equal(result.script.roles[2].otherNight, 2);
  assert.deepEqual(result.script.roles[2].reminders, ['已停舟']);
});

test('reads a roles wrapper and exposes only the display fields', () => {
  const source = JSON.stringify({
    title: '河道', description: '下游',
    roles: [{ id: 'river', description: '发现支流', team: '旅人', image: 'https://example.invalid' }]
  });
  const result = parse(source);
  assert.equal(result.ok, true);
  assert.equal(result.missing, 0);
  assert.equal(result.script.title, '河道');
  assert.equal(result.script.description, '下游');
  assert.equal(result.script.roles[0].ability, '发现支流');
  assert.equal(result.script.roles[0].team, '旅人');
  assert.equal(result.script.roles[0].image, undefined);
});

test('rejects invalid files and enforces UTF-8 byte and role limits', () => {
  const atLimit = JSON.stringify(Array(256).fill('star'));
  assert.equal(parse(atLimit).ok, true);
  for (const source of [
    'https://example.invalid',
    '<html>星空</html>',
    '{"roles":42}',
    '[]',
    '[{}]',
    JSON.stringify(Array(257).fill('star')),
    JSON.stringify(['湖'.repeat(maxBytes / 2)])
  ]) {
    const result = parse(source);
    assert.equal(result.ok, false);
    assert.match(result.error, /[\u4e00-\u9fff]/);
  }
});

test('registers the same parser API in a browser without CommonJS', () => {
  const context = { window: {}, TextEncoder };
  vm.runInNewContext(readFileSync(require.resolve('../src/games/fogbell/reference'), 'utf8'), context);
  assert.equal(context.window.HoldLabReference.maxBytes, maxBytes);
  assert.equal(context.window.HoldLabReference.parse('["star"]').ok, true);
});

test('adding a catalog preserves original entries, ignores unrelated records and matches only exact ids',()=>{
  const {attachRoles,forTable}=require('../src/games/fogbell/reference');
  const original=parse('[{"id":"star"},{"id":"Moon","ability":"看时间"},"rose"]').script;
  const catalog=JSON.stringify([{id:'star',name:'星',ability:'看星图',team:'A',firstNight:2,secret:123},{id:'Moon',ability:'不覆盖'}, {id:'Rose',ability:'大小写不同'}]);
  const result=attachRoles(original,catalog);
  assert.equal(result.matched,2);assert.equal(result.missing,1);
  assert.equal(original.roles[0].ability,'');
  assert.equal(result.script.roles[0].ability,'看星图');
  assert.equal(result.script.roles[1].ability,'看时间');
  assert.equal(result.script.roles[0].firstNight,2);
  assert.equal(attachRoles(original,'["star","star"]').ok,false);
  assert.equal(attachRoles(original,'["unrelated"]').ok,false);
  assert.equal(forTable(catalog).source.includes('secret'),false);
  assert.equal(forTable(JSON.stringify([{id:'star',ability:'字'.repeat(24000)}])).ok,false);
});

test('catalog binding normalizes known IDs and rejects duplicate or contradictory bindings',()=>{
  const {attachRoles}=require('../src/games/fogbell/reference');
  const wiki=require('../src/games/fogbell/wiki');
  const canonicalId=id=>wiki.entry(id)?.id??id;
  const original='["fortuneteller","custom-id","unknown"]';
  const catalog=JSON.stringify([{id:'fortune_teller',effect:'inspect'},{id:'custom_id',effect:'strike'}]);
  const script=parse(original).script;
  const result=attachRoles(script,catalog,canonicalId);
  assert.ok(result.ok);
  assert.equal(result.matched,1);
  assert.equal(result.script.roles[0].effect,'inspect');
  assert.equal(result.script.roles[1].effect,undefined);
  assert.equal(script.source,original);
  assert.equal(script.roles[0].effect,undefined);
  const duplicate=JSON.stringify([{id:'fortune_teller'},{id:'fortune-teller'}]);
  assert.equal(attachRoles(script,duplicate,canonicalId).ok,false);
  const conflict=JSON.stringify([{id:'fortune-teller',effect:'strike'}]);
  assert.equal(attachRoles(result.script,conflict,canonicalId).ok,false);
  assert.equal(attachRoles(parse('["fortuneteller","fortune_teller"]').script,catalog,canonicalId).ok,false);
});
