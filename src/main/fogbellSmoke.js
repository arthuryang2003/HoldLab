'use strict';
const assert = require('node:assert/strict');
const { CLUB_LAYOUT, CLUB_GAMES } = require('../shared/protocol');

// Use the normal lobby, terminal, chair, editor and game commands. Only skip walking distances.
module.exports = async function fogbellSmoke({ js, until, shot, getRoom, argv, wc }) {
  const pressE = () => js(`(() => {
    for(const type of ['keydown','keyup']) window.dispatchEvent(new KeyboardEvent(type,{key:'e',code:'KeyE',bubbles:true,cancelable:true}));
    return true;
  })()`);
  const root = ':is(#fogbell-floor,#fogbell-sidebar)';
  async function click(pattern, scope = root) {
    const result = await js(`(() => {
      const list=[...document.querySelectorAll(${JSON.stringify(scope+' button')})].filter(b=>b.checkVisibility()&&!b.disabled);
      const button=list.find(b=>${pattern}.test(b.textContent.trim()));
      if(!button)return list.map(b=>b.textContent.trim());
      button.click();return true;
    })()`);
    assert.equal(result,true,`Missing ${pattern} in ${scope}: ${JSON.stringify(result)}`);
  }
  function mouse(point){
    for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,button:'left',clickCount:1,...point});
  }
  async function realClick(selector){
    let result;
    await until(async()=>{
      result=await js(`(()=>{
        const b=document.querySelector(${JSON.stringify(selector)});if(!b||b.disabled)return {ready:false};
        b.scrollIntoView({block:'center'});
        const r=b.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2),hit=document.elementFromPoint(x,y);
        return {ready:b.contains(hit),x,y,w:r.width,h:r.height,hit:hit?.id||hit?.className||hit?.tagName};
      })()`);
      return result.ready;
    },`Not clickable: ${selector}`).catch(error=>{throw Error(error.message+' '+JSON.stringify(result));});
    mouse({x:result.x,y:result.y});
  }
  async function panel(open){
    const settled=()=>js(`(()=>{
      const btn=document.querySelector('#conn-bar #btn-fog-panel');
      const aside=document.getElementById('fogbell-sidebar');
      const canvas=document.querySelector('#scene3d-mount canvas').getBoundingClientRect();
      const r=aside.getBoundingClientRect(),box=aside.querySelector('.fogbell-hud');
      return btn?.checkVisibility()&&btn.getAttribute('aria-expanded')==='${open}'&&
        aside.hidden===${!open}&&box?.hidden===${!open}&&document.getElementById('sidebar').checkVisibility()===false&&
        (${open}?r.width>=280&&r.height>=innerHeight-2&&box.checkVisibility()&&canvas.right<=r.left+1&&box.scrollWidth<=box.clientWidth+1:
          canvas.right>=innerWidth-3);
    })()`);
    if(await js(`document.getElementById('fogbell-sidebar').hidden===${open}`))await realClick('#conn-bar #btn-fog-panel');
    await until(settled,'fogbell sidebar or canvas bounds incorrect');
    await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  }
  const friends=argv.includes('--whisper');
  if(friends)await js(`(()=>{
    const mode=document.getElementById('create-presentation');
    mode.value='walk';mode.dispatchEvent(new Event('change'));
    document.getElementById('create-enable-p2p').checked=false;
    document.getElementById('btn-create').click();return true;
  })()`);
  else await js(`(() => {
    const mode=document.querySelector('#ai-presentation');
    mode.value='walk';mode.dispatchEvent(new Event('change'));
    document.querySelector('#btn-ai-start').click();return true;
  })()`);
  await until(()=>getRoom()?.social?.world(1)?.actors.size===1,'practice room missing');
  const floor=getRoom().social.floors.get(1), walk=floor.walk;
  const actor=[...walk.actors.values()][0];
  const place=(x,z,yaw)=>{
    Object.assign(actor,{x,z,yaw,y:0,dx:0,dz:0,expires:0});
    assert.equal(walk.blocked(actor,0),false);
    walk.send();
  };
  await until(()=>js(`document.querySelector('#scene3d-mount canvas')?.checkVisibility()`),'no club canvas');
  const terminal=CLUB_LAYOUT.terminalPoker;
  place(terminal.x,terminal.z-1,0);
  await until(()=>js(`document.querySelector('#walk-status').textContent.includes('指定游戏')`),'terminal not ready');
  await pressE();
  await until(()=>js(`document.querySelector('#world-panel').open`),'picker not visible');
  await click(new RegExp(CLUB_GAMES.fogbell.label),'#world-panel-body');
  await until(()=>floor.game==='fogbell'&&floor.table,'no fogbell table');
  await until(()=>js(`!document.querySelector('#world-panel').open && HoldLab3D.getClubPresentation()?.game==='fogbell'`),'floor not visible');
  const mySeat=argv.includes('--side-seat')?3:0;
  const chair=walk.seats[mySeat], scale=1+1.7/Math.hypot(chair.x,chair.z), yaw=Math.atan2(-chair.x,-chair.z);
  place(chair.x*scale,chair.z*scale,yaw);
  await js(`HoldLab3D.setWalkYaw(${yaw});true`);
  assert.equal(walk.near(actor),mySeat);
  await until(()=>js('HoldLab3D.getClubPresentation()?.nearSeat==='+mySeat),'chair not available');
  await pressE();
  const table=floor.table, view=()=>table.view(actor.clientUid);
  await until(()=>view().selfSeat===mySeat,'not seated');
  await until(()=>js(`document.querySelector('#conn-bar #btn-fog-panel')?.checkVisibility() && HoldLab3D.getClubPresentation()?.fogSeats?.includes(${mySeat})`),'HUD missing');
  await until(()=>js(`(()=>{const pos=HoldLab3D.getSeatCharacterScreenPos(${mySeat}),canvas=document.querySelector('#scene3d-mount canvas');return pos&&Math.abs(pos.x-canvas.clientWidth*.5)<2&&pos.y>canvas.clientHeight*.55;})()`),'seated camera not behind local model');
  await until(()=>js("HoldLab3D.getClubPresentation()?.nameplates.some(p=>p.seat==="+mySeat+")"),'own nameplate missing');
  assert.ok(await js("document.querySelector('#btn-fog-stand').checkVisibility()"));
  await shot('fogbell-seated');
  assert.ok(await js(`document.getElementById('fogbell-sidebar').hidden&&!document.querySelector('#fogbell-floor [data-action=toggle-panel]')`));
  await panel(false);await panel(true);
  assert.ok(await js("!document.querySelector('.fogbell-hud').innerText.match(/封庭夜|内置玩法|编辑剧本|离座/)"));
  await shot('fogbell-waiting');
  if(argv.includes('--brewing-local')){
    const scope='dialog.fog-brewing-editor[open]';
    await click(/^本地剧本$/);
    assert.equal(await js(`document.querySelectorAll('${scope} .fog-role-sheet [data-role-id]').length`),22);
    await click(/^从空白创建$/,scope);
    assert.equal(await js(`document.querySelectorAll('${scope} input[type=checkbox]:checked').length`),0);
    await js(`(()=>{const s=[...document.querySelectorAll('${scope} select')].find(n=>[...n.options].some(o=>o.value==='9'));s.value='9';s.dispatchEvent(new Event('change'));return true;})()`);
    await click(/^随机生成剧本$/,scope);
    const selected=()=>js(`[...document.querySelectorAll('${scope} input[type=checkbox]:checked')].map(n=>n.value)`);
    const paper=()=>js(`[...document.querySelectorAll('${scope} .fog-role-sheet [data-role-id]')].map(n=>n.dataset.roleId)`);
    const generated=await selected();assert.ok(generated.includes('imp')&&generated.length>5&&generated.length<22);
    assert.deepEqual(await paper(),generated);
    assert.ok(await js(`(()=>{
      const d=document.querySelector('${scope}'),p=d.querySelector('.fog-role-sheet');
      const rows=[...p.querySelectorAll('[data-role-id]')].map(n=>n.getBoundingClientRect());
      return p.checkVisibility()&&d.scrollWidth<=d.clientWidth+1&&p.scrollWidth<=p.clientWidth+1&&
        rows.every((r,i)=>Math.abs(r.left-rows[0].left)<1&&(!i||r.top>=rows[i-1].bottom-1));
    })()`),'sheet is not vertical or horizontally overflows');
    await shot('brewing-portrait');
    await click(/^编辑角色$/,scope);assert.deepEqual(await selected(),generated);
    await click(/^剧本预览$/,scope);assert.deepEqual(await paper(),generated);
    await click(/^保存到本机$/,scope);
    await click(/^关闭$/,scope);
    await click(/^本地剧本$/);
    await click(/^从空白创建$/,scope);
    await js(`(()=>{const el=document.querySelector('${scope} select[aria-label="已保存剧本"]');el.closest('details').open=true;el.selectedIndex=1;el.dispatchEvent(new Event('change'));return true;})()`);
    assert.deepEqual(await selected(),generated);assert.deepEqual(await paper(),generated);
    await click(/^应用到本桌$/,scope);
    await until(()=>table.reference?.roles.length===generated.length,'local candidate pool not received');
    await until(()=>js(`document.querySelector('[data-action=brewing-test]')?.checkVisibility()`),'no local storyteller');
    await click(/^本桌角色表$/);
    const publicSheet='dialog.fog-brewing-script[open]';
    assert.deepEqual(await js(`[...document.querySelectorAll('${publicSheet} [data-role-id]')].map(n=>n.dataset.roleId)`),generated);
    await js(`document.querySelector('${publicSheet} details').open=true;true`);
    assert.ok(await js(`document.querySelector('${publicSheet} details').innerText.includes('首夜无袭击')`));
    await click(/^关闭$/,publicSheet);
    await click(/^AI 测试$/);
    await until(()=>view().brewing?.role&&view().phase==='night','no private brewing identity');
    await until(()=>js(`HoldLab3D.getClubPresentation()?.roomTheme==='fogbell-night'`),'night lighting missing');
    assert.equal(view().narration.seats,9);assert.equal(view().seats.filter(p=>p.uid).length,9);
    assert.ok(await js("!document.querySelector('.fogbell-identity [data-action=read-ability]')"));
    await until(()=>js(`document.querySelector('.fogbell-identity .fogbell-ability')?.textContent.length`),'no role summary');
    await click(/^AI 代打并快进$/);
    await until(()=>view().phase==='day','first dawn missed');
    const aiCard='.fogbell-table-card[data-fog-seat="8"] .seat-card';
    const allCards=()=>js(`(()=>{
      const list=[...document.querySelectorAll('.fogbell-table-card:not([hidden]) > .seat-card')];
      if(list.length!==9||new Set(list.map(b=>b.parentElement.dataset.fogSeat)).size!==9)return false;
      const rects=list.map(b=>b.getBoundingClientRect());
      return list.every((b,i)=>{
        const r=rects[i],face=b.querySelector('.seat-avatar').getBoundingClientRect(),name=b.querySelector('.seat-name').getBoundingClientRect();
        return r.width>=83&&r.height>=27&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))&&face.right<=name.left&&
          rects.slice(i+1).every(q=>r.right<=q.left||q.right<=r.left||r.bottom<=q.top||q.bottom<=r.top);
      });
    })()`);
    await panel(false);
    await until(allCards,'nine real poker-style seat cards must be clickable and not overlap');
    assert.equal(await js('HoldLab3D.getClubPresentation().roomTheme'),'fogbell-day');
    {
      const pos=await js(`(()=>{const r=document.querySelector('${aiCard}').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
      for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,button:'right',clickCount:1,...pos});
      await realClick('.fog-seat-note-menu:not([hidden]) button:nth-of-type(2)');
      await until(()=>js(`document.querySelector('${aiCard} .fog-seat-note')?.innerText==='疑恶'`),'seat note missing');
      assert.ok(await allCards());
      process.stdout.write('FOGBELL_LOCAL_NOTE_AND_LIGHT_OK\n');
    }
    await panel(true);
    await until(allCards,'opening sidebar obscured one of the nine seat cards');
    await until(()=>js(`(()=>{
      const left=document.getElementById('fogbell-sidebar').getBoundingClientRect().left;
      return [...document.querySelectorAll('.fogbell-table-card:not([hidden])')].every(card=>card.getBoundingClientRect().right<=left);
    })()`),'seat cards did not reflow beside sidebar');
    process.stdout.write('FOGBELL_SIDEBAR_OK nine seats beside sidebar\n');
    assert.ok(await js(`(()=>{
      const h=document.querySelector('.fogbell-hud'),history=h.querySelector(':scope > details:has(.fogbell-history)');
      return history&&!history.hidden&&!history.open&&history.firstElementChild.textContent==='说书人公告记录'&&!h.textContent.includes('桌上座位');
    })()`));
    await shot('fogbell-sidebar');
    await panel(false);
    await until(allCards,'seat cards not clickable again after closing the panel');
    await shot('fogbell-nine-seat-cards');
    await realClick(aiCard);
    await until(()=>js("document.querySelector('.fogbell-whisper')?.innerText.includes('电脑按本地规则')"),'AI thread did not open');
    require('electron').BrowserWindow.fromWebContents(wc)?.focus();wc.focus();
    await realClick('.fogbell-form input');
    await wc.insertText('昨晚查到什么？');
    await until(()=>js("document.querySelector('.fogbell-form input')?.value==='昨晚查到什么？'"),'AI chat text not received');
    await realClick('.fogbell-form button');
    await until(()=>view().messages.some(m=>m.from===8&&m.to===mySeat),'AI did not send a private reply');
    await until(()=>js("document.querySelectorAll('.fogbell-messages li').length===2"),'AI reply not rendered');
    await shot('fogbell-ai-whisper');
    const actions='.fog-brewing-controls';
    await until(()=>js(`Array.from(document.querySelectorAll('${actions} button')).some(b=>b.textContent==='提名')`),'nomination not shown');
    const pick=()=>js(`(()=>{const s=document.querySelector('${actions} select');s.selectedIndex=1;s.dispatchEvent(new Event('change'));return true;})()`);
    await click(/^提名$/,actions);await pick();
    assert.equal(view().phase,'day');assert.equal(view().brewing.standings.length,0);
    await shot('brewing-action-picker');
    await click(/^取消选择$/,actions);assert.equal(view().phase,'day');
    assert.equal(await js(`document.querySelector('${actions} select')===null`),true);
    await realClick(`${actions} [data-action=nominate]`);
    await until(()=>js(`!!document.querySelector('${actions} select')`),'real click did not open nomination');
    await panel(false);
    await realClick(aiCard);
    await panel(true);
    await until(()=>js(`document.querySelector('${actions} select')?.value==='8'`),'clicking spatial card did not select the nomination');
    await until(()=>js("document.querySelector('.fogbell-table-card[data-fog-seat=\"8\"]').classList.contains('fog-card-selected')"),'no selected card highlight');
    await realClick(`${actions} .fog-action-picker .fogbell-primary`);
    await until(()=>['vote','night','finished'].includes(view().phase),'nomination not adjudicated');
    if(view().phase==='vote'){
      await until(()=>js(`document.querySelector('${actions}')?.innerText.includes('至少需要')`),'no ballot threshold');
      await click(/赞成|^投票$/,actions);
      await until(()=>view().brewing.submitted||view().phase!=='vote','private vote receipt missing');
    }
    for(let i=0;i<160&&table.active;i++)assert.ok(table.stepTest());
    assert.equal(view().phase,'finished');assert.equal(view().roles.filter(Boolean).length,9);
    await until(()=>js("document.querySelector('.fogbell-hud')?.dataset.phase==='finished'"),'finished HUD missing');
    await click(/^返回等待$/);
    await until(()=>view().phase==='waiting'&&view().brewing===undefined,'local game end not reset');
    process.stdout.write('BREWING_LOCAL_OK portrait draft, public sheet and explicit target confirmation\n');
    return;
  }
  if(argv.includes('--wiki-desk')){
    await click(/^剧本与百科$/);
    const scope='dialog.fog-script-library[open]',reader='dialog.fog-knowledge[open]';
    assert.deepEqual(await js(`[...document.querySelectorAll('${scope} .fog-library-tabs button')].map(b=>b.textContent)`),['本桌剧本','角色百科']);
    assert.equal(await js("document.querySelectorAll('.fog-library-index li').length"),235);
    await js(`(()=>{const s=document.querySelector('[aria-label="搜索角色索引"]');s.value='Q宝';s.dispatchEvent(new Event('input'));return true;})()`);
    assert.equal(await js("document.querySelectorAll('.fog-library-index li').length"),1);
    await click(/^查能力$/,scope);
    assert.ok(await js(`document.querySelector('${reader} .fog-knowledge-body').innerText.includes('Q宝')`));
    await click(/关闭/,reader);
    await click(/暗流涌动/,scope);
    assert.equal(await js("document.querySelectorAll('.fog-library-index li').length"),22);
    await click(/^查能力$/,scope);
    assert.ok(await js(`document.querySelector('${reader} .fog-knowledge-body').innerText.includes('厨师')`));
    await js(`(()=>{const s=document.querySelector('${reader} select');s.value='fortune_teller';s.dispatchEvent(new Event('change'));return true;})()`);
    assert.ok(await js(`(()=>{const body=document.querySelector('${reader} .fog-knowledge-body');return body.innerText.includes('阳性')&&!/相关主题|时机与限制/.test(body.innerText)&&body.children.length===2;})()`));
    assert.equal(await js("document.querySelectorAll('.fog-knowledge-official').length"),1);
    await shot('wiki-role-offline');
    await click(/关闭/,reader);
    await shot('fogbell-unified-library');
    await click(/^导入剧本 JSON$/,scope);
    assert.ok(await js(`document.querySelector('${scope} .fog-library-import[open] input[type=file]')?.checkVisibility()`));
    assert.equal(wc.mainFrame.frames.length,0);
    assert.equal(await js("performance.getEntriesByType('resource').filter(e=>e.name.startsWith('https://clocktower-wiki.gstonegames.com')).length"),0);
    await click(/关闭/,scope);
    process.stdout.write('WIKI_DESK_OK 235 offline entries, unified library and optional import, zero external requests\n');return;
  }
  if(argv.includes('--import-script')){
    const fs=require('node:fs'),parser=require('../games/fogbell/reference');
    const source=fs.readFileSync(process.env.HOLDLAB_SCRIPT_FIXTURE,'utf8');
    const autoCatalog=argv.includes('--auto-catalog');
    const expected=parser.forTable(source);
    assert.ok(expected.ok,expected.error);
    await click(/^剧本与百科$/);
    const scope='dialog.fog-script-library[open]';
    await click(/^导入剧本 JSON$/,scope);
    await until(()=>js("!!document.querySelector('dialog.fog-script-library[open]')"),'script browser missing');
    if(autoCatalog){
      await js(`(()=>{
        if(localStorage.getItem('holdlab:role-catalog'))throw Error('use a clean test profile');
        const input=document.querySelector('input[aria-label="角色资料 JSON"]');
        document.querySelector('.fog-library-catalog-controls input').checked=true;
        const data=new DataTransfer();data.items.add(new File([${JSON.stringify(source)}],'catalog.json'));
        input.files=data.files;input.dispatchEvent(new Event('change'));return true;
      })()`);
      await until(()=>js("!!localStorage.getItem('holdlab:role-catalog')"),'catalog not remembered');
    }
    await js(`(()=>{
      const file=document.querySelector('.fog-library-inputs input[type=file]');
      const transfer=new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(autoCatalog?JSON.stringify(expected.roles.map(r=>({id:r.id}))):source)}],'example.json',{type:'application/json'}));
      file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));return true;
    })()`);
    await until(()=>js("document.querySelector('.fog-library-viewer')?.hidden===false"),'input file not read');
    const wiki=require('../games/fogbell/wiki');
    const localData=require('../games/fogbell/knowledgeData');
    const linked=expected.roles.filter(role=>localData.entry(role.id));
    const entries=await js("document.querySelectorAll('.fog-library-wiki').length");
    assert.equal(entries,linked.length);
    if(autoCatalog){
      await click(/清除本机角色资料/,scope);
      assert.equal(await js("localStorage.getItem('holdlab:role-catalog')"),null);
    }
    await shot('script-import');
    if(linked.length){
      const name=localData.entry(linked[0].id).name;
      const results=await js(`(()=>{
        const search=document.querySelector('.fog-library-toolbar input[type=search]');
        const filter=q=>{search.value=q;search.dispatchEvent(new Event('input'));};
        filter(${JSON.stringify(name)});
        const hit=document.querySelector('.fog-library-role-entry')?.textContent;
        filter('');
        return hit;
      })()`);
      assert.ok(results?.includes(name)&&results.includes(linked[0].id),'wiki name or id missing');
      assert.equal(await js("window.holdlab.openRolePage('invalid/path')"),false);
    }
    await click(/分享至本桌/,scope);
    await until(()=>!!view().reference,'shared script not applied');
    assert.deepEqual(parser.parse(view().reference).script.roles,expected.roles);
    assert.equal(view().canStart,false);
    await click(/关闭/,scope);
    if(autoCatalog){
      await click(/^开始对局$/);
      await until(()=>view().phase==='night'&&view().narration?.test===false,'quick start failed');
      assert.equal(view().narration.indices.length,6);
      process.stdout.write('CATALOG_OK quick start 6 seats\n');return;
    }
    if(argv.includes('--narrator-test')){
      await click(/系统说书人/);
      const setup='dialog.fog-narration-dialog[open]';
      await until(()=>js("!!document.querySelector('dialog.fog-narration-dialog[open]')"),'narration dialog missing');
      if(argv.includes('--eight-seats'))await js(`(()=>{
        const size=document.querySelector('.fogbell-narration-toolbar select');
        size.value='8';size.dispatchEvent(new Event('change'));return true;
      })()`);
      await shot('narration-config');
      if(expected.roles.every(role=>!role.effect)){
        assert.equal(await js("document.querySelector('.fogbell-narration-footer [data-action=start]').disabled"),true);
      }
      if(!require('../games/fogbell/narration').autoPlan(expected)){
        assert.ok(await js("document.querySelector('.fogbell-narration-footer [data-action=test]').disabled"));
        await click(/关闭/,setup);
        process.stdout.write('NO_SUBSTITUTION_OK\n');return;
      }
      await click(/AI 测试/,setup);
      await until(()=>view().phase==='night'&&view().narration?.test,'AI narration did not start');
      const first=view();
      if(argv.includes('--eight-seats'))assert.equal(first.narration.indices.length,8);
      assert.equal(first.seats.filter(s=>s.bot).length,first.narration.indices.length-1);
      assert.equal(first.narration.keys[first.narration.indices.indexOf(first.myIndex)],first.role);
      assert.equal(table.view(null).myIndex,null);
      await until(()=>js("!!document.querySelector('[data-action=step-test]')"),'fast forward missing');
      await click(/暂停/);
      await until(()=>view().paused,'test did not pause');
      await until(()=>js("document.querySelector('[data-action=step-test]').disabled"),'step available while paused');
      await shot('narration-night');
      await click(/继续/);
      await until(()=>!view().paused,'test did not resume');
      await click(/本局技能与规则/);
      await shot('narration-rules');
      await js("document.querySelector('.fogbell-script-dialog').close();true");
      const phases=new Set();
      for(let i=0;i<16&&view().phase!=='finished';i++){
        const stage=view().phase;
        phases.add(stage);
        await until(()=>js("document.querySelector('[data-action=step-test]')?.disabled===false"),'test controls not enabled');
        if(i===1||i===2)await shot('narration-'+stage);
        await click(/AI 代打并快进/);
        await until(()=>view().phase!==stage,'phase did not advance');
      }
      assert.ok(['night','day','vote'].every(p=>phases.has(p)));
      assert.equal(view().phase,'finished');
      assert.ok(view().winner&&view().revealedIndices.includes(first.myIndex));
      await until(()=>js("document.querySelector('.fogbell-prompt').textContent.includes('获胜')"),'no winner announcement');
      await shot('narration-results');
      await click(/再开一局/);
      await until(()=>view().roundId>first.roundId&&view().phase==='night','restart failed');
      await click(/返回等待/);
      await until(()=>view().phase==='waiting'&&!view().narration,'could not leave AI test');
      assert.equal(view().reference,first.reference);
      await until(()=>js("!!document.querySelector('[data-action=narration]')"),'setup not available after test');
      process.stdout.write('AI_NARRATOR_OK '+expected.roles.length+' roles, '+first.narration.indices.length+' seats\n');
      return;
    }
    assert.equal(view().myIndex,null);assert.equal(table.view(null).myIndex,null);
    assert.ok(await js("!document.querySelector('.fogbell-admin')?.innerText.match(/分配身份|收回身份/)"));
    if(linked.length){
      const role=linked[0],reader='dialog.fog-knowledge[open]', {shell}=require('electron');
      const open=shell.openExternal,requests=[];
      try{
        shell.openExternal=async url=>{requests.push(url);};
        await click(/^剧本与百科$/);
        await click(/^查能力$/,scope);
        assert.ok(await js(`document.querySelector('${reader} .fog-knowledge-body').innerText.includes(${JSON.stringify(localData.entry(role.id).name)})`));
        assert.equal(requests.length,0);assert.equal(wc.mainFrame.frames.length,0);
        await click(/官网/,reader);
        await until(()=>requests.length,'encyclopedia click not delivered');
        assert.deepEqual(requests,[wiki.articleURL(role.id)||wiki.ruleURL('首页')]);
        await click(/关闭/,reader);
        await click(/关闭/,scope);
      }finally{shell.openExternal=open;}
    }
    process.stdout.write('WIKI_LINKS_OK '+entries+' links\n');
    await shot('script-table');
    await click(/移除本桌剧本/);
    await until(()=>!view().reference,'reference reset failed');
    process.stdout.write('SCRIPT_IMPORT_OK '+expected.roles.length+' roles, '+expected.missing+' missing descriptions\n');
    return;
  }
  if(friends){
    await panel(false);
    const WebSocket=require('ws'),info=getRoom().info;
    const peer=new WebSocket(info.localUrl),packets=[];
    peer.on('message',data=>packets.push(JSON.parse(data)));
    await require('events').once(peer,'open');
    peer.send(JSON.stringify({type:'join',roomCode:info.roomCode,clientUid:'night-visitor',nickname:'来客',walk:true}));
    const remote=()=>[...walk.actors.values()].find(p=>p.clientUid==='night-visitor');
    await until(()=>remote(),'no visiting player');
    const q=walk.seats[8],factor=1+1.72/Math.hypot(q.x,q.z);
    Object.assign(remote(),{x:q.x*factor,z:q.z*factor,y:0,dx:0,dz:0,expires:0});
    peer.send(JSON.stringify({type:'world_interact',floorId:1}));
    await until(()=>js("HoldLab3D.getClubPresentation()?.fogSeats?.includes(8)"),'seat nine not rendered');
    await js("new Promise(resolve=>setTimeout(()=>resolve(true),600))");
    await until(()=>js("HoldLab3D.getClubPresentation().nameplates.some(p=>p.seat===8)"),'peer nameplate missing');
    await shot('fogbell-friends');
    await realClick('.fogbell-table-card[data-fog-seat="8"] .seat-card');
    await until(()=>js("document.querySelector('.fogbell-form input')?.checkVisibility()"),'nameplate click did not open whisper');
    require('electron').BrowserWindow.fromWebContents(wc)?.focus();wc.focus();
    await realClick('.fogbell-form input');
    await until(()=>js("document.activeElement===document.querySelector('.fogbell-form input')"),'chat input did not receive focus');
    await wc.insertText('今晚聊聊');
    await until(()=>js("document.querySelector('.fogbell-form input')?.value==='今晚聊聊'&&!document.querySelector('.fogbell-form button').disabled"),'desktop text input not received');
    for(const type of ['keyDown','char','keyUp'])wc.sendInputEvent({type,keyCode:'Enter'});
    await until(()=>packets.some(p=>p.selfSeat===8&&p.messages?.some(m=>m.text==='今晚聊聊')),'private message not received by Enter');
    await wc.insertText('再试发送按钮');
    await until(()=>js("document.querySelector('.fogbell-form input')?.value==='再试发送按钮'"),'second desktop text input not received');
    await realClick('.fogbell-form button');
    await until(()=>packets.some(p=>p.selfSeat===8&&p.messages?.some(m=>m.text==='再试发送按钮')),'private message not received by button');
    await shot('fogbell-whisper');
    const B=require('../games/fogbell/brewing');
    const rng=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
    let seed=1;
    for(;seed<1000;seed++){
      const roles=B.plan(B.ids,9,rng(seed)).roles;
      if(roles[mySeat]==='fortune_teller'&&roles[8]!=='virgin')break;
    }
    assert.ok(seed<1000,'no seed with a first-night two-target action');
    table.rng=rng(seed);
    await js(`(()=>{const s=document.querySelector('.fog-brewing-start select');s.value='9';s.dispatchEvent(new Event('change'));return true;})()`);
    await realClick('[data-action=brewing-start]');await until(()=>table.brewing?.phase==='night','default storyteller did not start');
    const night='.fog-action-picker[data-kind="night"]';
    await until(()=>js(`document.querySelectorAll('${night} select').length===2`),'no Fortune Teller action');
    // Night actions do not commandeer ordinary card clicks until enabled explicitly.
    const cards=i=>`.fogbell-table-card[data-fog-seat="${i}"] .seat-card`;
    await panel(false);
    await realClick(cards(8));
    await until(()=>js("document.querySelector('.fogbell-form input')?.checkVisibility()"),'night card no longer opens ordinary chat');
    await js("document.querySelector('.fogbell-whisper').open=false;true");
    await realClick(`${night} > .fogbell-quiet:first-of-type`);
    await panel(false);
    await realClick(cards(8));
    await until(()=>js(`document.querySelector('${night} select')?.value==='8'`),'first night target not selected');
    await realClick(cards(7));
    await until(()=>js(`Array.from(document.querySelectorAll('${night} select'),n=>n.value).join(',')==='8,7'`),'night click targets not selected');
    assert.equal(view().brewing.submitted,false);
    await panel(true);
    await realClick(`${night} .fogbell-primary`);
    await until(()=>view().brewing.confirmedTargets.join(',')==='8,7','night targets not submitted');
    assert.ok(table.advance());
    const clue=view().notes.find(note=>note.round===1&&/^9号与8号中(有|没有)恶魔。$/.test(note.text));
    assert.ok(clue,'server did not deliver the Fortune Teller result');
    assert.ok(!table.view(null).notes.length&&!table.view('night-visitor').notes.some(n=>n.text===clue.text));
    const clueText=JSON.stringify(clue.text);
    await until(()=>js(`(()=>{
      const list=document.querySelector('.fogbell-private .fogbell-clues');
      return list?.checkVisibility()&&list.innerText.includes(${clueText})&&
        !document.querySelector('.fogbell-announcement').textContent.includes(${clueText})&&
        !document.querySelector('.fogbell-history').textContent.includes(${clueText});
    })()`),'private Fortune Teller result not shown under the identity');
    await js("document.querySelector('.fogbell-clues').scrollIntoView({block:'nearest'});true");
    await shot('fogbell-private-storyteller-info');
    await until(()=>js("!!document.querySelector('.fog-brewing-controls [data-action=nominate]')"),'no nomination control');
    await realClick('.fog-brewing-controls [data-action=nominate]');
    await until(()=>js("!!document.querySelector('.fog-action-picker select')"),'no target picker');
    await js(`(()=>{const s=document.querySelector('.fog-action-picker select');s.value='8';s.dispatchEvent(new Event('change'));s.dataset.preserved='1';return true;})()`);
    await panel(false);
    peer.send(JSON.stringify({type:'fog_action',floorId:1,roundId:table.roundId,revision:table.revision,kind:'whisper',target:mySeat,text:'收到，九号回复'}));
    await until(()=>view().messages.some(m=>m.text==='收到，九号回复'),'seat nine could not reply');
    await until(()=>js("document.querySelector('.fogbell-whisper summary').textContent.includes('新消息')"),'no private unread receipt');
    assert.ok(await js("document.getElementById('fogbell-sidebar').hidden && document.getElementById('btn-fog-panel').textContent.includes('新私聊')"));
    await panel(true);
    assert.ok(await js("document.querySelector('.fog-action-picker select[data-preserved]')?.value==='8'"));
    await realClick('.fog-action-picker .fogbell-primary');
    await until(()=>packets.some(p=>p.brewing?.ballot?.nominee===8),'nomination did not reach seat nine');
    assert.equal(table.brewing.day.ballot.threshold,5);
    await shot('fogbell-nine-player-ballot');
    peer.close();process.stdout.write('FOGBELL_WHISPER_OK nine-seat avatar, real chat input and nomination\n');return;
  }
  await js("document.querySelector('#btn-fog-stand').click();true");
  await until(()=>js(`!HoldLab3D.getClubPresentation()?.seated && document.querySelector('#walk-hud').checkVisibility()`),'did not return to room');
  process.stdout.write('FOGBELL_CLUB_OK\n');
};
