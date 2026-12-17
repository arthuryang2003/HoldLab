(function (host) {
  'use strict';

  function mount({root, onShare}) {
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    const parser = host.HoldLabReference;
    const create = (tag, text, className) => {
      const element = doc.createElement(tag);
      if (text != null) element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    const button = (label, action, className) => {
      const element = create('button', label, className);
      element.type = 'button';
      element.addEventListener('click', action);
      return element;
    };

    let script;
    let localSource,original,localOriginal,localTitle;
    const catalogKey='holdlab:role-catalog';
    const canonicalId=id=>win.HoldLabWiki?.entry(id)?.id??id;
    function savedCatalog() {
      try{return win.localStorage.getItem(catalogKey);}
      catch{return null;}
    }
    let revision = 0;
    let missing = 0;
    let wikiMatches = new Map();
    let toolRows = [];
    const dialog = create('dialog', null, 'fog-script-library');
    dialog.setAttribute('aria-label', '剧本与百科');
    const header = create('header', null, 'fog-library-header');
    header.append(create('h2', '剧本与百科'), button('关闭', () => dialog.close()));

    const importer = create('details', null, 'fog-library-import');
    importer.open = true;
    importer.append(create('summary', '导入剧本 JSON（可选）'));
    const inputs = create('div', null, 'fog-library-inputs');
    const file = create('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.setAttribute('aria-label', '选择本地 JSON 文件');
    const paste = create('textarea');
    paste.placeholder = '粘贴剧本 JSON';
    paste.setAttribute('aria-label', '剧本 JSON');
    paste.spellcheck = false;
    paste.rows = 3;
    const dropzone = create('div', '将 JSON 文件拖到这里，或选择本地文件', 'fog-library-dropzone');
    dropzone.append(file);
    const remember=create('input');
    remember.type='checkbox';
    const rememberLabel=create('label','记住角色资料，导入剧本时自动匹配');
    rememberLabel.prepend(remember);
    const forget=button('清除本机角色资料',()=>{
      try{
        win.localStorage.removeItem(catalogKey);
        forget.hidden=true;
        report('已清除本机角色资料。');
      }catch{report('无法清除本机角色资料。',true);}
    });
    forget.hidden=!savedCatalog();
    inputs.append(dropzone,paste,button('读取粘贴内容',()=>importText(paste.value)));
    const catalogControls=create('div',null,'fog-library-catalog-controls');
    catalogControls.append(rememberLabel,button('载入角色资料 JSON',()=>catalog.click()),forget);
    importer.append(inputs);

    const status = create('p', '选择文件或粘贴 JSON，开始浏览剧本。', 'fog-library-status');
    status.setAttribute('role', 'status');
    const viewer = create('section', null, 'fog-library-viewer');
    viewer.hidden = true;
    const title = create('h3');
    const description = create('p', null, 'fog-library-description');
    const coverage = create('p', null, 'fog-library-coverage');
    const bindings=create('details',null,'fog-library-bindings');
    const bindingTitle=create('summary');
    const bindingList=create('div');
    bindings.append(bindingTitle,bindingList);
    const toolbar = create('div', null, 'fog-library-toolbar');
    const search = create('input');
    search.type = 'search';
    search.placeholder = '搜索角色、阵营或技能';
    search.setAttribute('aria-label', search.placeholder);
    search.addEventListener('input', renderRoles);
    const order = create('select');
    order.setAttribute('aria-label', '角色分组或夜序');
    for (const [value, label] of [['groups', '按阵营分组'], ['firstNight', '首夜顺序'], ['otherNight', '其他夜晚顺序']]) {
      const option = create('option', label);
      option.value = value;
      order.append(option);
    }
    order.addEventListener('change', renderRoles);
    const catalog=create('input');
    catalog.type='file';catalog.accept='.json,application/json';catalog.hidden=true;
    catalog.setAttribute('aria-label','角色资料 JSON');
    catalog.addEventListener('change',()=>{
      readFile(catalog.files[0],true);catalog.value='';
    });
    const mergedButton=button('导出合并版',()=>exportScript(script.source));
    mergedButton.hidden=true;
    const toolExport = button('导出工具名单', () => exportScript(JSON.stringify(toolRows, null, 2) + '\n', '-名单'));
    toolbar.append(search,order,catalog,button('补充角色资料',()=>catalog.click()),
      button('原样导出 JSON',()=>exportScript(original)),toolExport,mergedButton);
    const restore = button('回到本地剧本', () => importText(localSource,true,localOriginal!==localSource,localTitle,false));
    restore.hidden = true;
    toolbar.append(restore);
    if (typeof onShare === 'function') {
      toolbar.append(button('分享至本桌', shareScript, 'fog-library-share'));
    }
    const shareNote = create('p', '分享后，本桌所有玩家均可查看角色表、技能、夜序和备注。系统开局后，只有本人能看到抽到的角色。', 'fog-library-note');
    const groups = create('div', null, 'fog-library-groups');
    viewer.append(title, description, coverage, bindings, toolbar);
    if (typeof onShare === 'function') viewer.append(shareNote);
    viewer.append(groups);
    const scriptPanel=create('section',null,'fog-library-script');
    scriptPanel.append(importer,catalogControls,status,viewer);
    const indexPanel=create('section');
    const tabs=create('nav',null,'fog-library-tabs');
    tabs.setAttribute('aria-label','资料库视图');
    const scriptTab=button('本桌剧本',()=>selectPanel('script'));
    const indexTab=button('角色百科',()=>selectPanel('index'));
    function readWiki(id,roles=[]){
      const ids=roles.map(r=>r.key??r.id).filter(k=>win.FogKnowledgeData?.entry(k));
      if(!win.HoldLabKnowledge?.open({root,id,ids}))report('本地百科暂时无法打开。',true);
    }
    tabs.append(scriptTab,indexTab);
    const indexToolbar=create('div',null,'fog-library-toolbar fog-library-filters');
    const indexSearch=create('input');
    indexSearch.type='search';
    indexSearch.placeholder='搜索名称、技能或时机';
    indexSearch.setAttribute('aria-label','搜索角色索引');
    const indexCategory=create('select');
    indexCategory.setAttribute('aria-label','角色类别');
    const categoryOption=create('option','全部类别');
    categoryOption.value='';
    indexCategory.append(categoryOption);
    const indexCount=create('p',null,'fog-library-note');
    indexCount.setAttribute('role','status');
    const indexRows=create('ul',null,'fog-library-index');
    const sourceFilter=create('select');
    sourceFilter.setAttribute('aria-label','来源剧本');
    const allSources=create('option','全部来源');
    allSources.value='';
    sourceFilter.append(allSources);
    const focus=button('暗流涌动 · 22',()=>{
      indexSearch.value='';indexCategory.value='';sourceFilter.value='暗流涌动';
      selectPanel('index');
    });
    const indexInfo=create('div',null,'fog-library-index-info');
    indexInfo.append(create('p','离线查阅 · 无需联网','fog-library-note'),button('导入剧本 JSON',()=>{
      selectPanel('script');importer.open=true;importer.querySelector('summary').focus();
    }));
    indexToolbar.append(indexSearch,indexCategory,sourceFilter,focus);
    indexPanel.append(indexInfo,indexToolbar,indexCount,indexRows);
    const entries=win.FogKnowledgeData?.roles ?? [];
    for (const team of new Set(entries.map(role=>role.team))) indexCategory.append(create('option',team));
    for(const source of new Set(entries.map(role=>role.source)))sourceFilter.append(create('option',source));
    sourceFilter.addEventListener('change',renderIndex);
    indexSearch.addEventListener('input',renderIndex);
    indexCategory.addEventListener('change',renderIndex);
    selectPanel('script');
    dialog.append(header,tabs,scriptPanel,indexPanel);
    root.append(dialog);

    function selectPanel(tab) {
      const index=tab==='index';
      scriptPanel.hidden=index;
      indexPanel.hidden=!index;
      scriptTab.setAttribute('aria-pressed',String(!index));
      indexTab.setAttribute('aria-pressed',String(index));
      if (index) renderIndex();
      dialog.scrollTop=0;
    }

    function renderIndex() {
      const words=indexSearch.value.trim().toLowerCase().split(/\s+/);
      const category=indexCategory.value;
      const filtered=entries.filter(role=>{
        const searchable=[role.name,role.id,role.source,role.team,role.topics,role.timing,role.ability].join(' ').toLowerCase();
        return (!sourceFilter.value||role.source===sourceFilter.value)&&(!category||role.team===category)&&words.every(word=>searchable.includes(word));
      });
      indexCount.textContent=filtered.length ? '显示 '+filtered.length+' / '+entries.length+' 项' : '没有符合条件的角色。';
      indexRows.replaceChildren(...filtered.map(role=>{
        const item=create('li');
        const summary=create('div');
        summary.append(create('strong',role.name),create('small',[role.id,role.team,role.source].filter(Boolean).join(' · ')));
        const link=button('查能力',()=>readWiki(role.key,filtered));
        link.setAttribute('aria-label','查阅本地资料 · '+role.name);
        item.append(summary,link);
        return item;
      }));
    }

    function report(message, error = false) {
      status.textContent = message;
      status.classList.toggle('fog-library-error', error);
    }

    function reportSummary() {
      if(win.FogBrewing?.pool(script))return report('已识别暗流涌动角色。分享至本桌后可选择人数，由系统说书人主持。');
      const counts = missing ? '，其中 ' + missing + ' 个缺少技能说明' : '';
      if(missing===script.roles.length&&wikiMatches.size===missing&&script.roles.every(r=>win.FogKnowledgeData?.entry(r.id))){
        report('已匹配全部 '+missing+' 个角色。开局后可在身份卡查看自己的角色能力。');
      }else report('已载入 ' + script.roles.length + ' 个角色' + counts + '。' + wikiSummary());
    }

    function wikiSummary() {
      return ' ' + script.roles.filter(r=>win.FogKnowledgeData?.entry(r.id)).length + ' 项可查本地百科。';
    }

    function importText(text, local = true, merged=false, fileTitle='', useSaved=true) {
      revision++;
      let parsed = parser?.parse(text);
      if (!parsed?.ok) {
        report(parsed?.error ?? '剧本读取组件未加载。', true);
        return;
      }
      let note='';
      const source=local&&!merged&&useSaved?savedCatalog():null;
      if(source){
        const result=parser.attachRoles(parsed.script,source,canonicalId);
        if(result.ok){parsed=result;note='本机资料已匹配 '+result.matched+' 项。';}
        else if(!result.error.includes('没有交集'))return report(result.error,true);
      }
      script = parsed.script;
      const match=win.HoldLabWiki?.matchingSource?.(script.roles);
      if(script.title==='未命名剧本')script.title=match||fileTitle||script.title;
      selectPanel('script');
      wikiMatches = new Map();
      for (const role of script.roles) {
        const reference = role.id && win.HoldLabWiki?.lookup(role.id);
        if (reference) wikiMatches.set(role, reference);
      }
      if(!merged)original=text;else original??=localOriginal??text;
      mergedButton.hidden=!merged&&script.source===text;
      if(local){localSource=script.source;localOriginal=original;localTitle=script.title;}
      restore.hidden = !localSource || localSource === script.source;
      missing = parsed.missing;
      title.textContent = script.title;
      description.textContent = [script.author ? '作者 · ' + script.author : '', script.description].filter(Boolean).join('\n');
      description.hidden = !description.textContent;
      const counts=new Map();
      const seen=new Set();
      const effects=new Set(Object.values(win.FogScripts?.roles ?? {}).map(role=>role.ability));
      let duplicates=0,unknown=0,unbound=0,unsupported=0;
      const configured=[],pending=[];
      toolRows=[];
      for(const role of script.roles){
        const entry=win.HoldLabWiki?.entry?.(role.id);
        const team=entry?.team || role.team || '未分类';
        counts.set(team,(counts.get(team)??0)+1);
        if(!role.effect){unbound++;pending.push(entry?.name??role.name);}
        else if(!effects.has(role.effect)){unsupported++;pending.push((entry?.name??role.name)+'（技能不支持）');}
        else configured.push(entry?.name??role.name);
        if(!entry||!role.id){unknown++;continue;}
        if(seen.has(entry.id)){duplicates++;continue;}
        seen.add(entry.id);
        toolRows.push({id:entry.id});
      }
      const brewingIds=win.FogBrewing?.pool(script);
      const warnings=[];
      if(unknown) warnings.push(unknown+' 项未识别编号');
      if(duplicates) warnings.push(duplicates+' 项重复编号');
      if(brewingIds)warnings.push('支持暗流涌动系统裁决');
      else if(unbound)warnings.push(unbound+' 项未配置本地技能');
      if(unsupported) warnings.push(unsupported+' 项本版本不支持的技能');
      coverage.textContent=[match?'名单匹配 · '+match:'',script.roles.length+' 个候选（本桌 5–9 座）', [...counts].map(([team,total])=>team+' '+total).join(' · '),warnings.join(' · ')].filter(Boolean).join('\n');
      bindingTitle.textContent=brewingIds?'技能明细 · 暗流涌动': '技能明细 · 已配 '+configured.length+' 项 · 待处理 '+pending.length+' 项';
      if(brewingIds)bindingList.replaceChildren(create('p',brewingIds.map(id=>win.FogBrewing.roles[id].name).join('、')));
      else bindingList.replaceChildren(create('p','已配 · '+(configured.join('、')||'无')),
        create('p','待处理 · '+(pending.join('、')||'无')));
      toolExport.disabled=unknown>0||duplicates>0;
      toolExport.title=toolExport.disabled?'请先处理未识别或重复编号。':'仅导出角色编号，保留候选次序。';
      search.value = '';
      order.value = 'groups';
      viewer.hidden = false;
      importer.open = false;
      renderRoles();
      if(note)report(note);else reportSummary();
    }

    function roleCard(role) {
      const card = create('details', null, 'fog-library-role');
      const reference = wikiMatches.get(role);
      const label = reference && role.name === role.id ? reference.name : role.name || role.id;
      const summary = create('summary', label);
      if (role.id && label !== role.id) summary.append(create('small', role.id));
      if (reference?.name && reference.name !== label) summary.append(create('small', reference.name));
      const activeNight = order.value;
      if (activeNight !== 'groups') summary.append(create('small', '夜序 ' + role[activeNight]));
      const body = create('div', null, 'fog-library-role-body');
      if(role.effect){
        const label=win.HoldLabNarration?.labels;
        const skill=label&&Object.hasOwn(label,role.effect)?label[role.effect]:'暂不支持';
        body.append(create('p','本地技能 · '+skill+(role.activeNights?' · 第 '+role.activeNights.join('、')+' 夜':'')));
      }
      const offline=win.FogKnowledgeData?.entry(role.id);
      body.append(create('p',role.ability||offline?.ability||'文件未提供技能说明。'));
      const night = (key, title) => {
        const number = role[key];
        const reminder = role[key + 'Reminder'];
        if (number === null && !reminder) return;
        const row = create('p');
        row.append(create('strong', title + (number === null ? '' : ' · 第 ' + number + ' 位')));
        if (reminder) row.append(doc.createTextNode('\n' + reminder));
        body.append(row);
      };
      night('firstNight', '首夜');
      night('otherNight', '其他夜晚');
      if (role.reminders.length) body.append(create('p', '提示 · ' + role.reminders.join('、')));
      card.append(summary, body);
      if(!offline)return card;

      const entry = create('div', null, 'fog-library-role-entry');
      const wiki=button('查能力',()=>readWiki(role.id,script.roles),'fog-library-wiki');
      wiki.setAttribute('aria-label','本地查阅角色能力 · '+offline.name);
      entry.append(card, wiki);
      return entry;
    }

    function renderRoles() {
      groups.replaceChildren();
      const query = search.value.trim().toLowerCase();
      const roles = script.roles.filter(role => [
        role.name, role.id, role.team, role.ability,
        wikiMatches.get(role)?.name ?? '', role.team || wikiMatches.get(role)?.team || ''
      ].some(value => value.toLowerCase().includes(query)));
      const activeNight = order.value;
      const sections = new Map();
      if (activeNight !== 'groups') {
        const ordered = roles.filter(role => role[activeNight] > 0);
        ordered.sort((a, b) => a[activeNight] - b[activeNight]);
        if (ordered.length) sections.set(activeNight === 'firstNight' ? '首夜行动顺序' : '其他夜晚行动顺序', ordered);
      } else {
        for (const role of roles) {
          const label = role.team || wikiMatches.get(role)?.team || '未标注阵营';
          if (!sections.has(label)) sections.set(label, []);
          sections.get(label).push(role);
        }
      }
      if (!sections.size) {
        groups.append(create('p', query ? '没有符合条件的角色。' : '原文件未提供此视图的角色资料。'));
        return;
      }
      for (const [label, members] of sections) {
        const section = create('section', null, 'fog-library-group');
        section.append(create('h4', label), ...members.map(roleCard));
        groups.append(section);
      }
    }

    function exportScript(source, suffix='') {
      const url = win.URL.createObjectURL(new win.Blob([source], {type:'application/json'}));
      const anchor = create('a');
      anchor.href = url;
      anchor.download = (script.title.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').slice(0, 80).trim() || '剧本') + suffix + '.json';
      dialog.append(anchor);
      anchor.click();
      anchor.remove();
      win.setTimeout(() => win.URL.revokeObjectURL(url), 1000);
    }

    function shareScript() {
      try {
        const source=script.title===parser.parse(script.source).script.title?script.source:
          JSON.stringify({title:script.title,author:script.author,description:script.description,roles:script.roles});
        if (onShare(source)) report('已提交本桌。关闭资料库后可查看系统说书人的匹配结果。');
        else report('分享未提交，请检查当前牌桌状态。', true);
      } catch {
        report('分享未提交，请检查当前牌桌状态。', true);
      }
    }

    async function readFile(selected, supplement=false) {
      if (!selected) return;
      const request = ++revision;
      if (selected.size > (parser?.maxBytes ?? 2 * 1024 * 1024)) {
        report('JSON 文件不能超过 2 MiB。', true);
        return;
      }
      try {
        const bytes = await selected.arrayBuffer();
        if(request!==revision)return;
        const text=new win.TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
        if(!supplement)return importText(text,true,false,selected.name.replace(/\.json$/i,'').trim().slice(0,50));
        const parsed=parser.parse(text);
        if(!parsed.ok)return report(parsed.error,true);
        const roles=parsed.script.roles.filter(role=>role.id);
        if(!roles.length)return report('角色资料需要提供编号。',true);
        if(new Set(roles.map(role=>canonicalId(role.id))).size!==roles.length)return report('角色资料有重复编号。',true);
        const result=script?parser.attachRoles(script,text,canonicalId):null;
        if(result&&!result.ok&&!result.error.includes('没有交集'))return report(result.error,true);
        if(remember.checked){
          try{
            win.localStorage.setItem(catalogKey,JSON.stringify(roles));
            forget.hidden=false;
          }catch{return report('当前无法记住这份角色资料。',true);}
        }
        if(!result?.ok)return report(remember.checked?'本机已记住角色资料，导入剧本后会自动匹配。':result?.error??'请先导入剧本，或勾选记住角色资料。',!remember.checked);
        importText(result.script.source,true,true,script.title);
        report('已匹配 '+result.matched+' 项，仍有 '+result.missing+' 项未提供技能说明。' + wikiSummary());
      } catch {
        if (request === revision) report('无法读取文件，请选择 UTF-8 编码的 JSON。', true);
      }
    }

    file.addEventListener('change', () => {
      readFile(file.files[0]);
      file.value = '';
    });
    dialog.addEventListener('dragover', event => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    dialog.addEventListener('drop', event => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      const files = event.dataTransfer.files;
      if (files.length > 1) {
        revision++;
        report('每次可导入一个 JSON 文件。', true);
      } else readFile(files[0]);
    });

    return {
      open(text = '', tab = 'script') {
        if (text && text !== script?.source) importText(text, false);
        else if (script) reportSummary();
        selectPanel(tab);
        if (!dialog.open) dialog.showModal();
      },
      close() { dialog.close(); },
      destroy() {
        revision++;
        dialog.close();
        dialog.remove();
      }
    };
  }

  const library = Object.freeze({mount});
  if (typeof module === 'object' && module.exports) module.exports = library;
  else host.HoldLabScriptLibrary = library;
})(globalThis);
