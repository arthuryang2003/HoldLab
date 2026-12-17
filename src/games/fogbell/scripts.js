(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FogScripts = factory();
})(globalThis, function () {
  'use strict';

  // These paths are hand-drawn on a 24×24 grid, with rounded line caps and
  // joins. Imported scenarios only select an id; they cannot supply artwork.
  const role = (id, label, team, ability, description, icon) =>
    Object.freeze({id, label, team, faction:team, ability, description, icon});
  const roles = Object.freeze({
    blade: role('blade', '刃手', 'fog', 'strike', '从第二夜起，可袭击一位守序方玩家。',
      'M4 20l4-4m-2-3 5 5m-3-3L18 4h3v3L11 17'),
    shrouder: role('shrouder', '敛影师', 'fog', 'covert', '每夜可干扰一位其他玩家当夜的调查。',
      'M3 16c3 0 3-8 6-8s3 8 6 8 3-8 6-8M3 20c3 0 3-8 6-8s3 8 6 8 3-8 6-8'),
    ringer: role('ringer', '换印者', 'fog', 'mask', '每夜可遮掩一位其他玩家的阵营，使当夜对其阵营调查无法得出结论。',
      'M8 5h8v6l2 3v2H6v-2l2-3V5ZM5 20h14M10 8h4'),
    sounder: role('sounder', '辨迹官', 'light', 'inspect', '每夜可调查一位其他玩家的阵营，结果仅自己可见。',
      'M3 12c5-7 13-7 18 0-5 7-13 7-18 0Zm12 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z'),
    keeper: role('keeper', '护卫', 'light', 'guard', '每夜可保护一位玩家，抵挡当夜袭击。',
      'M12 3l8 4v5c0 4-3 7-8 9-5-2-8-5-8-9V7l8-4Zm0 5v8m-4-4h8'),
    watcher: role('watcher', '守夜人', 'light', 'none', '白天交换线索并参与放逐投票，夜间没有主动技能。',
      'M5 20h14M7 16h10l-2-6H9l-2 6Zm5-9V3M6 7 3 5m15 2 3-2'),
    archivist: role('archivist', '记夜官', 'light', 'track', '每夜可查看一位其他玩家当夜是否使用了行动。',
      'M4 5h6l2 2 2-2h6v14h-6l-2 2-2-2H4V5Zm8 2v14M7 9h2m-2 4h2m6-4h2m-2 4h2'),
  });
  const limits = Object.freeze({
    minSeats:5, maxSeats:9, id:36, title:28, description:180, jsonBytes:4096,
    phaseSeconds:Object.freeze({night:Object.freeze([5,120]),discussion:Object.freeze([10,300]),vote:Object.freeze([5,120])})
  });
  const phases=Object.keys(limits.phaseSeconds);
  const fields=['version','id','title','description','seats','roles','phaseSeconds'];
  const own=(value,key)=>Object.hasOwn(value,key);
  const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
    &&[null,Object.prototype].includes(Object.getPrototypeOf(value));
  const count=value=>Array.from(value).length;
  const hasControls=value=>/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
  const validText=(value,max,required=true)=>typeof value==='string'&&!hasControls(value)
    &&count(value.trim())<=max&&(!required||value.trim().length>0);
  const failure=(...errors)=>({ok:false,errors,script:null});

  function validate(value) {
    if(!record(value))return failure('剧本必须是一个 JSON 对象。');
    const errors=[];
    if(Object.keys(value).some(key=>!fields.includes(key)))errors.push('剧本包含不支持的字段。');
    if(fields.some(key=>!own(value,key)))errors.push('剧本缺少必需字段。');
    const {version,id,title,description,seats,roles:selected,phaseSeconds}=value;
    if(version!==2)errors.push('只支持第 2 版剧本。');
    if(typeof id!=='string'||id.length>limits.id||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id))errors.push('剧本编号须为短横线分隔的小写字母与数字，并以字母开头。');
    if(!validText(title,limits.title))errors.push(`剧本名须为 1–${limits.title} 个字符，不得含控制字符。`);
    if(!validText(description,limits.description,false))errors.push(`剧本说明不得超过 ${limits.description} 个字符或含控制字符。`);
    if(!Number.isInteger(seats)||seats<limits.minSeats||seats>limits.maxSeats)errors.push(`剧本须有 ${limits.minSeats}–${limits.maxSeats} 个座位。`);
    const rolesAreArray=Array.isArray(selected)&&selected.length>=limits.minSeats&&selected.length<=limits.maxSeats&&selected.length===seats;
    const usableRoles=rolesAreArray&&Array.from(selected).every(key=>typeof key==='string'&&own(roles,key));
    if(!rolesAreArray)errors.push('角色名单的长度须等于座位数。');
    else if(!usableRoles)errors.push('角色名单含未知角色。');
    else {
      const fog=selected.filter(key=>roles[key].team==='fog').length;
      if(fog*2>=seats)errors.push('影盟人数须少于守序方。');
      if(selected.filter(id=>id==='blade').length!==1)errors.push('剧本须有且仅有一名刃手。');
      if(new Set(selected.filter(id=>id!=='watcher')).size!==selected.filter(id=>id!=='watcher').length) {
        errors.push('除守夜人外，每种角色至多一名。');
      }
    }
    if(!record(phaseSeconds))errors.push('须提供夜间、讨论和投票三段时长。');
    else {
      if(Object.keys(phaseSeconds).some(key=>!phases.includes(key)))errors.push('时长对象包含未知阶段。');
      const phaseLabels={night:'夜间',discussion:'讨论',vote:'投票'};
      for(const name of phases){
        const [min,max]=limits.phaseSeconds[name], seconds=phaseSeconds[name];
        if(!own(phaseSeconds,name)||!Number.isInteger(seconds)||seconds<min||seconds>max)errors.push(`${phaseLabels[name]}时长须为 ${min}–${max} 秒的整数。`);
      }
    }
    if(errors.length)return failure(...errors);
    return {ok:true,errors:[],script:{version:2,id,title:title.trim(),description:description.trim(),seats,
      roles:Array.from(selected),
      phaseSeconds:{night:phaseSeconds.night,discussion:phaseSeconds.discussion,vote:phaseSeconds.vote}}};
  }

  function importJson(text) {
    if(typeof text!=='string')return failure('请提供 JSON 文本。');
    if(text.length>limits.jsonBytes||new TextEncoder().encode(text).length>limits.jsonBytes)return failure('剧本 JSON 超过 4 KiB。');
    let value;
    try {value=JSON.parse(text.replace(/^\uFEFF/,''));}
    catch (_) {return failure('无法解析 JSON，请检查文件格式。');}
    if(Array.isArray(value)) {
      const metadata=record(value[0])&&value[0].id==='_meta'?value.shift():{};
      const selected=value.map(entry=>record(entry)?entry.id:entry);
      return validate(make('imported-script',own(metadata,'name')?metadata.name:'导入剧本',
        own(metadata,'description')?metadata.description:'',selected,20,60,20));
    }
    return validate(value);
  }
  function exportJson(value) {
    const result=validate(value);
    if(!result.ok)throw new TypeError(result.errors.join(' '));
    return JSON.stringify(result.script,null,2)+'\n';
  }
  const make=(id,title,description,selected,night,discussion,vote)=>({version:2,id,title,description,
    seats:selected.length,roles:selected,phaseSeconds:{night,discussion,vote}});
  const freeze=script=>Object.freeze({...script,roles:Object.freeze(script.roles),phaseSeconds:Object.freeze(script.phaseSeconds)});
  const presets=Object.freeze([
    freeze(make('sealed-court','等待导入剧本','',
      ['blade','shrouder','sounder','keeper','watcher'],20,60,20)),
    freeze(make('empty-dais','六人配置','',
      ['blade','ringer','sounder','keeper','archivist','watcher'],24,75,22)),
    freeze(make('last-verdict','八人配置','',
      ['blade','shrouder','ringer','sounder','keeper','archivist','watcher','watcher'],27,90,26))
  ]);

  function randomScript(seats=5,{rng=Math.random}={}) {
    if(!Number.isInteger(seats)||seats<limits.minSeats||seats>limits.maxSeats)throw new RangeError(`座位数须为 ${limits.minSeats}–${limits.maxSeats}。`);
    if(typeof rng!=='function')throw new TypeError('随机源须为函数。');
    const pick=array=>{
      const sample=rng();
      if(!Number.isFinite(sample)||sample<0||sample>=1)throw new RangeError('随机源须返回 [0, 1) 的数字。');
      return array[Math.floor(sample*array.length)];
    };
    const fog=['blade',pick(['shrouder','ringer'])];
    if(seats>=8)fog.push(fog[1]==='shrouder'?'ringer':'shrouder');
    const light=['sounder','watcher',pick(['keeper','archivist'])];
    if(seats-fog.length>=4)light.push(pick(['watcher',light[2]==='keeper'?'archivist':'keeper']));
    while(light.length<seats-fog.length)light.push('watcher');
    const landmark=pick(['北庭','档案室','旧钟楼','驿馆','石阶','侧门']),
      event=pick(['失窃证词','零点传唤','断裂印章','未署判词','封门记录','无名来信']);
    const code=pick(Array.from({length:16},(_,i)=>i.toString(16)))+pick(Array.from({length:16},(_,i)=>i.toString(16)));
    return make(`random-${seats}-${code}`,`${landmark} · ${event}`,
      `${landmark}留下一份未结的案卷。根据夜间线索，在白天投票放逐嫌疑人。`,
      [...light,...fog],pick([18,22,26,30]),pick([50,65,80,95]),pick([15,18,22,28]));
  }
  const roleIcon=id=>own(roles,id)?roles[id].icon:null;
  return Object.freeze({roles,presets,limits,validate,importJson,exportJson,randomScript,roleIcon});
});
