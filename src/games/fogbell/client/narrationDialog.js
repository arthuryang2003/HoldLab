(function(win){
  'use strict';
  function open({root,view,reference,submit}){
    const {HoldLabNarration:engine,FogScripts:scripts,HoldLabWiki:wiki}=win;
    const doc=root.ownerDocument;
    const existing=root.querySelector('.fogbell-narration-dialog');
    if(existing?.open)return existing;
    const humans=view.seats.filter(s=>s?.uid&&!s.bot).length;
    const minimum=Math.max(5,humans);
    const el=(tag,label,style)=>{
      const node=doc.createElement(tag);
      if(label)node.textContent=label;
      if(style)node.className=style;
      return node;
    };
    const label=r=>r.name===r.id?wiki.lookup(r.id)?.name||r.id:r.name;
    const dialog=el('dialog',null,'fogbell-editor-dialog fogbell-narration-dialog fog-narration-dialog');
    dialog.setAttribute('aria-label','系统说书人');
    const plans=new Map();
    for(let n=minimum;n<=9;n++){
      const plan=engine.autoPlan(reference,minimum,n);
      if(plan)plans.set(n,plan);
    }
    const size=el('select');
    size.setAttribute('aria-label','本局人数');
    for(const n of plans.keys())size.append(new win.Option(n+' 人',String(n)));
    size.value=String(Math.max(...plans.keys()));
    const toolbar=el('div',null,'fogbell-narration-toolbar');
    const summary=el('span',null,'fogbell-narration-summary');
    toolbar.append(size,summary);
    size.hidden=!plans.size;
    const list=el('div',null,'fogbell-narration-list');
    const status=el('p',null,'fogbell-narration-status');
    status.setAttribute('role','status');
    const button=(text,action)=>{
      const b=el('button',text,'fogbell-button');
      b.type='button';b.addEventListener('click',action);return b;
    };
    function start(test){
      const plan=plans.get(Number(size.value));
      if(!plan)return;
      if(submit({...plan,test})===true)dialog.close();
      else status.textContent='桌面状态已变化，请重新打开说书人。';
    }
    const play=button('开始对局',()=>start(false));
    const test=button('AI 测试',()=>start(true));
    test.dataset.action='test';play.dataset.action='start';
    play.classList.add('fogbell-primary');
    play.disabled=test.disabled=!plans.size;
    const footer=el('div',null,'fogbell-narration-toolbar fogbell-narration-footer');
    footer.append(button('关闭',()=>dialog.close()),test,play);
    function render(){
      const plan=plans.get(Number(size.value));
      const included=new Set(plan?.indices);
      const missing=[],excluded=[];
      list.replaceChildren();
      reference.roles.forEach((role,i)=>{
        if(included.has(i))return;
        const supported=role.effect&&Object.hasOwn(engine.labels,role.effect);
        (supported?excluded:missing).push(label(role));
      });
      summary.textContent=plan?humans+' 位真人 · '+(included.size-humans)+' 个 AI 补位':'当前人数下没有完整的可执行阵容';
      for(const [slot,index] of (plan?.indices??[]).entries()){
        const card=reference.roles[index],rule=scripts.roles[plan.keys[slot]];
        const row=el('div',null,'fogbell-narration-row');
        const scope=card.activeNights?' · 第 '+card.activeNights.join('、')+' 夜':'';
        row.append(el('strong',label(card)),el('span',engine.labels[rule.ability]+scope),el('small',rule.description));
        list.append(row);
      }
      if(missing.length)list.append(el('p','缺少可执行规则（'+missing.length+'）　'+missing.join('、')));
      if(excluded.length)list.append(el('p','本局未选入（'+excluded.length+'）　'+excluded.join('、')));
      status.textContent=plan?'仅使用上方已匹配的本桌规则。AI 测试会加快计时。':
        missing.length?'在剧本资料库补充含对应编号的规则文件，分享后再试。角色说明只能用于阅读。':
        '已匹配的规则组合无法满足本桌人数或阵营限制。';
    }
    size.addEventListener('change',render);
    dialog.append(el('h2','系统说书人'),el('p',reference.title+' · '+reference.roles.length+' 个候选','fogbell-narration-source'),toolbar,list,status,footer);
    render();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    if(doc.pointerLockElement)doc.exitPointerLock?.();
    root.append(dialog);dialog.showModal();return dialog;
  }
  win.HoldLabNarrationDialog=Object.freeze({open});
})(window);
