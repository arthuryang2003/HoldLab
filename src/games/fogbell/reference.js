(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HoldLabReference = factory();
  }
}(typeof window === 'object' ? window : globalThis, function () {
  'use strict';

  const maxBytes = 2 * 1024 * 1024;
  const maxRoles = 256;
  const fail = (error) => ({ ok: false, error });
  const string = (value) => typeof value === 'string' ? value.trim() : '';
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const night = (value) => Number.isFinite(value) ? value : null;

  function parse(text) {
    if (typeof text !== 'string') return fail('请选择剧本 JSON 文件。');
    if (text.length > maxBytes || new TextEncoder().encode(text).byteLength > maxBytes) {
      return fail('剧本文件大小不能超过 2 MB。');
    }

    let data;
    try {
      data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      return fail('文件内容不是有效的 JSON。');
    }

    const entries = Array.isArray(data) ? data : object(data) ? data.roles : null;
    if (!Array.isArray(entries)) return fail('剧本需要提供角色数组。');

    const root = object(data) ? data : {};
    let meta = object(root._meta) ? root._meta : object(root.meta) ? root.meta : {};
    const roles = [];
    let missing = 0;
    for (const entry of entries) {
      if (object(entry) && string(entry.id) === '_meta') {
        meta = entry;
        continue;
      }
      if (roles.length === maxRoles) return fail('剧本最多可以包含 256 个角色。');
      const fields = object(entry) ? entry : {};
      const id = string(entry) || string(fields.id);
      const name = string(fields.name) || id;
      if (!name) return fail(`第 ${roles.length + 1} 个角色缺少名称或编号。`);
      const ability = string(fields.ability) || string(fields.description);
      if (!ability) missing += 1;
      const nights=fields.activeNights;
      if(nights!==undefined&&(!Array.isArray(nights)||!nights.length||nights.length>5||
        nights.some(n=>!Number.isInteger(n)||n<1||n>5)||new Set(nights).size!==nights.length))
        return fail('第 '+(roles.length+1)+' 个角色的 activeNights 须为 1–5 之间不重复的夜晚编号。');
      if(fields.effect!=null&&(typeof fields.effect!=='string'||!fields.effect.trim()||fields.effect.length>40))
        return fail('第 '+(roles.length+1)+' 个角色的 effect 必须是技能编号。');
      roles.push({
        id,
        name,
        team: string(fields.team),
        ability,
        ...(nights?{activeNights:[...nights].sort((a,b)=>a-b)}:{}),
        ...(fields.effect?{effect:fields.effect.trim()}:{}),
        firstNight: night(fields.firstNight),
        otherNight: night(fields.otherNight),
        firstNightReminder: string(fields.firstNightReminder),
        otherNightReminder: string(fields.otherNightReminder),
        reminders: Array.isArray(fields.reminders) ? fields.reminders.map(string).filter(Boolean) : []
      });
    }
    if (!roles.length) return fail('剧本没有可阅读的角色。');

    return {
      ok: true,
      script: {
        title: string(meta.title) || string(meta.name) || string(root.title) || string(root.name) || '未命名剧本',
        author: string(meta.author) || string(root.author),
        description: string(meta.description) || string(root.description),
        roles,
        source: text
      },
      missing
    };
  }

  // Only these public fields go over the wire. The full export stays local.
  function forTable(text){
    const result=parse(text);
    if(!result.ok)return result;
    const {title,author,description,roles}=result.script;
    const entries=roles.map(role=>Object.fromEntries(Object.entries(role).filter(([_,v])=>
      v!==null&&v!==''&&(!Array.isArray(v)||v.length))));
    const source=JSON.stringify({title,author,description,roles:entries});
    if(new TextEncoder().encode(JSON.stringify(source)).length>60*1024)return fail('分享内容超过 60 KiB，请精简剧本说明或夜间提示后重试。');
    return {ok:true,source,title,roles,missing:result.missing};
  }
  function attachRoles(script,text,canonicalId=id=>id){
    const catalog=parse(text);
    if(!catalog.ok)return catalog;
    const byId=new Map();
    for(const entry of catalog.script.roles){
      if(!entry.id)continue;
      const id=canonicalId(entry.id);
      if(byId.has(id))return fail('角色资料有重复编号，请先合并同一编号的资料。');
      byId.set(id,entry);
    }
    let matched=0;
    const conflicts=new Set();
    const seen=new Set();
    const roles=script.roles.map(role=>{
      const id=role.id&&canonicalId(role.id);
      const details=byId.get(id);
      if(details){
        if(seen.has(id)||role.effect&&details.effect&&role.effect!==details.effect||
          role.activeNights&&details.activeNights&&role.activeNights.join()!==details.activeNights.join())conflicts.add(role.name);
        seen.add(id);
      }
      if(!details)return role;
      matched++;
      const card={...role};
      for(const field of Object.keys(details)){
        if(role[field]===undefined||role[field]===null||role[field]===''||field==='name'&&role.name===role.id||
          field==='reminders'&&!role.reminders.length)card[field]=details[field];
      }
      return card;
    });
    if(conflicts.size)return fail('角色资料编号重复或技能配置冲突：'+[...conflicts].join('、')+'。');
    if(!matched)return fail('这份资料与当前角色编号没有交集。');
    const {title,author,description}=script;
    const merged=parse(JSON.stringify({title,author,description,roles}));
    return {...merged,matched};
  }
  return { parse, maxBytes, forTable, attachRoles };
}));
