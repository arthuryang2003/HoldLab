'use strict';

// Geometry proposes shots; stronger opponents test a bounded set with the
// authoritative ball physics. A tested shot is only a plan, never a result.
const POOL_AI_UID='@pool-ai';
const DIFFICULTIES=['easy','normal','hard'];
const tuning={
  easy:{distances:[.31,.53],cuts:[0,.44,-.44],trials:0,jitter:.012,powerJitter:.20},
  normal:{distances:[.24,.40,.64],cuts:[0,.30,-.30],trials:12,jitter:.0018,powerJitter:.045},
  hard:{distances:[.19,.32,.50,.72],cuts:[0,.20,-.20,.45,-.45],trials:32,jitter:0,powerJitter:0},
};
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const vec=(x,z)=>({x,z});
const direction=(a,b)=>{
  const dist=Math.hypot(b.x-a.x,b.z-a.z);
  return dist>1e-6?{x:(b.x-a.x)/dist,z:(b.z-a.z)/dist,dist}:null;
};
const rotate=(v,a)=>vec(v.x*Math.cos(a)-v.z*Math.sin(a),v.x*Math.sin(a)+v.z*Math.cos(a));
const dot=(a,b)=>a.x*b.x+a.z*b.z;
const strokeSpeed=power=>.33+power*4.57;
const group=id=>id===0||id===8?null:id<8?'solid':'stripe';

function clearance(from,to,balls,skip){
  const v=direction(from,to);
  if(!v)return Infinity;
  let minimum=Infinity;
  for(const b of balls){
    if(b.id===0||b.id===skip||b.pocketed)continue;
    const rel=vec(b.x-from.x,b.z-from.z);
    const along=dot(rel,v);
    const nearest=clamp(along,0,v.dist);
    minimum=Math.min(minimum,Math.hypot(rel.x-v.x*nearest,rel.z-v.z*nearest));
  }
  return minimum;
}

function makePlanner({X,Z,R,D,DT,validCuePosition,step}){
  const pockets=[-X,0,X].flatMap(x=>[-Z,Z].map(z=>vec(x,z)));
  const onTable=p=>Math.abs(p.x)<=X-R&&Math.abs(p.z)<=Z-R;
  const capPower=v=>clamp((v-.33)/4.57,.04,1);
  // Prefer a reachable stance when two shots are otherwise similar.
  const reach=(p,v)=>Math.min(
    v.x?(X+Math.sign(v.x)*p.x)/Math.abs(v.x):Infinity,
    v.z?(Z+Math.sign(v.z)*p.z)/Math.abs(v.z):Infinity
  );
  const key=c=>[c.cue.x,c.cue.z,c.dx,c.dz,c.power].map(n=>n.toFixed(5)).join('/');
  const sorted=(candidates)=>candidates.sort((a,b)=>b.score-a.score);

  function potCandidates(balls,target,cue,tune,free){
    const result=[];
    for(const pocket of pockets){
      const out=direction(target,pocket);
      if(!out||clearance(target,pocket,balls,target.id)<D*.98)continue;
      const ghost=vec(target.x-out.x*D,target.z-out.z*D);
      if(!onTable(ghost))continue;
      const starts=free?tune.distances.flatMap(d=>tune.cuts.map(a=>{
        const v=rotate(out,a);return vec(ghost.x-d*v.x,ghost.z-d*v.z);
      })): [cue];
      for(const start of starts){
        if(free&&!validCuePosition(balls,start.x,start.z))continue;
        const v=direction(start,ghost),cut=v&&dot(v,out);
        if(!v||cut<.24||clearance(start,ghost,balls,target.id)<D*.98)continue;
        // Estimate a sufficient rolling speed before and after transfer. Severe
        // cuts need more pace but carry more cue-ball scratch risk.
        const objectSpeed=Math.sqrt(.60*out.dist)+.075;
        const needed=Math.sqrt((objectSpeed/(.975*cut))**2+.61*v.dist);
        const power=capPower(needed);
        const anglePenalty=(1-cut)*5;
        const score=8-anglePenalty-v.dist*.85-out.dist*.8-Math.max(0,needed-4.9)*2-reach(start,v)*.28;
        result.push({dx:v.x,dz:v.z,power,cue:start,score,target:target.id});
      }
    }
    return result;
  }

  function safetyCandidates(balls,targets,cue,free){
    const result=[];
    for(const target of targets){
      const starts=free?[cue,...[0,1,2,3,4,5,6,7].map(i=>vec(target.x+Math.cos(i*Math.PI/4)*.24,target.z+Math.sin(i*Math.PI/4)*.24))]:[cue];
      for(const start of starts){
        if(free&&!validCuePosition(balls,start.x,start.z))continue;
        const v=direction(start,target);
        if(!v)continue;
        // When a straight pot is not on, a legal contact is better than blindly shooting at a pocket.
        const ghost=vec(target.x-v.x*D,target.z-v.z*D);
        if(!onTable(ghost)||clearance(start,ghost,balls,target.id)<D*.98)continue;
        result.push({dx:v.x,dz:v.z,power:capPower(Math.sqrt(.69*v.dist)+.31),cue:start,score:1-v.dist*.6-reach(start,v)*.28,target:target.id});
      }
    }
    if(!free){
      for(const target of targets)for(const [axis,wall] of [['x',X-R],['x',R-X],['z',Z-R],['z',R-Z]]){
        const mirror={...target,[axis]:2*wall-target[axis]};
        const ratio=(wall-cue[axis])/(mirror[axis]-cue[axis]);
        if(!(ratio>0&&ratio<1))continue;
        const rail=vec(cue.x+(mirror.x-cue.x)*ratio,cue.z+(mirror.z-cue.z)*ratio);
        if(axis==='x'?Math.abs(rail.z)>Z-.08:Math.abs(rail.x)>X-.08||Math.abs(rail.x)<.08)continue;
        if(clearance(cue,rail,balls,target.id)<D||clearance(rail,target,balls,target.id)<D)continue;
        const a=direction(cue,rail),b=direction(rail,target);
        if(!a||!b)continue;
        result.push({dx:a.x,dz:a.z,power:capPower(Math.sqrt(.62*a.dist+(Math.sqrt(.62*b.dist)+.30)**2/.8**2)),
          cue,score:-.4-(a.dist+b.dist)*.3,target:target.id});
      }
    }
    return result;
  }

  function outcome(balls,candidate,targets,own,shape){
    const copy=balls.map(b=>({...b,vx:0,vz:0}));
    const cue=copy[0],v=strokeSpeed(candidate.power);
    Object.assign(cue,{x:candidate.cue.x,z:candidate.cue.z,vx:candidate.dx*v,vz:candidate.dz*v,pocketed:false});
    const stroke={first:null,potted:[]};
    for(let i=0;i<Math.ceil(16/DT);i++){
      step(copy,stroke);
      if(!copy.some(b=>!b.pocketed&&(b.vx!==0||b.vz!==0)))break;
    }
    const foul=stroke.potted.includes(0)||!targets.includes(stroke.first);
    if(stroke.potted.includes(8))return !foul&&targets[0]===8?100:-100;
    if(foul)return -15-(stroke.potted.includes(0)?3:0);
    const assigned=own||group(stroke.potted.find(id=>id!==0&&id!==8)??0);
    const pocketedOwn=stroke.potted.filter(id=>group(id)===assigned).length;
    const pocketedOpp=stroke.potted.length-pocketedOwn;
    if(!pocketedOwn||!shape)return 2+pocketedOwn*12-pocketedOpp*2;
    const left=copy.filter(b=>!b.pocketed&&group(b.id)===assigned);
    const options=left.length?left:copy.filter(b=>b.id===8&&!b.pocketed);
    // Predict leave for the next object ball using the actual stopped cue ball.
    const next=options.flatMap(b=>potCandidates(copy,b,cue,tuning.hard,false));
    return 2+pocketedOwn*12-pocketedOpp*2+Math.max(0,...next.map(c=>c.score))*.36;
  }

  return function plan({balls,targets,own,difficulty,free=false},random=Math.random){
    const tune=tuning[difficulty]||tuning.normal;
    const legal=balls.filter(b=>!b.pocketed&&targets.includes(b.id));
    let cue=vec(balls[0].x,balls[0].z);
    if(free&&!validCuePosition(balls,cue.x,cue.z)){
      for(let i=0;i<99;i++){
        const point=vec(-1.1+(i%11)*.22,-.50+Math.floor(i/11)*.125);
        if(validCuePosition(balls,point.x,point.z)){cue=point;break;}
      }
    }
    const pots=sorted(legal.flatMap(b=>potCandidates(balls,b,cue,tune,free)));
    const safeties=sorted(safetyCandidates(balls,legal,cue,free));
    const center=legal[0]&&direction(cue,legal[0]);
    const fallback={dx:center?.x??(cue.x>0?-1:1),dz:center?.z??0,power:.58,cue,score:-5};
    const best=pots[0]||safeties[0]||fallback;
    let chosen=best;
    if(tune.trials){
      const candidates=[];
      const used=new Set();
      const enqueue=c=>{const id=key(c);if(!used.has(id)){used.add(id);candidates.push(c);}};
      // Vary destinations before spending the budget on minor aim/power changes.
      const byTarget=new Set();
      for(const c of pots){
        if(byTarget.has(c.target))continue;
        byTarget.add(c.target);enqueue(c);
        if(byTarget.size>=(difficulty==='hard'?6:4))break;
      }
      for(const c of safeties.slice(0,3))enqueue(c);
      const options=pots.length?pots:safeties.length?safeties:[fallback];
      for(const c of options.slice(0,difficulty==='hard'?8:5)){
        enqueue(c);
        enqueue({...c,power:clamp(c.power*1.14,.04,1)});
        if(difficulty==='hard'){
          enqueue({...c,power:clamp(c.power*.93,.04,1)});
          const angle=.0035;
          for(const a of [-angle,angle]){
            const v=rotate(vec(c.dx,c.dz),a);
            enqueue({...c,dx:v.x,dz:v.z});
          }
        }
      }
      enqueue(fallback);
      let value=-Infinity;
      for(const c of candidates.slice(0,tune.trials)){
        const rank=outcome(balls,c,targets,own,difficulty==='hard')+c.score*.12;
        if(rank>value){value=rank;chosen=c;}
      }
    }
    const aim=rotate(vec(chosen.dx,chosen.dz),tune.jitter?(random()*2-1)*tune.jitter:0);
    const power=clamp(chosen.power*(1+(tune.powerJitter?(random()*2-1)*tune.powerJitter:0)),.04,1);
    return {x:chosen.cue.x,z:chosen.cue.z,dx:aim.x,dz:aim.z,power};
  };
}

module.exports={POOL_AI_UID,DIFFICULTIES,makePlanner,strokeSpeed};
