// All Mahjong surfaces observe the same local arrival timestamp. No renderer
// consults the private hand or the wall's private tile sequence.
const stamps=new WeakMap();
const clamp01=n=>Math.min(1,Math.max(0,n));
const elapsed=(started, now, duration)=>started==null?1:clamp01((now-started)/duration);
const validTile=code=>typeof code==='string'&&/^(?:[mps][0-9]|z[1-7])$/.test(code);
export const STICK_MS=590;
export const REVEAL_MS=1370;
export const presentationHandKey=s=>`${s.floorId??0}/${s.roundId}/${s.handNumber}/${s.honba??0}`;
export const publicWinnerTiles=result=>[
  ...(result.hand??[]).filter(validTile).map(code=>({code,winning:false})),
  ...(validTile(result.winTile)?[{code:result.winTile,winning:true}]:[])
];
const resultKey=r=>`${r.winner}/${r.from}/${r.winTile??''}`;

export function makeMahjongTimeline({now=()=>performance.now(),reduced=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false}={}){
  const sticks=new Map(),winners=new Map();
  let previous=null,key=null;
  function update(view){
    if(previous===view)return;
    const nextKey=presentationHandKey(view);
    const same=key===nextKey&&previous?.phase==='playing'&&view.phase==='playing';
    const live=same&&view.reconnected!==true&&view.revision>previous.revision;
    if(key!==nextKey||view.phase==='waiting'||view.reconnected===true){sticks.clear();winners.clear();}
    key=nextKey;
    const stamp=stamps.get(view)??now();stamps.set(view,stamp);
    if(view.game==='shanghai')sticks.clear();
    else for(let seat=0;seat<4;seat++){
      if(!view.seats[seat]?.riichi||view.phase==='waiting'){sticks.delete(seat);continue;}
      if(!sticks.has(seat))sticks.set(seat,live&&!previous.seats[seat]?.riichi?stamp:null);
    }
    if(!view.settling&&view.phase!=='finished')winners.clear();
    else for(const result of view.result??[]){
      if(!Number.isInteger(result.winner)||result.winner<0||result.winner>=4)continue;
      const id=resultKey(result);
      const existing=winners.get(id);
      const start=existing?existing.start:live&&view.settling?stamp:null;
      winners.set(id,{result,start});
    }
    previous=view;
  }
  function frame(time=now()){
    const still=reduced();
    const placed=[...sticks].map(([seat,start])=>({seat,progress:elapsed(still?null:start,time,STICK_MS)}));
    const revealed=[...winners.values()].map(({result,start})=>{
      const tiles=publicWinnerTiles(result),progress=elapsed(still?null:start,time,REVEAL_MS);
      return {seat:result.winner,result,tiles,progress,tileRaised:tiles.some(tile=>tile.winning)&&progress>.61,
        flowers:result.yaku?.includes('八花齐')??false};
    });
    return {sticks:placed,winners:revealed,
      moving:placed.some(s=>s.progress<1)||revealed.some(w=>w.progress<1),
      delay:Math.max(0,...revealed.map(w=>(1-w.progress)*REVEAL_MS))};
  }
  return {update,frame};
}

export function riichiStickPose(progress,center,start){
  const t=clamp01(progress),ease=1-(1-t)**2;
  return {z:start+(center-start)*ease,lift:Math.sin(t*Math.PI)*.25,twist:(1-t)*.12};
}

export function winningTilePose(progress,index,winning){
  const gap=Math.min(.18,index*.014), tip=clamp01((progress-gap)/.59);
  const raised=winning?clamp01((progress-.61)/.22):0;
  return {angle:1.16*(1-tip)**2,lift:(1-tip)*.072+raised*.092,gold:raised>0};
}
