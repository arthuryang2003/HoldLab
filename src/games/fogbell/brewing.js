(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./wiki'));
  else root.FogBrewing=factory(root.HoldLabWiki);
})(globalThis,function(wiki){
  'use strict';
  const entries={
    townsfolk:[
      ['chef','厨师','首夜得知环桌中相邻且同为邪恶的座位对数。'],
      ['empath','共情者','每夜得知左右最近的两名活人中有几名邪恶者。'],
      ['fortune_teller','占卜师','每夜选两人，得知其中是否有恶魔；一名固定善良玩家也会呈阳性。'],
      ['investigator','调查员','首夜得知两人中有一人是哪种爪牙，或得知没有爪牙。'],
      ['librarian','图书管理员','首夜得知两人中有一人是哪种外来者，或得知没有外来者。'],
      ['mayor','镇长','若仅剩三人且当天无人受处决，善良方胜。夜间濒死时，可能由他人代死。'],
      ['monk','僧侣','从第二夜起，每夜保护另一人免受恶魔能力伤害。'],
      ['ravenkeeper','守鸦人','在死亡当夜选一人，得知其角色。可选死者。'],
      ['slayer','猎手','白天限一次，当众选一人；若其为恶魔则将其杀死。'],
      ['soldier','士兵','不受恶魔能力的伤害。'],
      ['undertaker','送葬者','从第二夜起，得知刚过去的白天因处决死亡者的角色。'],
      ['virgin','贞洁者','首次被提名时，若提名者是镇民，立即处决提名者。'],
      ['washerwoman','洗衣妇','首夜得知两名玩家与一个镇民角色，其中一人是该角色。']
    ],outsider:[
      ['butler','管家','每夜另选一人为主人。次日只有主人投票时，你才能投票。'],
      ['drunk','酒鬼','自认是一个镇民，但实际没有那项技能。'],
      ['recluse','陌客','可能被视为邪恶、爪牙或恶魔，死亡后仍可能如此。'],
      ['saint','圣徒','若因处决死亡，你的阵营立即落败。']
    ],minion:[
      ['baron','男爵','设置时外来者增加两名、镇民减少两名。'],
      ['poisoner','投毒者','每夜选一人，使其中毒至下一个黄昏。'],
      ['scarlet_woman','红唇女郎','若恶魔死亡前至少有五人存活，你接任恶魔。'],
      ['spy','间谍','每夜可看魔典。可能被视为善良、镇民或外来者，死亡后仍可能如此。']
    ],demon:[['imp','小恶魔','从第二夜起，每夜选一人令其死亡。若杀死自己，由一名存活爪牙接任。']]
  };
  const roles=Object.freeze(Object.fromEntries(Object.entries(entries).flatMap(([category,rows])=>
    rows.map(([id,name,ability])=>[id,Object.freeze({id,name,ability,category})]))));
  const ids=Object.freeze(Object.keys(roles));
  const base=Object.freeze({5:[3,0],6:[3,1],7:[5,0],8:[5,1],9:[5,2]});
  const known=id=>typeof id==='string'&&Object.hasOwn(roles,id);
  function canonicalId(input){
    if(known(input))return input;
    const id=wiki?.entry(input)?.id;
    return known(id)?id:null;
  }
  function pool(reference){
    const source=reference?.roles;
    if(!Array.isArray(source)||source.length===0||source.length>ids.length)return null;
    const result=source.map(r=>r&&typeof r==='object'&&!r.effect&&!r.activeNights?canonicalId(r.id):null);
    return result.includes(null)||new Set(result).size!==result.length?null:result;
  }
  function canonicalList(input){
    if(!Array.isArray(input)||input.length>ids.length)return null;
    const result=input.map(canonicalId);
    return result.includes(null)||new Set(result).size!==result.length?null:result;
  }
  const cat=(list,category)=>list.filter(id=>roles[id].category===category);
  const good=id=>['townsfolk','outsider'].includes(roles[id]?.category);
  function shuffle(values,rng){
    const out=[...values];
    for(let i=out.length-1;i>0;i--){const j=pickIndex(i+1,rng);[out[i],out[j]]=[out[j],out[i]];}
    return out;
  }
  const pickIndex=(n,rng)=>Math.min(n-1,Math.max(0,Math.floor(rng()*n)));
  function subsets(list,n){
    if(n===0)return [[]];
    return list.flatMap((id,i)=>subsets(list.slice(i+1),n-1).map(tail=>[id,...tail]));
  }
  function plan(input,n,rng=Math.random){
    if(!Number.isInteger(n)||!Object.hasOwn(base,n))throw Error('请选择 5–9 人。');
    const list=canonicalList(input);
    if(!list)throw Error('候选含重复编号或未支持角色；请只选暗流涌动角色。');
    if(!list.includes('imp'))throw Error('请加入小恶魔。');
    const towns=cat(list,'townsfolk'), outsiders=cat(list,'outsider'), minions=cat(list,'minion');
    if(!minions.length)throw Error('请至少加入一名爪牙。');
    const bluffCount=n>=7?3:0, feasible=[];
    for(const minion of minions){
      const delta=minion==='baron'?2:0,t=base[n][0]-delta,o=base[n][1]+delta;
      for(const selected of subsets(outsiders,o)){
        const drink=Number(selected.includes('drunk'));
        if(towns.length>=t+drink&&towns.length-t+outsiders.length-o-drink>=bluffCount)feasible.push({minion,t,selected});
      }
    }
    if(!feasible.length)throw Error(`无法组成 ${n} 人阵容。请补充镇民或外来者；男爵入场须额外两名外来者，酒鬼和 7–9 人局需预留善良身份。`);
    const {minion,t,selected}=feasible[pickIndex(feasible.length,rng)];
    const townOrder=shuffle(towns,rng), dealt=[...townOrder.slice(0,t),...selected,minion,'imp'];
    const drunkAs=selected.includes('drunk')?townOrder[t]:null;
    const bluffs=shuffle(list.filter(id=>good(id)&&!dealt.includes(id)&&id!==drunkAs),rng).slice(0,bluffCount);
    return {roles:shuffle(dealt,rng),drunkAs,bluffs};
  }
  function validateDeal(input,deal){
    const list=canonicalList(input), dealt=deal?.roles,n=dealt?.length;
    if(!list||!Array.isArray(dealt)||!Object.hasOwn(base,n)||new Set(dealt).size!==n||dealt.some(id=>!known(id)||!list.includes(id)))return false;
    const minions=cat(dealt,'minion'),delta=minions.includes('baron')?2:0;
    if(!dealt.includes('imp')||minions.length!==1||cat(dealt,'townsfolk').length!==base[n][0]-delta||cat(dealt,'outsider').length!==base[n][1]+delta)return false;
    const {drunkAs,bluffs}=deal;
    if(dealt.includes('drunk')?(!known(drunkAs)||roles[drunkAs].category!=='townsfolk'||!list.includes(drunkAs)||dealt.includes(drunkAs)):drunkAs!==null)return false;
    return Array.isArray(bluffs)&&bluffs.length===(n>=7?3:0)&&new Set(bluffs).size===bluffs.length&&
      bluffs.every(id=>known(id)&&good(id)&&list.includes(id)&&!dealt.includes(id)&&id!==drunkAs);
  }
  function generate(n,rng=Math.random){
    if(!Number.isInteger(n)||!Object.hasOwn(base,n))throw Error('请选择 5–9 人。');
    const candidate=[...shuffle(cat(ids,'townsfolk'),rng).slice(0,8+pickIndex(4,rng)),
      ...shuffle(cat(ids,'outsider'),rng).slice(0,n===9?4:3+pickIndex(2,rng)),
      ...shuffle(cat(ids,'minion'),rng).slice(0,2+pickIndex(3,rng)),'imp'];
    plan(candidate,n,()=>0.5);
    return ids.filter(id=>candidate.includes(id));
  }
  return Object.freeze({ids,roles,canonicalId,pool,plan,generate,validateDeal});
});
