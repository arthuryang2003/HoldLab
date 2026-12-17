'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {FogbellTable,createTable}=require('../src/games/fogbell/server');
const {presets}=require('../src/games/fogbell/scripts');

function clock(){
  let at=1000,id=0;
  const jobs=new Map();
  return {now:()=>at,rng:()=>.99999,jobs,setTimer(fn,ms){jobs.set(++id,{fn,at:at+ms});return id;},clearTimer:i=>jobs.delete(i),
    elapse(ms){
      const end=at+ms;
      for(;;){
        const next=[...jobs].filter(([,job])=>job.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next)break;
        const [key,job]=next;jobs.delete(key);at=job.at;job.fn();
      }
      at=end;
    }};
}
const member=i=>({clientUid:`player-${i}`,nickname:`队员${i+1}`});
const uid=i=>member(i).clientUid;
const roles=['blade','sounder','shrouder','keeper','watcher'];
const durations={night:5,discussion:10,vote:5};
function setup({cards=roles}={}){
  const time=clock(),frames=[];
  const table=new FogbellTable(msg=>frames.push(msg),time);
  assert.ok(table.configure({script:{...presets[0],seats:5,roles:cards,phaseSeconds:durations}}));
  const profiles=new Map();
  for(let i=0;i<5;i++){
    const player=member(i);profiles.set(player.clientUid,player);assert.ok(table.enter(player,i));
  }
  assert.ok(table.start());
  assert.deepEqual(table.roles.slice(0,5),cards);
  const send=(seat,kind,props={})=>table.act(uid(seat),{kind,roundId:table.roundId,revision:table.revision,...props});
  const view=i=>table.view(i==null?null:uid(i));
  return {table,time,send,view,frames,profiles};
}

test('simultaneous night, guarded attack, tie vote, and blade exile',()=>{
  const {table,view,send}=setup();
  assert.equal(send(0,'night',{target:1}),false);
  assert.ok(send(0,'night'));
  assert.ok(send(1,'night',{target:0}));
  assert.ok(send(2,'night',{target:1}));
  assert.ok(send(3,'night',{target:1}));
  assert.equal(table.phase,'night');
  assert.ok(send(4,'night'));
  assert.equal(table.phase,'day');
  assert.match(view(1).notes[0].text,/没有明确线索/);
  assert.equal(view().notes.length,0);
  for(let i=0;i<5;i++)assert.ok(send(i,'ready'));
  assert.equal(send(0,'vote',{target:0}),false);
  for(const [seat,target] of [[0,1],[1,0],[2,1],[3,0],[4,2]])assert.ok(send(seat,'vote',{target}));
  assert.equal(table.round,2);
  assert.match(view().history.at(-1).text,/平票/);
  assert.equal(send(0,'night',{target:2}),false);
  assert.ok(send(0,'night',{target:1}));
  assert.ok(send(3,'night',{target:1}));
  for(const seat of [1,2,4])assert.ok(send(seat,'night'));
  assert.equal(view().seats[1].alive,true);
  for(let i=0;i<5;i++)assert.ok(send(i,'ready'));
  for(const [seat,target] of [[0,1],[1,0],[2,1],[3,0],[4,0]])assert.ok(send(seat,'vote',{target}));
  assert.equal(view().winner,'light');
  assert.equal(view().seats[0].alive,false);
  assert.deepEqual(view().roles.slice(0,5),roles);
});

test('whispers are private in live, paused, and waiting phases and excluded from saves',()=>{
  const {table,send,view,frames,profiles}=setup();
  for(const phase of ['night','paused','waiting']){
    if(phase==='paused')assert.ok(table.pause(true));
    if(phase==='waiting')assert.ok(table.end());
    assert.ok(send(0,'whisper',{target:2,text:phase}));
    assert.equal(view(0).messages.at(-1).text,phase);
    assert.deepEqual(view(0).messages,view(2).messages);
    assert.deepEqual(view(4).messages,[]);
    assert.deepEqual(view().messages,[]);
    assert.deepEqual(frames.at(-1),{privateTo:[uid(0),uid(2)]});
    const save=table.exportSave();
    assert.equal('messages' in save,false);
    const restored=new FogbellTable();
    assert.ok(restored.restoreSave(save,profiles));
    assert.ok(restored.setConnected(uid(0),true));
    assert.deepEqual(restored.view(uid(0)).messages,[]);
  }
  assert.ok(send(0,'whisper',{target:1,text:'不同阵营也可发送'}));
  assert.equal(view(1).messages.at(-1).from,0);
});

test('unattended phases advance and the fifth vote ends the game',()=>{
  const {time,view}=setup();
  time.elapse(5*(durations.night+durations.discussion+durations.vote)*1000);
  assert.equal(view().phase,'finished');
  assert.equal(view().round,5);
  assert.equal(view().winner,'fog');
  assert.equal(view().history.length,10);
  assert.equal(time.jobs.size,0);
});

test('second night strike gives fog parity',()=>{
  const {time,view,send}=setup();
  time.elapse((durations.night+durations.discussion+durations.vote)*1000);
  assert.ok(send(0,'night',{target:4}));
  time.elapse(durations.night*1000);
  assert.equal(view().winner,'fog');
  assert.equal(view().seats[4].alive,false);
  assert.deepEqual(view(4).choices,[]);
});

test('practice fills empty seats and lets a single human end the night',()=>{
  const table=createTable(()=>{}, {practice:true});
  assert.ok(table.enter(member(0),0));
  assert.ok(table.start());
  assert.equal(table.view(uid(0)).seats.filter(seat=>seat.bot).length,table.config.script.seats-1);
  assert.ok(table.act(uid(0),{kind:'night',roundId:table.roundId,revision:table.revision}));
  assert.equal(table.phase,'day');
  table.end();
});
test('meddling hides the inspected faction, while tracking reports use of an action',()=>{
  const {send,view}=setup({cards:['blade','sounder','ringer','archivist','watcher']});
  assert.ok(send(0,'night'));
  assert.ok(send(1,'night',{target:0}));
  assert.ok(send(2,'night',{target:0}));
  assert.ok(send(3,'night',{target:2}));
  assert.ok(send(4,'night'));
  assert.match(view(1).notes[0].text,/没有明确线索/);
  assert.match(view(3).notes[0].text,/3号当夜使用了行动/);
  assert.deepEqual(view(2).notes,[]);
  assert.equal('roles' in view(),false);
});

test('restoring a paused night preserves submissions and starts with offline players',()=>{
  const {table,send,profiles}=setup();
  assert.ok(send(1,'night',{target:0}));
  assert.ok(table.pause(true));
  const restored=new FogbellTable(()=>{},clock());
  assert.ok(restored.restoreSave(table.exportSave(),profiles));
  assert.equal(restored.view(uid(1)).selfSeat,-1);
  assert.equal(restored.pause(false),false);
  for(let i=0;i<5;i++)assert.ok(restored.setConnected(uid(i),true));
  assert.ok(restored.pause(false));
  assert.equal(restored.view(uid(1)).submitted,true);
  assert.equal(restored.view(uid(0)).submitted,false);
  assert.equal(restored.view(uid(0)).remainingMs,durations.night*1000);
  restored.end();
});

test('a submitted target is only echoed to its seat and expires with the phase',()=>{
  const {table,view,send}=setup();
  assert.ok(send(1,'night',{target:3}));
  assert.equal(view(1).confirmedTarget,3);
  assert.equal(view(2).confirmedTarget,undefined);
  assert.equal(view().confirmedTarget,undefined);
  assert.equal(send(1,'night',{target:2}),false);
  table.advance();
  assert.equal(view(1).confirmedTarget,undefined);
});
