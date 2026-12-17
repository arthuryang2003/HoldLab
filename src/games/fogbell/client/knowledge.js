(function(win){
  'use strict';
  let current;
  function close(){
    const dialog=current;
    if(!dialog)return;
    current=undefined;dialog.close();dialog.remove();
  }
  function open({root,id,ids=[]}){
    const data=win.FogKnowledgeData,wiki=win.HoldLabWiki;
    let role=data?.entry(id);
    if(!root?.isConnected||!data||id!=null&&!role)return false;
    close();
    const doc=root.ownerDocument;
    function el(tag,text,cls){const n=doc.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;}
    function button(label,run,cls='fogbell-button'){const n=el('button',label,cls);n.type='button';n.onclick=run;return n;}
    const dialog=el('dialog',null,'fog-knowledge');dialog.setAttribute('aria-label','血染钟楼离线百科');
    const heading=el('header');heading.append(el('h2',role?'角色资料':'规则导读'),button('关闭',close));
    const toolbar=el('nav');toolbar.setAttribute('aria-label','百科阅读选项');
    const page=el('select');page.setAttribute('aria-label','选择角色');
    if(role){
      const keys=[...new Set([...ids,id].map(v=>data.entry(v)?.key).filter(Boolean))];
      for(const key of keys){const option=el('option',data.entry(key).name);option.value=key;page.append(option);}
      page.value=role.key;toolbar.append(page);
    }
    const status=el('p','离线资料 · 不连接网站','fog-knowledge-status');status.setAttribute('role','status');
    const formal=button('官网 ↗',async()=>{
      try{
        const done=role?.id&&wiki.articleURL(role.id)?await win.holdlab?.openRolePage(role.id):await win.holdlab?.openWikiRule(role?'首页':'规则概要');
        if(done)return;
      }catch{}
      status.textContent='无法打开系统浏览器。';
    },'fogbell-button fogbell-quiet fog-knowledge-official');
    toolbar.append(formal);
    const body=el('div',null,'fog-knowledge-body');
    const paragraph=(label,value)=>{const box=el('section');box.append(el('h3',label),el('p',value));return box;};
    function render(){
      if(role){
        body.replaceChildren(el('h2',role.name),el('p',role.ability));
      }else{
        const banner=el('p','桌内中文资料 · 基础规则与阅读提示','fog-knowledge-meta');
        const reading=el('section');reading.append(el('h3','怎么读角色技能'));
        const notes=el('ul');notes.append(...data.notes.map(text=>el('li',text)));reading.append(notes);
        body.replaceChildren(banner,reading,paragraph('本桌暗流涌动',
          '本地系统说书人适用 5–9 人。首夜没有恶魔袭击。白天每位活玩家最多主动提名一次，每位玩家最多被提名一次。处决由达到门槛的唯一最高票决定；死者各有一张遗票。'),
          paragraph('资料边界','本地提供角色摘要与通用阅读提示，不包含官网的完整运作说明、相克细则和案例。只有点击「官网」才会使用系统浏览器访问对应页面。'));
      }
      body.scrollTop=0;status.textContent='离线资料 · 不连接网站';
    }
    page.onchange=()=>{role=data.entry(page.value);render();};
    dialog.append(heading,toolbar,status,body);
    dialog.addEventListener('close',()=>{dialog.remove();if(current===dialog)current=undefined;},{once:true});
    if(doc.pointerLockElement)doc.exitPointerLock?.();
    root.append(dialog);current=dialog;render();dialog.showModal();return true;
  }
  win.HoldLabKnowledge=Object.freeze({open,close});
})(window);
