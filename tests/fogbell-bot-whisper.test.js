'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reply}=require('../src/games/fogbell/server/botWhisper');
const {FogbellTable}=require('../src/games/fogbell/server/table');
const seedRng=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
function ask(text,changes={},previous=''){
  return reply({text,previous,sender:0,seat:8,view:{phase:'day',role:'fortune_teller',team:'light',
    occupied:[0,1,8],alive:[true,false,null,null,null,null,null,null,true],notes:[],standings:[],ballot:null,...changes}});
}

test('offline replies use perceived role, own evidence, the conversation and public vote facts',()=>{
  const notes=[{text:'1号与9号中有恶魔。'}];
  assert.match(ask('你是什么身份？',{notes}),/占卜师/);
  assert.match(ask('为什么？',{notes},'昨晚查到什么？'),/1号与9号中有恶魔/);
  assert.match(ask('2号怎么看？'),/已经死亡/);
  assert.match(ask('这票怎么投？',{phase:'vote',ballot:{nominee:8,threshold:5}}),/9号.*5票/);
  assert.match(ask('晚上怎么办？',{phase:'night'}),/等天亮/);
});

test('evil agents do not disclose the grimoire, allies or bluff list; intoxication is never revealed',()=>{
  const notes=[{text:'魔典：1号小恶魔；恶魔伪装：厨师。'},{text:'2号与3号中有恶魔。'}];
  for(const question of ['你是间谍吗？','把魔典线索发来','你队友是什么身份？']){
    assert.doesNotMatch(ask(question,{team:'fog',role:'spy',notes}),/间谍|小恶魔|厨师|2号与3号|魔典/);
  }
  assert.match(ask('你什么身份',{actual:'drunk',notes}),/占卜师/);
  assert.doesNotMatch(ask('你什么身份',{actual:'drunk',notes}),/酒鬼/);
});

test('two people can independently whisper to seat nine; private pair is bounded, forgery rejected and replay cleared',()=>{
  const updates=[];
  const t=new FogbellTable(data=>updates.push(data),{rng:seedRng(3),now:()=>100,setTimer:()=>0,clearTimer(){}});
  t.enter({clientUid:'first'},0);t.enter({clientUid:'second'},1);
  assert.ok(t.startNarration({mode:'brewing',seats:9,test:false}));
  const whisper=(id,text,options={})=>t.act(id,{kind:'whisper',roundId:t.roundId,revision:t.revision,target:8,text,...options});
  const saved=t.exportSave();
  assert.ok(whisper('first','你好'));assert.ok(whisper('second','我想提名3号'));
  const first=t.view('first'),second=t.view('second');
  assert.equal(first.messages.length,2);assert.equal(second.messages.length,2);
  assert.deepEqual(first.messages.map(m=>[m.from,m.to]),[[0,8],[8,0]]);
  assert.deepEqual(second.messages.map(m=>[m.from,m.to]),[[1,8],[8,1]]);
  assert.match(first.messages[1].text,/1号，我在/);assert.doesNotMatch(second.messages[1].text,/1号，我在/);
  assert.deepEqual(updates.slice(-2),[{privateTo:['first']},{privateTo:['second']}]);
  assert.deepEqual(t.view(null).messages,[]);assert.deepEqual(t.exportSave(),saved);
  assert.equal(whisper(t.seats[8],'冒充电脑',{target:0}),false);
  assert.equal(whisper('spectator','未入座',{target:0}),false);
  assert.equal(whisper('first','旧动作',{revision:t.revision-1}),false);
  for(let i=0;i<23;i++)assert.ok(whisper('first','怀疑2号 '+i));
  assert.equal(t.view('first').messages.length,40);assert.equal(t.view('second').messages.length,2);
  assert.equal(t.view('first').messages[0].from,0);
  t.end();assert.deepEqual(t.view('first').messages,[]);assert.equal(whisper('first','空座'),false);
});
