(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../scripts'));
  else root.HoldLabFogEditor = factory(root.FogScripts);
})(globalThis, function (scripts) {
  'use strict';
  const phases = Object.freeze({night:'夜间',discussion:'讨论',vote:'投票'});
  const copy = value => JSON.parse(JSON.stringify(value));

  function resizeDraft(script, seats, library = scripts) {
    const {minSeats,maxSeats}=library.limits;
    if (!Number.isInteger(seats) || seats < minSeats || seats > maxSeats) throw new Error(`座位数须为 ${minSeats} 至 ${maxSeats}。`);
    const draft = copy(script);
    draft.seats = seats;
    draft.roles = draft.roles.slice(0,seats);
    while (draft.roles.length < seats) draft.roles.push('watcher');
    const team = id => library.roles[id]?.team;
    if (!draft.roles.includes('blade')) draft.roles[draft.roles.length - 1] = 'blade';
    while (draft.roles.filter(id => team(id) === 'fog').length >= seats / 2) {
      const lastAuxiliary = draft.roles.findLastIndex(id => id !== 'blade' && team(id) === 'fog');
      if (lastAuxiliary < 0) break;
      draft.roles[lastAuxiliary] = 'watcher';
    }
    return draft;
  }

  function prepareImport(text, library = scripts) {
    if (typeof text !== 'string') return {ok:false,errors:['请提供 JSON 文本。'],script:null};
    return library.importJson(text);
  }

  function mountEditor(container, {script, onApply, onCancel, onReference} = {}) {
    if (!container?.ownerDocument || !scripts?.validate) throw new Error('剧本编辑器未载入。');
    const document = container.ownerDocument;
    const {title:titleLimit,description:descriptionLimit,minSeats,maxSeats}=scripts.limits;
    const reader=onReference&&globalThis.HoldLabReference;
    const jsonBytes=reader?.maxBytes??scripts.limits.jsonBytes;
    const jsonSizeLabel=Number.isInteger(jsonBytes/1024)?`${jsonBytes/1024} KiB`:`${jsonBytes} 字节`;
    const win = document.defaultView ?? globalThis;
    const create = (tag, title, attrs = {}) => {
      const el = document.createElement(tag);
      if (title != null) el.textContent = title;
      for (const [name,value] of Object.entries(attrs)) el.setAttribute(name,value);
      return el;
    };
    const button = (title, callback, classes = 'btn small ghost') => {
      const el = create('button',title,{type:'button',class:classes});
      el.addEventListener('click',callback);return el;
    };
    const option = (value,title) => create('option',title,{value});
    const labeled = (title, ...children) => {
      const label=create('label',null,{class:'fog-editor-field'});
      label.append(create('span',title),...children);return label;
    };
    const root = create('div',null,{class:'fog-script-editor'});
    const heading = create('h3','剧本编辑器');
    const intro = create('p','选定本局公开角色。开局后系统随机分配身份。',{class:'fog-editor-muted'});
    const preset = create('select',null,{'aria-label':'内置剧本'});
    preset.append(option('','选择内置剧本…'),...scripts.presets.map((p,i)=>option(String(i),p.title)));
    const loadPreset = button('载入预设',()=>{
      const pick=scripts.presets[Number(preset.value)];
      if(preset.value!==''&&pick)setDraft(pick,'已载入预设「'+pick.title+'」。');
    });
    const random = button('随机生成',()=>{
      const count=Number(seatCount.value)||minSeats;
      try {setDraft(scripts.randomScript(count),'已生成随机剧本。');}
      catch {setStatus('暂时无法生成随机剧本。',true);}
    });
    const presets = create('div',null,{class:'fog-editor-presets'});
    presets.append(labeled('剧本预设',preset),loadPreset,random);
    const title = create('input',null,{type:'text',maxlength:titleLimit*2,autocomplete:'off'});
    const description = create('textarea',null,{rows:'2',maxlength:descriptionLimit*2});
    const seatCount = create('select');
    seatCount.append(...Array.from({length:maxSeats-minSeats+1},(_,i)=>i+minSeats).map(n=>option(String(n),n+' 人')));
    const details = create('div',null,{class:'fog-editor-fields'});
    details.append(labeled('剧本名称',title),labeled('总席位',seatCount));
    const phaseInputs = {};
    const phaseGrid = create('div',null,{class:'fog-editor-fields fog-editor-times'});
    for (const [key,label] of Object.entries(phases)) {
      const [min,max]=scripts.limits.phaseSeconds[key];
      const input = create('input',null,{type:'number',min,max,step:'1',inputmode:'numeric'});
      phaseInputs[key] = input;
      phaseGrid.append(labeled(label+'（秒）',input));
    }
    const roles = create('fieldset',null,{class:'fog-editor-roles'});
    const roster = create('div',null,{class:'fog-editor-roster'});
    const roleSummary = create('p',null,{class:'fog-editor-muted','aria-live':'polite'});
    roles.append(create('legend','公开角色名单'),roster,roleSummary);
    const json = create('textarea',null,{rows:'5',maxlength:jsonBytes,spellcheck:'false',placeholder:'在这里粘贴剧本 JSON'});
    const file = create('input',null,{type:'file',accept:'application/json,.json',hidden:''});
    const transport = create('details',null,{class:'fog-editor-transport'});
    const transportButtons = create('div',null,{class:'fog-editor-buttons'});
    transportButtons.append(button('选择 JSON 文件',()=>file.click()),button('导入 JSON',()=>applyJson(json.value)),button('导出 JSON',exportJson));
    transport.append(create('summary','JSON 导入与导出'),labeled('剧本 JSON',json),file,transportButtons);
    const status = create('p','',{class:'fog-editor-status',role:'status','aria-live':'polite'});
    const footer = create('div',null,{class:'fog-editor-buttons fog-editor-footer'});
    const apply=button('应用剧本',save,'btn small champagne');
    footer.append(button('取消',()=>onCancel?.()),apply);
    root.append(heading,intro,presets,details,labeled('剧本简介',description),phaseGrid,roles,transport,status,footer);
    container.append(root);
    let draft, version = 0, closed = false;

    function setStatus(message, error = false) {
      status.textContent=message;
      status.classList.toggle('is-error',error);
    }
    function setDraft(value,message = '') {
      const checked=scripts.validate(value);
      if(!checked.ok){setStatus(checked.errors.join('；'),true);return false;}
      draft=copy(checked.script);
      version++;
      title.value=draft.title;description.value=draft.description;
      seatCount.value=String(draft.seats);
      for(const key of Object.keys(phases))phaseInputs[key].value=String(draft.phaseSeconds[key]);
      updateRoles();setStatus(message);return true;
    }
    function readDraft() {
      const result={...draft,title:title.value.trim(),description:description.value.trim(),roles:draft.roles.slice()};
      result.phaseSeconds=Object.fromEntries(Object.keys(phases).map(key=>[key,Number(phaseInputs[key].value)]));
      return result;
    }
    function renderSummary() {
      const fog=draft.roles.filter(id=>scripts.roles[id]?.team==='fog').length;
      roleSummary.textContent=`守序方 ${draft.roles.length-fog} 位 · 影盟 ${fog} 位`;
    }
    function updateRoles() {
      const entries=Object.values(scripts.roles);
      roster.replaceChildren(...draft.roles.map((id,index)=>{
        const pick=create('select');
        for(const [team,name] of [['light','守序方'],['fog','影盟']]){
          const group=create('optgroup',null,{label:name});
          group.append(...entries.filter(role=>role.team===team).map(role=>option(role.id,role.label)));
          pick.append(group);
        }
        pick.value=id;
        const skill = create('small',null,{class:'fog-editor-skill'});
        const svgNamespace = 'http://www.w3.org/2000/svg';
        const icon = document.createElementNS(svgNamespace,'svg');
        icon.setAttribute('viewBox','0 0 24 24');
        icon.setAttribute('aria-hidden','true');
        const path = document.createElementNS(svgNamespace,'path');
        icon.append(path);
        const help = create('span');
        skill.append(icon,help);
        const field=labeled(`角色 ${index+1}`,pick,skill);
        const showSkill = roleId => {
          path.setAttribute('d',scripts.roleIcon(roleId)??'');
          help.textContent=scripts.roles[roleId]?.description??'';
        };
        showSkill(id);
        pick.addEventListener('change',()=>{
          draft.roles[index]=pick.value;version++;
          showSkill(pick.value);renderSummary();setStatus('');
        });
        return field;
      }));
      renderSummary();
    }
    function validateDraft() {
      const result=scripts.validate(readDraft());
      if(!result.ok)setStatus(result.errors.join('；'),true);
      return result;
    }
    function applyJson(text) {
      const result=prepareImport(text);
      if(reader&&!result.ok){
        const parsed=reader.parse(text);
        if(parsed.ok){onReference(text);return true;}
      }
      if(!result.ok){setStatus(result.errors.join('；'),true);return false;}
      setDraft(result.script,'已导入 JSON，确认后才会应用到本桌。');return true;
    }
    function exportJson() {
      const result=validateDraft();if(!result.ok)return;
      json.value=scripts.exportJson(result.script);transport.open=true;
      if(typeof win.URL?.createObjectURL!=='function'||typeof win.Blob!=='function'){
        json.focus();json.select();setStatus('已生成 JSON，可直接复制。');return;
      }
      const url=win.URL.createObjectURL(new win.Blob([json.value],{type:'application/json;charset=utf-8'}));
      const link=create('a',null,{href:url,download:'midnight-trial-script.json'});root.append(link);link.click();link.remove();
      win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);
      setStatus('已生成 JSON，也可直接复制。');
    }
    async function save() {
      if(closed||apply.disabled)return;
      const result=validateDraft();if(!result.ok)return;
      const current=version;apply.disabled=true;
      try {
        const accepted=await onApply?.(copy(result.script));
        if(!closed&&current===version)setStatus(accepted===false?'暂未应用，请确认你仍是桌主且牌局未开始。':'已提交剧本。',accepted===false);
      } catch {
        if(!closed&&current===version)setStatus('未能提交剧本，请重试。',true);
      } finally {if(!closed)apply.disabled=false;}
    }
    seatCount.addEventListener('change',()=>{
      draft=resizeDraft(readDraft(),Number(seatCount.value));version++;
      updateRoles();setStatus('');
    });
    for(const field of [title,description,...Object.values(phaseInputs),json])field.addEventListener('input',()=>{version++;setStatus('');});
    file.addEventListener('change',async()=>{
      const selection=file.files?.[0];file.value='';if(!selection)return;
      if(selection.size>jsonBytes){setStatus(`剧本 JSON 不能超过 ${jsonSizeLabel}。`,true);return;}
      const request=++version;
      try {
        const text=await selection.text();
        if(!closed&&request===version){transport.open=true;json.value=text;applyJson(text);}
      } catch {if(!closed&&request===version)setStatus('无法读取所选 JSON 文件。',true);}
    });
    if(!setDraft(script??scripts.presets[0]))setDraft(scripts.presets[0],'收到的剧本无效，已改用默认预设。');
    return {render(next){return !closed&&setDraft(next);},close(){if(!closed){closed=true;root.remove();}}};
  }
  return {mountEditor,resizeDraft,prepareImport};
});
