(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./scripts'));
  else root.HoldLabNarration=factory(root.FogScripts);
})(globalThis,function(scripts){
  'use strict';
  // Keys are explicit, local effects. A role ID, team name or prose is never a rule.
  const keysByEffect=new Map(Object.values(scripts.roles).map(r=>[r.ability,r.id]));
  const labels=Object.freeze({strike:'夜间袭击',covert:'干扰调查',mask:'遮掩阵营',inspect:'调查阵营',guard:'夜间守护',track:'查验行动',none:'无夜间技能'});
  const fail=error=>({ok:false,error});
  function fromEffects(reference){
    const indices=[],keys=[];
    for(const [index,role] of (reference?.roles??[]).entries()){
      const key=keysByEffect.get(role.effect);
      if(key){indices.push(index);keys.push(key);}
    }
    if(indices.length<5||indices.length>9)return null;
    return {indices,keys};
  }

  // Select only explicitly supplied rules. Preserve source order within each group.
  function autoPlan(reference,minimum=5,size=null){
    if(!Array.isArray(reference?.roles)||!Number.isInteger(minimum)||minimum<5||minimum>9)return null;
    if(size!==null&&(!Number.isInteger(size)||size<minimum||size>9))return null;
    const candidates=[],unique=new Set(),ids=new Set();
    for(const [index,role] of reference.roles.entries()){
      const key=keysByEffect.get(role.effect);
      if(!key||key==='blade'&&role.activeNights&&!role.activeNights.some(n=>n>=2))continue;
      if(key!=='watcher'&&unique.has(key)||role.id&&ids.has(role.id))continue;
      unique.add(key);if(role.id)ids.add(role.id);
      candidates.push({index,key});
    }
    const leader=candidates.find(c=>c.key==='blade');
    if(!leader)return null;
    for(let n=size??Math.min(9,candidates.length);n>=(size??minimum);n--){
      const picked=[leader];
      let fog=1;
      for(const candidate of candidates){
        if(picked.length===n)break;
        if(candidate===leader)continue;
        if(scripts.roles[candidate.key].team==='fog'){
          if((fog+1)*2>=n)continue;
          fog++;
        }
        picked.push(candidate);
      }
      if(picked.length!==n)continue;
      picked.sort((a,b)=>a.index-b.index);
      const plan={indices:picked.map(c=>c.index),keys:picked.map(c=>c.key)};
      if(compile(reference,{...plan,test:false}).ok)return plan;
    }
    return null;
  }
  function summary(reference){
    const rows=reference.roles;
    const supported=rows.filter(role=>keysByEffect.has(role.effect)).length;
    const unknown=rows.filter(role=>role.effect&&!keysByEffect.has(role.effect)).length;
    return '可执行 '+supported+' 项，缺少规则 '+(rows.length-supported-unknown)+' 项'+
      (unknown?'，不支持 '+unknown+' 项':'')+'。'+(autoPlan(reference)?'已匹配可用阵容。':'请在剧本资料库补充对应的规则资料。');
  }
  function compile(reference,request,configScript){
    if(!request||typeof request!=='object'||Array.isArray(request)||typeof request.test!=='boolean'||
        Object.keys(request).some(key=>!['test','indices','keys'].includes(key)))return fail('请确认主持模式。');
    const {test}=request;
    let indices=[],keys,source;
    if(reference){
      const roles=reference.roles;
      if(!Array.isArray(roles)||!Array.isArray(request.indices)||!Array.isArray(request.keys)||
        request.indices.length<5||request.indices.length>9||request.indices.length!==request.keys.length)
        return fail('每局请选 5–9 个角色，每人配置一项技能。');
      indices=[...request.indices];keys=[...request.keys];
      if(new Set(indices).size!==indices.length)return fail('同一条角色记录只能选择一次。');
      for(const [i,index] of indices.entries()){
        if(!Number.isInteger(index)||index<0||index>=roles.length)return fail('角色编号已变化，请重新选择。');
        const role=roles[index],key=keys[i];
        if(typeof key!=='string'||!Object.hasOwn(scripts.roles,key))return fail('请选择支持的技能。');
        if(!test&&!role.effect)return fail('第 '+(i+1)+' 项未配置本地技能，请先应用配置或选择 AI 测试。');
        if(role.activeNights&&key==='blade'&&!role.activeNights.some(n=>n>=2))
          return fail('袭击需至少包含第二夜以后的一个夜晚。');
        if(role.effect&&keysByEffect.get(role.effect)!==key)return fail('第 '+(i+1)+' 项与文件指定的技能不符或尚不支持。');
      }
      const title=Array.from(String(reference.title||'导入剧本').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim()).slice(0,28).join('');
      source={version:2,id:'custom-narration',title:title||'导入剧本',description:'系统按本桌设置的技能和胜负条件主持。',seats:keys.length,roles:keys,
        phaseSeconds:configScript?.phaseSeconds??{night:20,discussion:60,vote:20}};
    }else{
      if(!test||!configScript||!Array.isArray(configScript.roles))return fail('请先选择剧本。');
      keys=[...configScript.roles];
      if((request.indices!==undefined&&(!Array.isArray(request.indices)||request.indices.length!==0))||
         (request.keys!==undefined&&(!Array.isArray(request.keys)||request.keys.length!==keys.length||keys.some((key,i)=>request.keys[i]!==key))))
        return fail('测试阵容与本桌剧本不一致。');
      source=configScript;
    }
    const result=scripts.validate(test?{...source,phaseSeconds:{night:5,discussion:10,vote:5}}:source);
    if(!result.ok)return fail(result.errors.join(' '));
    return {ok:true,script:result.script,plan:{indices,keys,test}};
  }

  function exportSetup(reference,plan){
    const result=compile(reference,{...plan,test:true});
    if(!result.ok)throw new Error(result.error);
    const {title,author,description}=reference;
    const roles=plan.indices.map((index,i)=>({...reference.roles[index],effect:scripts.roles[plan.keys[i]].ability}));
    return JSON.stringify({title,author,description,roles},null,2)+'\n';
  }
  return Object.freeze({compile,fromEffects,exportSetup,labels,summary,autoPlan});
});
