'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const B=require('../src/games/fogbell/brewing');
const R=require('../src/games/fogbell/server/brewing');
const {FogbellTable}=require('../src/games/fogbell/server/table');

function fixed(roles,drunkAs=null){
  const n=roles.length;
  const t=new FogbellTable(null,{rng:()=>0.99,now:()=>1000,setTimer:()=>0,clearTimer(){}});
  const uid=i=>`information-seat-${i}`;
  roles.forEach((_,i)=>assert.ok(t.enter({clientUid:uid(i),nickname:`玩家${i+1}`},i)));
  const bluffs=n<7?[]:B.ids.filter(id=>!roles.includes(id)&&id!==drunkAs&&['townsfolk','outsider'].includes(B.roles[id].category)).slice(0,3);
  assert.ok(t.startRound({plan:{mode:'brewing',seats:n,test:false},script:{...t.config.script,seats:n,roles:B.ids}},
    {ids:B.ids,deal:{roles,drunkAs,bluffs}}));
  assert.ok(R.validate(t.brewing));
  const view=i=>t.view(i==null?null:uid(i));
  function act(i,kind,...targets){
    assert.ok(t.act(uid(i),{kind,targets,roundId:t.roundId,revision:t.revision}),`${kind} at ${i+1}`);
  }
  function advance(){assert.ok(t.advance());assert.ok(R.validate(t.brewing));}
  function receive(i,round,text){
    const mine=view(i);
    assert.deepEqual(mine.notes,mine.brewing.notes);
    const matches=mine.notes.filter(note=>note.round===round&&text.test(note.text));
    assert.equal(matches.length,1,JSON.stringify(mine.notes));
    const clue=matches[0].text;
    for(const viewer of [null,...roles.keys()]){
      const snapshot=view(viewer);
      if(viewer!==i)assert.ok(!snapshot.notes.some(n=>n.text===clue),'leaked clue to '+viewer);
      assert.ok(!snapshot.history.some(n=>n.text.includes(clue)),'public announcement leaked clue');
    }
    assert.deepEqual(t.view('visitor').notes,[]);
    return clue;
  }
  return {t,view,act,advance,receive};
}

test('storyteller delivers first-night clues, nightly Spy grimoire and evil setup only to their recipients',()=>{
  const {view,act,advance,receive}=fixed(['washerwoman','librarian','investigator','chef','empath','butler','spy','imp']);
  assert.deepEqual(view(0).notes,[]);
  receive(6,1,/^恶魔：8号。$/);
  receive(7,1,/^爪牙：7号。可用的伪装身份：[^、]+、[^、]+、[^、]+。$/);
  act(5,'night',4);advance();
  receive(0,1,/5号.*有一位共情者/);
  receive(1,1,/6号.*有一位管家/);
  receive(2,1,/7号.*有一位间谍/);
  receive(3,1,/^相邻邪恶座位对数：1。$/);
  receive(4,1,/^相邻活人中的邪恶数：0。$/);
  receive(6,1,/^魔典：1号洗衣妇.*6号管家.*8号小恶魔。$/);
  advance();advance();
  assert.equal(view(6).notes.length,2,'no grimoire before the late window closes');
  advance();
  receive(6,2,/^魔典：.*8号小恶魔。$/);
  for(const i of [0,1,2,3])assert.deepEqual(view(i).notes.map(n=>n.round),[1]);
  assert.deepEqual(view(4).notes.map(n=>n.round),[1,2]);
});

test('Fortune Teller, Undertaker and dead Ravenkeeper receive the right round results without premature disclosure',()=>{
  const {view,act,advance,receive}=fixed(['undertaker','ravenkeeper','fortune_teller','empath','chef','poisoner','imp']);
  act(2,'night',0,1);assert.deepEqual(view(2).notes,[]);advance();
  receive(2,1,/^1号与2号中没有恶魔。$/);
  assert.deepEqual(view(0).notes,[]);assert.deepEqual(view(1).notes,[]);
  act(0,'nominate',4);for(const i of [0,1,2,3])act(i,'yes');advance();advance();
  act(6,'night',1);act(2,'night',0,6);advance();
  assert.equal(view(1).brewing.prompt.kind,'ravenkeeper');
  assert.equal(view(0).brewing.prompt,null);assert.equal(view(null).brewing.prompt,null);
  assert.deepEqual(view(0).notes,[]);
  act(1,'ravenkeeper',6);assert.deepEqual(view(1).notes,[]);advance();
  receive(0,2,/^因处决死亡的5号是厨师。$/);
  receive(1,2,/^7号是小恶魔。$/);
  receive(2,2,/^1号与7号中有恶魔。$/);
  receive(3,2,/^相邻活人中的邪恶数：1。$/);
  assert.equal(view(1).seats[1].alive,false);
  advance();advance();advance();
  assert.deepEqual(view(0).notes.map(n=>n.round),[2],'no repeat without a new execution');
  assert.deepEqual(view(1).notes.map(n=>n.round),[2]);
  assert.deepEqual(view(2).notes.map(n=>n.round),[1,2],'no result without selecting two targets');
});

test('zero Outsiders, poison misinformation, and a Drunk shown as Fortune Teller still get private results',()=>{
  const five=fixed(['librarian','chef','empath','poisoner','imp']);
  five.act(3,'night',1);five.advance();
  five.receive(0,1,/^没有外来者。$/);
  five.receive(1,1,/^相邻邪恶座位对数：2。$/);
  assert.deepEqual(five.view(3).notes,[]);assert.deepEqual(five.view(4).notes,[]);
  const six=fixed(['drunk','chef','soldier','monk','poisoner','imp'],'fortune_teller');
  assert.equal(six.view(0).role,'fortune_teller');
  six.act(0,'night',0,5);six.advance();
  six.receive(0,1,/^1号与6号中没有恶魔。$/);
  assert.deepEqual(six.view(4).notes,[]);assert.deepEqual(six.view(5).notes,[]);
});
