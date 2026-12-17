'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const B=require('../src/games/fogbell/brewing');
const rng=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/0x100000000);
test('22 canonical roles in the four expected categories, aliases and strict clocktower import eligibility',()=>{
  assert.equal(B.ids.length,22);
  assert.deepEqual(['townsfolk','outsider','minion','demon'].map(cat=>B.ids.filter(id=>B.roles[id].category===cat).length),[13,4,4,1]);
  assert.equal(B.canonicalId('fortune_teller'),'fortune_teller');
  assert.equal(B.canonicalId('占卜师'),'fortune_teller');
  assert.equal(B.canonicalId('not-known'),null);
  assert.equal(B.pool({roles:[{id:'chef',effect:'inspect'}]}),null);
  assert.equal(B.pool({roles:[{id:'chef',activeNights:[1]}]}),null);
  assert.equal(B.pool({roles:[{id:'chef'},{id:'厨师'}]}),null);
});

test('local script generation produces varied public pools with constrained, nonleaking secret deals',()=>{
  for(let n=5;n<=9;n++){
    const variants=new Set();
    for(let i=1;i<=120;i++){
      const publicIds=B.generate(n,rng(i));variants.add(publicIds.join(','));
      assert.ok(publicIds.length>n&&publicIds.length<22);
      const dealt=B.plan(publicIds,n,rng(i*7));assert.ok(B.validateDeal(publicIds,dealt));
      assert.equal(dealt.roles.length,n);assert.equal(dealt.bluffs.length,n>=7?3:0);
      assert.ok(dealt.bluffs.every(id=>id!==dealt.drunkAs&&!dealt.roles.includes(id)));
    }
    assert.ok(variants.size>70);
  }
});

test('forced Baron replaces two townsfolk, Drunk reserves a fake character, invalid pools explain deficiencies',()=>{
  const onlyBaron=B.ids.filter(id=>B.roles[id].category!=='minion'||id==='baron');
  for(let n=5;n<=9;n++)for(let i=0;i<20;i++){
    const dealt=B.plan(onlyBaron,n,rng(i));assert.ok(B.validateDeal(onlyBaron,dealt));
    assert.ok(dealt.roles.includes('baron'));
    assert.equal(dealt.roles.filter(id=>B.roles[id].category==='outsider').length,n===9?4:n%2===0?3:2);
  }
  const forced=['chef','empath','soldier','fortune_teller','drunk','imp','poisoner'];
  const dealt=B.plan(forced,6,()=>0.7);assert.ok(dealt.roles.includes('drunk'));
  assert.ok(dealt.drunkAs&&!dealt.roles.includes(dealt.drunkAs));
  assert.equal(B.validateDeal(forced,{...dealt,drunkAs:'drunk'}),false);
  assert.throws(()=>B.plan(['chef'],5),/小恶魔/);
  assert.throws(()=>B.plan(['chef','imp','baron'],5),/外来者/);
  assert.throws(()=>B.plan(['chef','厨师','imp'],5),/重复/);
});
