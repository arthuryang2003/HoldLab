'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const wiki=require('../src/games/fogbell/wiki');
const reference=require('../src/games/fogbell/reference');

test('article links use verified public titles and do not rewrite imported role data',()=>{
  const original='[{"id":"Lycanthrope"},{"id":"xuncha","name":"甲","team":"自定","ability":"自定说明"}]';
  const parsed=reference.parse(original);
  assert.equal(wiki.lookup(parsed.script.roles[0].id).name,'半兽人');
  assert.deepEqual(wiki.lookup('xuncha'),{name:'巡察',team:'镇民'});
  assert.equal(wiki.lookup('xuncha'),wiki.lookup('巡察'));
  assert.equal(wiki.lookup('alhadikhia'),wiki.lookup('al-hadikhia'));
  assert.equal(parsed.script.source,original);
  assert.equal(parsed.script.roles[0].name,'Lycanthrope');
  assert.equal(parsed.script.roles[1].team,'自定');
  assert.equal(parsed.script.roles[1].ability,'自定说明');
  assert.ok(!reference.forTable(original).source.includes('半兽人'));
  const u=new URL(wiki.articleURL('xuncha'));
  assert.equal(u.origin,'https://clocktower-wiki.gstonegames.com');
  assert.equal(u.pathname,'/index.php');
  assert.deepEqual([...u.searchParams],[['title','巡察']]);
});

test('role references never navigate to unrecognized ids, supplied URLs or extra query parameters',()=>{
  for(const untrusted of [null,99,{},['chef'],'prototype','constructor','__proto__','https://example.com','chef#test','chef&action=edit','../chef','data:text/plain,chef','x'.repeat(500)]){
    assert.equal(wiki.lookup(untrusted),null);
    assert.equal(wiki.articleURL(untrusted),null);
  }
});

test('the handbook index contains unique immutable public role records',()=>{
  assert.equal(wiki.entries.length,233);
  assert.equal(new Set(wiki.entries.map(role=>role.id)).size,233);
  assert.ok(Object.isFrozen(wiki.entries));
  assert.equal(wiki.entries.filter(role=>wiki.articleURL(role.id)===null).length,2);
  for(const role of wiki.entries){
    assert.ok(Object.isFrozen(role));
    assert.equal(wiki.entry(role.id),role);
    assert.equal(wiki.entry(role.name),role);
    assert.deepEqual(Object.keys(role),['id','name','team','source','topics']);
    assert.deepEqual(wiki.lookup(role.id),{name:role.name,team:role.team});
  }
  assert.equal(wiki.entry('chef').source,'\u6697\u6d41\u6d8c\u52a8');
  assert.equal(wiki.entry('fortuneteller'),wiki.entry('fortune_teller'));
  assert.equal(wiki.entry('fortune-teller'),wiki.entry('fortune_teller'));
  assert.equal(wiki.entry('ch-ef'),null);
  assert.equal(wiki.articleURL('diaomin'),null);
  assert.equal(wiki.articleURL('jinweijun2'),null);
});

test('an exact candidate list can identify its source without guessing from a subset',()=>{
  const pool=wiki.entries.filter(e=>e.source==='暗流涌动').reverse();
  assert.equal(pool.length,22);
  assert.equal(wiki.matchingSource(pool),'暗流涌动');
  assert.equal(wiki.matchingSource(pool.slice(1)),null);
  assert.equal(wiki.matchingSource([...pool.slice(1),pool[1]]),null);
  assert.equal(wiki.matchingSource([...pool,{id:'custom'}]),null);
});

test('knowledge desk only opens published rule headings',()=>{
  assert.ok(wiki.ruleURL('暗流涌动').startsWith('https://clocktower-wiki.gstonegames.com/index.php?title='));
  assert.equal(wiki.ruleURL('规则概要&action=edit'),null);
  assert.equal(wiki.ruleURL('https://example.org'),null);
  assert.equal(wiki.ruleURL(null),null);
});
