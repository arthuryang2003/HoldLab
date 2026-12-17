'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const data=require('../src/games/fogbell/knowledgeData');
const wiki=require('../src/games/fogbell/wiki');
const {parse,render,sourcePath,outputPath}=require('../scripts/build-clocktower-knowledge');

test('packaged offline encyclopedia is reproducible from exactly 235 local role records',()=>{
  const parsed=parse(fs.readFileSync(sourcePath,'utf8'));
  assert.equal(fs.readFileSync(outputPath,'utf8').replace(/\r\n/g,'\n'),render(parsed));
  assert.deepEqual(data.roles,parsed.rows);
  assert.deepEqual(data.notes,parsed.notes);
  assert.equal(new Set(data.roles.map(r=>r.key)).size,235);
  assert.equal(data.roles.filter(r=>r.source==='暗流涌动').length,22);
  const counts=Object.fromEntries(['镇民','外来者','爪牙','恶魔','旅行者','传奇角色','奇遇角色'].map(team=>[team,data.roles.filter(r=>r.team===team).length]));
  assert.deepEqual(counts,{'镇民':95,'外来者':30,'爪牙':36,'恶魔':27,'旅行者':20,'传奇角色':16,'奇遇角色':11});
  assert.ok(data.roles.every(r=>r.timing&&r.ability));
});

test('local search keeps aliases and supplements without altering official import IDs',()=>{
  assert.equal(data.entry('fortune-teller'),data.entry('占卜师'));
  assert.match(data.entry('占卜师').ability,/阳性/);
  assert.match(data.entry('守鸦人').timing,/死亡/);
  assert.equal(data.entry('笑匠'),data.entry('local-xiaojiang'));
  assert.equal(data.entry('Q宝').id,null);
  assert.equal(wiki.entry('Q宝'),null);
  assert.equal(wiki.articleURL('diaomin'),null);
  assert.ok(data.entry('diaomin').ability);
  assert.ok(data.entry('jinweijun2').ability);
  assert.equal(wiki.entries.length,233);
  assert.ok(wiki.entries.every(role=>data.entry(role.id)));
});
