(function(win){
  'use strict';
  const {roles,ids,plan,generate}=win.FogBrewing;
  const libraryKey='holdlab.brewing.local.v1';
  const groups={townsfolk:'镇民',outsider:'外来者',minion:'爪牙',demon:'恶魔'};
  const paths={
    chef:'M6 14a4 4 0 1 1 2-7 4 4 0 0 1 8 0 4 4 0 1 1 2 7v6H6z M6 17h12',
    empath:'M12 20 4 12c-5-5 3-11 8-5 5-6 13 0 8 5z M4 12h4l2-3 3 6 2-3h5',
    fortune_teller:'M3 12q9-12 18 0-9 12-18 0z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    investigator:'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12z M14 14l6 6',
    librarian:'M3 5q5-2 9 2 4-4 9-2v14q-5-2-9 2-4-4-9-2z M12 7v14',
    mayor:'M3 8l5 4 4-7 4 7 5-4-2 10H5z M5 21h14',
    monk:'M12 3C7 9 5 11 5 15a7 7 0 0 0 14 0c0-4-2-6-7-12z M9 16l3 3 3-3',
    ravenkeeper:'M3 18 8 8l8-3 5 3-5 4-2 5-6-1z M8 16l-4 4 M16 8h1',
    slayer:'M6 3q15 8 0 18l4-9z M11 12h10l-3-3m3 3-3 3',
    soldier:'M12 3l8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6z M12 7v9 M8 11h8',
    undertaker:'M8 3h8l4 5-3 13H7L4 8z M12 7v8 M9 10h6',
    virgin:'M12 3q2 7 9 9-7 2-9 9-2-7-9-9 7-2 9-9z M12 9v6 M9 12h6',
    washerwoman:'M2 8q4-5 8 0t8 0l4-2 M2 13q4-5 8 0t8 0l4-2 M2 18q4-5 8 0t8 0l4-2',
    butler:'M4 6l8 6-8 6z M20 6l-8 6 8 6z M10 10h4v4h-4z',
    drunk:'M6 3h12l-2 9-4 3-4-3z M12 15v6 M7 21h10 M7 8h10',
    recluse:'M3 20C3 9 7 5 12 3c5 2 9 6 9 17z M8 15q4-4 8 0 M12 17h.1',
    saint:'M12 3v18 M5 10h14 M7 5a8 8 0 1 0 10 0',
    baron:'M4 8l4 3 4-6 4 6 4-3-2 9H6z M6 20h12',
    poisoner:'M9 3h6 M10 3v6L4 18q-1 3 2 3h12q3 0 2-3l-6-9V3 M7 15h10',
    scarlet_woman:'M12 21l-8-8c-5-5 2-11 8-6 6-5 13 1 8 6z M9 11l3 4 3-4',
    spy:'M3 12q9-10 18 0-9 10-18 0z M12 9v6 M9 3l-4 3m10-3 4 3',
    imp:'M7 10 3 4l1 10 3 5h10l3-5 1-10-4 6z M8 14h1m6 0h1 M10 17h4'
  };
  const el=(doc,tag,value,cls)=>{const n=doc.createElement(tag);if(value!=null)n.textContent=value;if(cls)n.className=cls;return n;};
  function icon(doc,id){
    const ns='http://www.w3.org/2000/svg',svg=doc.createElementNS(ns,'svg'),line=doc.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    svg.setAttribute('class','fog-sheet-icon');line.setAttribute('d',paths[id]);svg.append(line);return svg;
  }
  function roleRow(doc,id,tag='li'){
    const {name,ability,category}=roles[id],row=el(doc,tag,null,'fog-sheet-row');
    row.dataset.roleId=id;row.dataset.category=category;
    row.append(icon(doc,id),el(doc,'strong',name),el(doc,'span',ability,'fog-sheet-ability'));return row;
  }
  function sheet(doc,{title,ids:chosen,seats}={}){
    const selected=new Set(Array.isArray(chosen)?chosen:[]),valid=ids.filter(id=>selected.has(id));
    const paper=el(doc,'article',null,'fog-role-sheet'),head=el(doc,'header');
    head.append(el(doc,'p','血染钟楼　/　公共剧本','fog-sheet-kicker'),el(doc,'h2',title||'未命名剧本'),
      el(doc,'p',`${valid.length} 个候选角色${Number.isInteger(seats)?` · ${seats} 人局`:''} · 不代表实际入场`,'fog-sheet-meta'));
    paper.append(head);
    for(const [category,name] of Object.entries(groups)){
      const list=valid.filter(id=>roles[id].category===category);
      if(!list.length)continue;
      const section=el(doc,'section',null,'fog-sheet-section');section.dataset.category=category;
      const heading=el(doc,'h3');heading.append(el(doc,'span',name),el(doc,'small',String(list.length)));
      const rows=el(doc,'ul');rows.append(...list.map(id=>roleRow(doc,id)));section.append(heading,rows);paper.append(section);
    }
    if(!valid.length)paper.append(el(doc,'p','尚未选择角色。请返回编辑，或随机生成一个剧本。','fog-sheet-empty'));
    return paper;
  }
  const valid=d=>d&&typeof d.title==='string'&&d.title.trim()&&d.title.length<=60&&
    Number.isInteger(d.seats)&&d.seats>=5&&d.seats<=9&&Array.isArray(d.ids)&&d.ids.length<=ids.length&&
    new Set(d.ids).size===d.ids.length&&d.ids.every(id=>Object.hasOwn(roles,id));
  function saved(){
    try{const data=JSON.parse(win.localStorage.getItem(libraryKey)||'[]');return Array.isArray(data)?data.slice(0,30).filter(valid):[];}
    catch{return [];}
  }
  function store(data){win.localStorage.setItem(libraryKey,JSON.stringify(data));}
  function mount({root,onShare,seats=5}){
    const doc=root.ownerDocument,make=(...args)=>el(doc,...args);
    const btn=(label,run,extra='')=>{const n=make('button',label,`fogbell-button ${extra}`.trim());n.type='button';n.addEventListener('click',run);return n;};
    const select=values=>{const n=make('select');for(const v of values){const option=make('option',`${v} 人`);option.value=v;n.append(option);}return n;};
    const field=(text,input)=>{const n=make('label',text+' ');n.append(input);return n;};
    const layout=(...nodes)=>{const bar=make('div',null,'fogbell-actions');bar.append(...nodes);return bar;};
    const dialog=make('dialog',null,'fog-script-library fog-brewing-editor');dialog.setAttribute('aria-label','本地剧本');
    const title=make('input');title.maxLength=60;title.value='暗流涌动';
    const size=select([5,6,7,8,9]);size.value=String(Math.min(9,Math.max(5,seats)));
    const archive=select([]);archive.setAttribute('aria-label','已保存剧本');
    const verdict=make('p',null,'fog-editor-verdict');verdict.setAttribute('aria-live','polite');
    const status=make('p',null,'fog-editor-status');status.setAttribute('role','status');
    const panels=make('div',null,'fog-brewing-role-edit'),preview=make('div',null,'fog-brewing-preview');
    const body=make('div',null,'fog-editor-scroll');body.append(preview,panels);
    const boxes=new Map(),counts=new Map();
    let draft=new Set(ids),mode='preview',randomized=false,deleteName=null;
    const data=()=>({title:title.value.trim(),seats:Number(size.value),ids:ids.filter(id=>draft.has(id))});
    const source=d=>JSON.stringify({title:d.title,roles:d.ids.map(id=>({id,name:roles[id].name,team:groups[roles[id].category],ability:roles[id].ability}))},null,2);
    function reload(current=''){
      const placeholder=make('option','选择本机已保存剧本');placeholder.value='';archive.replaceChildren(placeholder);
      for(const d of saved()){const option=make('option',`${d.title} · ${d.seats} 人`);option.value=d.title;archive.append(option);}
      archive.value=current;remove.disabled=!archive.value;deleteName=null;deleteBar.hidden=true;
    }
    function update(){
      const d=data();let error='';
      try{plan(d.ids,d.seats,()=>0.5);}catch(err){error=err.message;}
      verdict.textContent=error?`${d.ids.length} 个候选 · ${error}`:!d.title?'请先填写剧本名称。':`${d.ids.length} 个候选 · 可开 ${d.seats} 人局${onShare?'':' · 仅桌主可应用到本桌'}`;
      verdict.dataset.valid=String(!error&&!!d.title);
      for(const [id,input] of boxes)input.checked=draft.has(id);
      for(const [category,heading] of counts)heading.textContent=groups[category]+' · '+d.ids.filter(id=>roles[id].category===category).length;
      apply.disabled=!onShare||!!error||!d.title;
      save.disabled=!d.title;download.disabled=!d.title||!d.ids.length;
      preview.hidden=mode!=='preview';panels.hidden=mode!=='edit';
      previewBtn.setAttribute('aria-pressed',String(mode==='preview'));editBtn.setAttribute('aria-pressed',String(mode==='edit'));
      if(mode==='preview')preview.replaceChildren(sheet(doc,d));
      randomBtn.textContent=randomized?'再随机一次':'随机生成剧本';
    }
    function edit(){status.textContent='';update();}
    function switchMode(next){mode=next;body.scrollTop=0;update();}
    function load(d,next='preview'){title.value=d.title;size.value=String(d.seats);draft=new Set(d.ids);randomized=false;edit();switchMode(next);}
    const apply=btn('应用到本桌',()=>{const d=data();if(onShare?.(source(d),d.seats)===true)dialog.close();else status.textContent='未能应用，请确认你是桌主且本桌正在等待开局。';},'fogbell-primary');
    const save=btn('保存到本机',()=>{
      const d=data(),list=saved();
      try{store([d,...list.filter(v=>v.title!==d.title)].slice(0,30));reload(d.title);status.textContent=`已保存「${d.title}」。同名保存会更新原剧本。`;}
      catch{status.textContent='无法写入本机剧本库。';}
    });
    const download=btn('导出 JSON',()=>{
      const d=data(),url=win.URL.createObjectURL(new win.Blob([source(d)],{type:'application/json'}));
      const link=make('a');link.href=url;link.download=d.title.replace(/[\\/:*?"<>|]/g,'_')+'.json';
      dialog.append(link);link.click();link.remove();win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);
    });
    const remove=btn('删除存档',()=>{deleteName=archive.value;if(deleteName){deleteText.textContent=`删除「${deleteName}」的本机存档？当前草稿仍会保留。`;deleteBar.hidden=false;}});
    const deleteText=make('p');
    const deleteBar=layout(deleteText,btn('确认删除',()=>{
      if(!deleteName)return;
      try{store(saved().filter(d=>d.title!==deleteName));reload();status.textContent='已删除本机存档。';}
      catch{status.textContent='无法更新本机剧本库。';}
    }),btn('取消删除',()=>{deleteName=null;deleteBar.hidden=true;}));
    deleteBar.hidden=true;
    archive.addEventListener('change',()=>{deleteName=null;deleteBar.hidden=true;remove.disabled=!archive.value;const found=saved().find(d=>d.title===archive.value);if(found){load(found);status.textContent=`已打开「${found.title}」。`;}});
    const randomBtn=btn('随机生成剧本',()=>{
      const n=Number(size.value),name=title.value.trim();
      if(!name||name==='暗流涌动'||/^暗流涌动 · 随机 [5-9] 人$/.test(name))title.value=`暗流涌动 · 随机 ${n} 人`;
      draft=new Set(generate(n));randomized=true;status.textContent='';switchMode('preview');
    });
    const previewBtn=btn('剧本预览',()=>switchMode('preview')),editBtn=btn('编辑角色',()=>switchMode('edit'));
    for(const [category,name] of Object.entries(groups)){
      const section=make('section');section.dataset.category=category;
      const heading=make('h3',name);section.append(heading);counts.set(category,heading);
      for(const id of ids.filter(id=>roles[id].category===category)){
        const row=roleRow(doc,id,'label'),input=make('input');input.type='checkbox';input.value=id;input.setAttribute('aria-label',roles[id].name);
        input.addEventListener('change',()=>{if(input.checked)draft.add(id);else draft.delete(id);edit();});
        row.prepend(input);section.append(row);boxes.set(id,input);
      }
      panels.append(section);
    }
    title.addEventListener('input',edit);size.addEventListener('change',edit);
    const header=make('header',null,'fog-editor-header');
    const heading=layout(make('h2','本地剧本'),btn('关闭',()=>dialog.close()));heading.classList.add('fog-editor-heading');
    const file=make('details',null,'fog-editor-files');file.append(make('summary','本机存档与导出'),layout(archive,remove,download),deleteBar);
    header.append(heading,layout(field('名称',title),field('人数',size)),
      layout(btn('暗流涌动 · 22 角色',()=>load({title:'暗流涌动',seats:Number(size.value),ids})),
        btn('从空白创建',()=>load({title:'我的剧本',seats:Number(size.value),ids:[]},'edit')),randomBtn),layout(previewBtn,editBtn));
    const footer=make('footer',null,'fog-editor-footer');footer.append(verdict,layout(apply,save),file,status);
    dialog.append(header,body,footer);root.append(dialog);reload();update();
    return {open(){if(!dialog.open)dialog.showModal();},destroy(){dialog.remove();}};
  }
  win.HoldLabBrewingEditor=Object.freeze({mount,groups,sheet});
})(globalThis);
