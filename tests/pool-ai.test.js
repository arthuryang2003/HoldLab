'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PoolTable,rack,step,validCuePosition}=require('../src/games/pool/table');
const {createTable}=require('../src/games/pool/server');
const {POOL_AI_UID,makePlanner,strokeSpeed}=require('../src/games/pool/ai');

const human={clientUid:'human',nickname:'真人',avatar:'fox'};
const token=d=>({roundId:d.roundId,revision:d.revision,confirmRestart:false});
const act=(d,uid,action,fields={})=>d.act(uid,{...token(d),action,...fields});
function setup(t,{practice=false,difficulty='hard',slot=0}={}){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  const published=[];
  const d=createTable(()=>published.push([d.view(human.clientUid),d.view('spectator')]),{practice});
  t.after(()=>d.destroy());
  assert.ok(d.enter(human,slot));
  assert.ok(d.configureHeld({mode:'ai',difficulty},token(d)));
  assert.ok(d.start());
  return {d,published,tick:ms=>t.mock.timers.tick(ms)};
}
function blackBall(d){
  for(const b of d.balls)if(b.id!==0&&b.id!==8)b.pocketed=true;
  Object.assign(d.balls[0],{x:0,z:0});
  Object.assign(d.balls[8],{x:0,z:.34});
  d.groups=['solid','stripe'];
}
function scratch(d){
  assert.ok(act(d,human.clientUid,'shoot',{dx:0,dz:-1,power:.64}));
  d.advance(4000);
  assert.equal(d.foul,true);
  assert.deepEqual(d.ballInHand,{seat:1,holding:false});
}
function advanceAI(tick){for(const delay of [420,220,380,330,450])tick(delay);}

test('local and friend AI modes use one physical cue, logical human first, and a virtual opponent',()=>{
  for(const practice of [false,true]){
    const d=createTable(()=>{},{practice});
    try{
      assert.ok(d.enter(human,1));
      assert.equal(d.configureHeld({mode:'ai',difficulty:'invalid'},token(d)),false);
      assert.ok(d.configureHeld({mode:'ai'},token(d)));
      assert.deepEqual(d.config,{mode:'ai',difficulty:'normal'});
      assert.equal(d.configureHeld({mode:'ai'},token(d)),false);
      assert.ok(d.configureHeld({mode:'ai',difficulty:'easy'},token(d)));
      assert.equal(d.enter({clientUid:'peer'},0),false);
      assert.equal(d.occupied,1);
      assert.deepEqual(d.seats,[null,'human']);
      assert.deepEqual([...d.members.keys()],['human']);
      assert.equal(d.ready,true);
      assert.ok(d.start());
      assert.equal(d.turn,0);
      const view=d.view('human');
      assert.equal(view.selfSeat,0);
      assert.equal(view.localDuel,false);
      assert.equal(view.canShoot,true);
      assert.equal(view.seats[0].uid,'human');
      assert.deepEqual(view.seats[1],{uid:POOL_AI_UID,name:'电脑',avatar:'fox',isAI:true});
      assert.equal(d.view(POOL_AI_UID).selfSeat,-1);
      assert.equal(act(d,POOL_AI_UID,'shoot',{dx:1,dz:0,power:.5}),false);
      assert.equal(d.configureHeld({mode:'ai',difficulty:'hard'},token(d)),false);
      assert.equal(d.configure({mode:'ai',difficulty:'hard'}),false);
    }finally{d.destroy();}
  }
});

test('AI places the earned free cue, publishes aim and charge, and wins with a legal black',t=>{
  const {d,tick,published}=setup(t,{slot:1});
  blackBall(d);scratch(d);
  assert.equal(d.view('human').canPlaceCue,false);
  assert.equal(d.view('human').canShoot,false);
  assert.equal(act(d,'human','cue_pickup'),false);
  assert.equal(act(d,POOL_AI_UID,'cue_pickup'),false);
  tick(420);
  assert.deepEqual(d.ballInHand,{seat:1,holding:true});
  let current=d.view('human');
  assert.equal(current.aim,null);
  tick(220);
  current=d.view('human');
  assert.ok(current.cuePreview);
  assert.ok(validCuePosition(d.balls,current.cuePreview.x,current.cuePreview.z));
  assert.deepEqual(current.cuePreview,d.view('spectator').cuePreview);
  const placement=current.cuePreview;
  tick(380);
  current=d.view('human');
  assert.equal(current.ballInHand,null);
  assert.equal(current.cuePreview,null);
  assert.deepEqual({x:current.balls[0].x,z:current.balls[0].z},placement);
  assert.equal(current.aim.uid,POOL_AI_UID);
  assert.equal(current.aim.power,0);
  tick(330);
  const aim=d.view('human').aim;
  assert.ok(aim.power>0&&aim.power<=1);
  tick(450);
  assert.equal(d.shots,2);
  assert.equal(d.moving,true);
  assert.equal(d.view('human').aim,null);
  assert.equal(d.shot.uid,POOL_AI_UID);
  assert.equal(d.shot.power,aim.power);
  assert.throws(()=>d.exportSave(),/停稳/);
  d.advance(4000);
  assert.equal(d.stroke.first,8);
  assert.deepEqual(d.potted,[8]);
  assert.equal(d.phase,'finished');
  assert.equal(d.winner,1);
  assert.equal(d.foul,false);
  for(const [player,spectator] of published){
    for(const field of ['balls','ballInHand','cuePreview','aim','shot','turn'])assert.deepEqual(player[field],spectator[field]);
  }
  assert.ok(published.some(([v])=>v.ballInHand===null&&v.cuePreview===null&&v.shots===1));
  const save=d.exportSave();
  assert.equal(save.shot.uid,undefined);
  assert.equal(JSON.stringify(save).includes(POOL_AI_UID),false);
  assert.deepEqual(save.seats,[null,'human']);
  const copy=new PoolTable(()=>{});
  t.after(()=>copy.destroy());
  assert.ok(copy.restoreSave(save,new Map([['human',human]])));
  assert.equal(copy.view('human').winner,1);
  assert.equal(copy.view('human').seats[1].isAI,true);
  assert.ok(d.configureHeld({mode:'ai',difficulty:'normal'},token(d)));
  assert.equal(d.phase,'waiting');
  assert.equal(d.start(),true);
  assert.equal(d.turn,0);
});

test('AI turn clears temporary previews on pause and waits on reconnect and saved-game resume',t=>{
  const {d,tick}=setup(t);
  blackBall(d);scratch(d);
  tick(420);tick(220);
  assert.ok(d.view('human').cuePreview);
  assert.ok(d.pause(true));
  assert.equal(d.view('human').cuePreview,null);
  assert.ok(d.pause(false));
  tick(420);tick(220);tick(380);tick(330);
  assert.ok(d.view('human').aim?.power>0);
  assert.ok(d.setConnected('human',false));
  assert.equal(d.view('human').aim,null);
  tick(2000);
  assert.equal(d.shots,1);
  assert.ok(d.setConnected('human',true));
  const save=d.exportSave();
  assert.equal(save.config.difficulty,'hard');
  assert.equal(Object.hasOwn(save,'aim'),false);
  assert.equal(Object.hasOwn(save,'cuePreview'),false);
  const copy=new PoolTable(()=>{});
  t.after(()=>copy.destroy());
  const roster=new Map([['human',human]]);
  assert.throws(()=>copy.restoreSave({...save,config:{mode:'ai',difficulty:'extreme'}},roster),/无效/);
  assert.throws(()=>copy.restoreSave({...save,seats:['human',POOL_AI_UID]},new Map([...roster,[POOL_AI_UID,{clientUid:POOL_AI_UID}]])),/无效/);
  assert.ok(copy.restoreSave(save,roster));
  assert.ok(copy.paused);
  assert.equal(copy.turn,1);
  assert.equal(copy.canResume(),false);
  assert.equal(copy.pause(false),false);
  d.destroy();
  assert.ok(copy.setConnected('human',true));
  tick(2000);
  assert.equal(copy.shots,1);
  assert.ok(copy.pause(false));
  tick(420);tick(330);tick(450);
  assert.equal(copy.shots,2);
  assert.equal(d.shots,1);
  copy.advance(4000);
  assert.equal(copy.winner,1);
});

test('restoring a lifted free cue replays placement without another human and reset cancels the old AI round',t=>{
  const {d,tick}=setup(t);
  blackBall(d);scratch(d);
  tick(420);tick(220);
  const save=d.exportSave();
  assert.deepEqual(save.ballInHand,{seat:1,holding:true});
  assert.ok(d.end());
  assert.ok(d.start());
  tick(2000);
  assert.equal(d.shots,0);
  assert.equal(d.turn,0);
  assert.equal(d.view('human').aim,null);
  const copy=new PoolTable(()=>{});
  t.after(()=>copy.destroy());
  assert.ok(copy.restoreSave(save,new Map([['human',human]])));
  assert.equal(copy.view('human').cuePreview,null);
  assert.ok(copy.setConnected('human',true));
  assert.ok(copy.pause(false));
  advanceAI(tick);
  copy.advance(4000);
  assert.equal(copy.winner,1);
  assert.equal(copy.shots,2);
});

test('difficulty changes accuracy and power on medium and long cuts without mutating the live table',()=>{
  const R=.028575,DT=1/240;
  const plan=makePlanner({X:1.27,Z:.635,R,D:2*R,DT,validCuePosition,step});
  const scenarios=[
    {cue:[-.6,.2],target:[.18,.27],pot:[false,true,true]},
    {cue:[-.9,-.4],target:[.59,.1],pot:[false,false,true]},
  ];
  for(const {cue,target,pot} of scenarios){
    const balls=rack();
    for(const b of balls)if(b.id!==0&&b.id!==8)b.pocketed=true;
    [balls[0].x,balls[0].z]=cue;[balls[8].x,balls[8].z]=target;
    const original=structuredClone(balls),powers=[];
    for(const [i,difficulty] of ['easy','normal','hard'].entries()){
      const {dx,dz,power}=plan({balls,targets:[8],own:'stripe',difficulty},()=>.99);
      assert.deepEqual(balls,original);
      assert.ok(Math.abs(Math.hypot(dx,dz)-1)<1e-8);
      powers.push(power);
      const simulated=structuredClone(balls),shot={first:null,potted:[]},v=strokeSpeed(power);
      Object.assign(simulated[0],{vx:v*dx,vz:v*dz});
      for(let n=0;n<16/DT;n++){
        step(simulated,shot);
        if(!simulated.some(b=>b.vx||b.vz))break;
      }
      assert.equal(shot.first,8);
      assert.equal(shot.potted.includes(8),pot[i],difficulty);
      assert.equal(shot.potted.includes(0),false);
    }
    assert.equal(new Set(powers).size,3);
  }
});

test('AI keeps the turn from its own color and queues exactly one next shot',t=>{
  const {d,tick}=setup(t);
  blackBall(d);
  Object.assign(d.balls[8],{x:.82,z:-.48});
  Object.assign(d.balls[12],{x:0,z:.34,pocketed:false});
  scratch(d);
  advanceAI(tick);
  d.advance(4000);
  assert.equal(d.shots,2);
  assert.equal(d.turn,1);
  assert.equal(d.foul,false);
  assert.equal(d.phase,'playing');
  assert.ok(d.potted.includes(12));
  tick(420);tick(330);tick(450);
  assert.equal(d.shots,3);
  tick(2000);
  assert.equal(d.shots,3);
});
