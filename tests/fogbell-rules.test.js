'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=require('../src/games/fogbell/server/brewing');
const B=require('../src/games/fogbell/brewing');
const high=()=>0.99, low=()=>0.01;
function game(roles,{seats=roles.map((_,i)=>i),drunkAs=null,rng=high}={}){
  const bluffs=roles.length<7?[]:B.ids.filter(id=>!roles.includes(id)&&id!==drunkAs&&['townsfolk','outsider'].includes(B.roles[id].category)).slice(0,3);
  const s=R.create({seats,ids:B.ids,plan:{roles,drunkAs,bluffs}},rng);
  assert.ok(R.validate(s));return s;
}
const own=(s,i)=>R.view(s,i);
const info=(s,i)=>own(s,i).notes.map(x=>x.text).join('\n');
const neutral=(s,rng=high)=>{assert.ok(R.advance(s,rng,[]));assert.ok(R.validate(s),'invalid '+s.phase+' '+s.round+' '+s.segment);};
const move=(s,i,...targets)=>{const p=own(s,i).prompt;assert.ok(p);assert.ok(R.act(s,i,{kind:p.kind,targets},high));};
const action=(s,i,kind,...targets)=>assert.ok(R.act(s,i,{kind,targets},high));
function vote(s,from,target,voters){
  action(s,from,'nominate',target);assert.equal(s.phase,'vote');
  for(const i of voters)action(s,i,'yes');neutral(s);
}
const dawn=(s,rng=high)=>{neutral(s,rng);if(s.phase==='night')neutral(s,rng);};

test('厨师 wraparound and 共情者 living ring; 占卜师 fixed red herring and symmetric target validation',()=>{
  const s=game(['imp','empath','chef','fortune_teller','soldier','monk','poisoner'],{seats:[0,1,2,3,5,6,7]});
  assert.equal(s.red,6);
  assert.equal(own(s,0).prompt,null);
  assert.equal(R.act(s,3,{kind:'night',targets:[3,3]},high),false);
  move(s,3,3,6);dawn(s);
  assert.match(info(s,2),/对数：1/);assert.match(info(s,1),/邪恶数：1/);assert.match(info(s,3),/4号与7号中有恶魔/);
  assert.match(info(s,0),/爪牙：8号/);assert.match(info(s,7),/恶魔：1号/);
  assert.deepEqual(own(s,null).notes,[]);
});

test('洗衣妇、图书管理员、调查员、间谍 and 管家 produce separate first-night facts',()=>{
  const s=game(['washerwoman','librarian','investigator','chef','empath','butler','spy','imp']);
  move(s,5,4);dawn(s);
  assert.match(info(s,0),/5号.*共情者/);
  assert.match(info(s,1),/6号.*管家/);
  assert.match(info(s,2),/7号.*间谍/);
  assert.match(info(s,6),/魔典：.*8号小恶魔/);
  assert.doesNotMatch(info(s,5),/魔典/);
  assert.deepEqual(s.master,{source:5,target:4});
  vote(s,0,1,[0,1,3,5]);assert.equal(s.day.standings[0].votes,3);
  vote(s,2,7,[0,2,4,5]);assert.equal(s.day.standings[1].votes,4);
});

test('图书管理员 zero outsiders; a poisoned first-night information ability can report a wrong count',()=>{
  const s=game(['librarian','chef','empath','poisoner','imp']);
  move(s,3,1);dawn(s);
  assert.match(info(s,0),/没有外来者/);assert.match(info(s,1),/对数：2/);
});

test('投毒者 disables 士兵; 僧侣 blocks demon harm; last death only becomes public at dawn',()=>{
  const s=game(['poisoner','monk','soldier','fortune_teller','imp','ravenkeeper','chef']);
  dawn(s);neutral(s);
  move(s,0,2);move(s,1,5);move(s,4,2);move(s,3,4,6);neutral(s);
  assert.equal(s.alive[2],false);assert.equal(own(s,null).alive[2],true);
  assert.doesNotMatch(info(s,3),/5号与7号/);
  neutral(s);assert.equal(own(s,null).alive[2],false);assert.match(info(s,3),/5号与7号中有恶魔/);
  neutral(s);assert.equal(s.poison,null);
  move(s,1,5);move(s,4,5);dawn(s);
  assert.ok(s.alive[5]);assert.ok(s.alive[2]===false);assert.match(s.history.at(-1).text,/无人死亡/);
});

test('healthy 士兵 stops a direct attack; a 镇长 bounce rechecks 士兵 protection',()=>{
  const s=game(['imp','monk','soldier','mayor','empath','chef','poisoner']);
  dawn(s);neutral(s);move(s,0,2);dawn(s);assert.ok(s.alive[2]);
  neutral(s);move(s,0,3);dawn(s,()=>0.4);assert.ok(s.alive[3]);assert.ok(s.alive[2]);
  neutral(s);move(s,0,3);neutral(s,()=>0.51); // bounces to seat 4, an unprotected player
  assert.equal(s.alive[4],false);assert.equal(own(s,null).alive[4],true);neutral(s);
  assert.equal(own(s,null).alive[4],false);assert.ok(s.alive[3]);
});

test('守鸦人 interaction stays private and may choose dead players (including self)',()=>{
  const s=game(['ravenkeeper','chef','empath','poisoner','imp']);
  dawn(s);neutral(s);move(s,4,0);neutral(s);
  assert.equal(own(s,0).prompt.kind,'ravenkeeper');assert.equal(own(s,null).prompt,null);
  assert.equal(own(s,3).prompt,null);assert.equal(own(s,null).alive[0],true);
  move(s,0,0);assert.deepEqual(own(s,0).confirmedTargets,[0]);assert.deepEqual(own(s,1).confirmedTargets,[]);
  neutral(s);assert.match(info(s,0),/1号是守鸦人/);assert.equal(own(s,null).alive[0],false);
  const p=game(['ravenkeeper','chef','empath','poisoner','imp']);
  dawn(p);neutral(p);move(p,3,0);move(p,4,0);neutral(p);move(p,0,4);neutral(p);
  assert.doesNotMatch(info(p,0),/5号是小恶魔/);
});

test('送葬者 does not obtain a night kill, then obtains an execution death or a dead 间谍 registration',()=>{
  const s=game(['undertaker','chef','empath','spy','imp']);
  dawn(s);neutral(s);move(s,4,1);dawn(s);assert.equal(info(s,0),'');
  vote(s,2,3,[0,2]);neutral(s);assert.equal(s.previousExecution,3);
  dawn(s,low);assert.match(info(s,0),/因处决死亡的4号是/);assert.doesNotMatch(info(s,0),/是间谍/);
});

test('贞洁者 instantly executes first reliable townsfolk nominator and consumes a failed first try',()=>{
  const roles=['virgin','chef','empath','poisoner','imp'];
  const first=game(roles);dawn(first);action(first,1,'nominate',0);
  assert.equal(first.phase,'night');assert.equal(first.previousExecution,1);assert.ok(first.virginUsed[0]);
  const fail=game(roles);dawn(fail);vote(fail,3,0,[]);assert.ok(fail.virginUsed[0]);
  neutral(fail);dawn(fail);action(fail,1,'nominate',0);assert.equal(fail.phase,'vote');
  const poisoned=game(roles);move(poisoned,3,0);dawn(poisoned);action(poisoned,1,'nominate',0);
  assert.equal(poisoned.phase,'vote');assert.equal(poisoned.virginUsed[0],true);
});

test('猎手 claim is not a role oracle; misses spend it, real hits and Scarlet succession resolve immediately',()=>{
  const list=['slayer','chef','empath','scarlet_woman','imp'];
  const s=game(list);dawn(s);action(s,1,'slay',4);assert.ok(s.alive[4]);
  action(s,0,'slay',4);assert.equal(s.actual[3],'imp');assert.equal(s.alive[4],false);assert.equal(s.winner,null);
  assert.equal(R.act(s,0,{kind:'slay',targets:[3]},high),false);
  const p=game(['slayer','chef','empath','poisoner','imp']);move(p,3,0);dawn(p);
  action(p,0,'slay',4);assert.ok(p.alive[4]);assert.ok(p.slayClaim[0]);
  const clean=game(['slayer','chef','empath','poisoner','imp']);dawn(clean);action(clean,0,'slay',4);assert.equal(clean.winner,'light');
});

test('陌客 can register as demon even when dead; 酒鬼 receives a private fake Townsfolk and false information',()=>{
  const s=game(['slayer','chef','fortune_teller','recluse','poisoner','imp'],{rng:low});
  assert.equal(s.red,0);move(s,2,1,3);dawn(s,low);assert.match(info(s,2),/有恶魔/);
  assert.ok(R.act(s,0,{kind:'slay',targets:[3]},low));assert.equal(s.alive[3],false);
  neutral(s);move(s,2,1,3);dawn(s,low);assert.match(info(s,2).split('\n').at(-1),/有恶魔/);
  const d=game(['drunk','chef','soldier','monk','poisoner','imp'],{drunkAs:'fortune_teller'});
  assert.equal(own(d,0).role,'fortune_teller');assert.equal(own(d,null).role,null);
  move(d,0,0,5);dawn(d);assert.match(info(d,0),/没有恶魔/);assert.equal(d.actual[0],'drunk');
});

test('圣徒 evil win requires execution death; not just a night death',()=>{
  const list=['chef','empath','soldier','saint','poisoner','imp'];
  const s=game(list);dawn(s);vote(s,0,3,[0,1,3]);neutral(s);assert.equal(s.winner,'fog');
  const p=game(list);dawn(p);neutral(p);move(p,5,3);dawn(p);assert.equal(p.winner,null);assert.ok(!p.alive[3]);
  const q=game(list);move(q,4,3);dawn(q);vote(q,0,3,[0,1,3]);neutral(q);assert.equal(q.winner,null);
});

test('镇长 wins with three living and no execution; dead nominee can use only one ghost vote',()=>{
  const s=game(['mayor','chef','empath','poisoner','imp']);
  dawn(s);neutral(s);move(s,4,1);dawn(s);
  vote(s,0,1,[1]);assert.equal(s.ghost[1],false);
  action(s,2,'nominate',3);assert.equal(R.act(s,1,{kind:'yes',targets:[]},high),false);neutral(s);
  neutral(s);move(s,4,2);dawn(s);neutral(s);assert.equal(s.winner,'light');
});

test('小恶魔 passes to a living minion by suicide; 红唇女郎 fails ordinary succession below five',()=>{
  const s=game(['chef','empath','monk','poisoner','imp']);
  dawn(s);neutral(s);move(s,4,4);neutral(s);
  assert.equal(s.actual[3],'imp');assert.equal(own(s,3).role,'poisoner');assert.equal(own(s,null).alive[4],true);
  neutral(s);assert.equal(own(s,3).role,'imp');assert.match(info(s,3),/现在是小恶魔/);assert.equal(s.winner,null);
  const lowPop=game(['slayer','chef','empath','scarlet_woman','imp']);
  dawn(lowPop);neutral(lowPop);move(lowPop,4,1);dawn(lowPop);action(lowPop,0,'slay',4);
  assert.equal(lowPop.winner,'light');assert.equal(lowPop.actual[3],'scarlet_woman');
});

test('a unique threshold winner is required; ties cause no execution, and saves reject forged action targets',()=>{
  const s=game(['chef','empath','fortune_teller','poisoner','imp']);
  move(s,2,0,1);
  const edited=JSON.parse(JSON.stringify(s));edited.moves[2]=[6,7];assert.equal(R.validate(edited),false);
  dawn(s);vote(s,0,2,[0,1,4]);vote(s,1,3,[0,1,4]);neutral(s);
  assert.equal(s.previousExecution,null);assert.ok(s.alive[2]&&s.alive[3]);assert.match(s.history.at(-1).text,/平票/);
});


test('750 seeded 5–9-player games finish and every intermediate JSON checkpoint validates',()=>{
  for(let n=5;n<=9;n++)for(let seed=1;seed<=150;seed++){
    let x=seed;
    const rng=()=>((x=(Math.imul(x,1664525)+1013904223)>>>0)/4294967296);
    const ids=B.generate(n,rng);
    const s=R.create({ids,seats:Array.from({length:n},(_,i)=>i),plan:B.plan(ids,n,rng)},rng);
    for(let i=0;i<160;i++){
      assert.ok(R.validate(JSON.parse(JSON.stringify(s))),`${n} 人 seed=${seed} stage=${i} ${s.phase}`);
      if(s.phase==='finished')break;
      R.advance(s,rng);
    }
    assert.equal(s.phase,'finished',`${n} 人 seed=${seed} stalled`);
  }
});

test('nine-seat Baron changes setup, preserves the Drunk cover and requires five votes',()=>{
  const ids=B.ids.filter(id=>!['spy','scarlet_woman','poisoner'].includes(id));
  const plan=B.plan(ids,9,high),category=c=>plan.roles.filter(id=>B.roles[id].category===c);
  assert.deepEqual(category('minion'),['baron']);
  assert.equal(category('townsfolk').length,3);
  assert.equal(category('outsider').length,4);
  assert.ok(plan.drunkAs&&!plan.roles.includes(plan.drunkAs)&&!plan.bluffs.includes(plan.drunkAs));
  const s=R.create({ids,seats:[0,1,2,3,4,5,6,7,8],plan},high);dawn(s);
  const target=s.seats.find(i=>i!==0&&s.actual[i]!=='virgin'&&s.actual[i]!=='saint');
  vote(s,0,target,[0,1,2,3]);assert.equal(s.day.standings[0].threshold,5);
  assert.equal(s.day.standings[0].votes,4);neutral(s);assert.equal(s.previousExecution,null);
  assert.throws(()=>B.plan(ids,10,high),/5–9/);
});

test('second-night poison disables Soldier while seat nine remains a legal private Fortune Teller target',()=>{
  const s=game(['poisoner','monk','soldier','fortune_teller','imp','chef','empath','recluse','saint']);
  dawn(s);neutral(s);
  move(s,0,2);move(s,1,5);move(s,4,2);move(s,3,4,8);
  neutral(s);assert.equal(own(s,null).alive[2],true);
  neutral(s);assert.equal(own(s,null).alive[2],false);
  assert.match(info(s,3),/5号与9号中有恶魔/);assert.doesNotMatch(info(s,8),/5号与9号中有恶魔/);
  assert.deepEqual(own(s,null).notes,[]);
});
