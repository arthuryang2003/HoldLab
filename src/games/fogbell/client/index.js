(function (env, factory) {
  'use strict';
  const api = factory(env);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else env.HoldLabFogbell = api;
})(typeof globalThis === 'object' ? globalThis : this, function (env) {
  'use strict';
  const phases = {
    waiting: ['等待开局', '走到空椅按 E 入座。开局时，空位由电脑补齐。'],
    night: ['夜间行动', '存活玩家同时行动。请选择技能目标或结束行动。'],
    day: ['白天讨论', '讨论结束后，确认准备并进入放逐投票。'],
    vote: ['放逐投票', '投给其他存活玩家。唯一最高票者出局，平票无人出局。'],
    finished: ['终局', '可在座位名单中查看身份。']
  };
  const teams = { light: '守序方', fog: '影盟' };
  const TEXT_LIMIT = 120;
  const active = phase => ['night', 'day', 'vote'].includes(phase);
  const seatIndex = value => Number.isInteger(value) && value >= 0 && value < 9;
  const occupied = seat => !!seat && (typeof seat.uid === 'string' && seat.uid.length > 0 || seat.bot === true);
  const teamName = value => Object.hasOwn(teams, value) ? teams[value] : '';
  const text = value => typeof value === 'string' ? value : '';
  const lists = value => Array.isArray(value) ? value : [];
  const versionOf = ({ roundId, revision }) => ({ roundId, revision });
  const seatUid = (view, seat) => text(view?.seats?.[seat]?.uid);
  const noteKinds = [
    ['light', '疑善', '推测善良'], ['fog', '疑恶', '推测邪恶'],
    ['unsure', '存疑', '暂时存疑'], ['', '', '清除标记']
  ];
  let panelSerial = 0;

  // This is a permission list projected by the server, not an inference made
  // from roles or investigation results.
  function allowedWhispers(view) {
    const result = new Set();
    if (!view || !seatIndex(view.selfSeat) || !occupied(view.seats?.[view.selfSeat]) || view.seats[view.selfSeat].bot) return result;
    for (const seat of lists(view.whisperTargets)) {
      if (seatIndex(seat) && seat !== view.selfSeat && occupied(view.seats?.[seat]) && view.seats[seat].connected!==false) result.add(seat);
    }
    return result;
  }

  function mount(first, second) {
    const options = typeof first === 'function' ? { ...second, send: first } : first;
    const { root = options?.stage, send, notify, onConfigure, onPause, onEnd,
      panelToggle, panelHost, onPanelChange } = options || {};
    if (!root || typeof send !== 'function') throw new TypeError('Fogbell HUD needs a root and action sender');
    const doc = root.ownerDocument, win = doc.defaultView || env;
    const globals = name => win[name] ?? env[name];
    const roles = () => globals('FogScripts')?.roles;
    function role(id) { const index = roles(); return index && Object.hasOwn(index, id) ? index[id] : null; }
    function el(tag, cls, value) {
      const node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (value != null) node.textContent = value;
      return node;
    }
    function button(label, action, cls = 'fogbell-button') {
      const node = el('button', cls, label);
      node.type = 'button';
      node.addEventListener('click', action);
      return node;
    }
    function personalIcon(id, label) {
      const path = globals('FogScripts')?.roleIcon?.(id);
      if (typeof path !== 'string' || !path) return el('span', 'fogbell-icon', '◈');
      const namespace = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(namespace, 'svg'), line = doc.createElementNS(namespace, 'path');
      svg.setAttribute('class', 'fogbell-icon');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      if (label) svg.setAttribute('focusable', 'false');
      line.setAttribute('d', path);
      svg.append(line);
      return svg;
    }

    const box = el(panelHost ? 'section' : 'aside', 'fogbell-hud');
    box.id = `fogbell-panel-${++panelSerial}`;
    box.hidden = true;
    box.setAttribute('aria-label', '血染钟楼 · 牌桌面板');
    const toggle = panelToggle || el('button', 'fogbell-button fogbell-panel-toggle');
    toggle.type = 'button';
    toggle.dataset.action = 'toggle-panel';
    toggle.setAttribute('aria-controls', panelHost?.id || box.id);
    toggle.setAttribute('aria-expanded', 'false');
    const onPanelClick = () => setPanel(box.hidden);
    toggle.addEventListener('click', onPanelClick);
    function syncToggle() {
      const label = ['剧本与操作', unread.size && '新私聊', unseenRole && '新身份', needsAction && box.hidden && '待操作']
        .filter(Boolean).join(' · ');
      if (toggle.textContent !== label) toggle.textContent = label;
    }
    function setPanel(open) {
      if ((closed && open) || box.hidden === !open) return;
      box.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) {
        unseenRole = false;
        box.scrollTop = 0;
        if (doc.pointerLockElement) doc.exitPointerLock?.();
      } else dm.open = false;
      syncToggle();
      onPanelChange?.(open);
    }
    const heading = el('header', 'fogbell-header');
    const title = el('h2', null, '血染钟楼'), time = el('span', 'fogbell-time');
    const phaseLine = el('p', 'fogbell-phase', '正在同步牌桌…');
    phaseLine.setAttribute('aria-live', 'polite');
    heading.append(title, time, phaseLine);
    const prompt = el('p', 'fogbell-prompt');
    const announcement = el('p', 'fogbell-announcement');
    announcement.setAttribute('aria-live', 'polite');
    const controls = el('div', 'fogbell-actions');
    const own = el('section', 'fogbell-private');
    const identity = el('div', 'fogbell-identity'), clueList = el('ul', 'fogbell-clues');
    own.append(identity,clueList);
    function closeReader(){
      globals('HoldLabKnowledge')?.close();
    }
    const roster = el('details', 'fogbell-fold');
    const seats = el('ol', 'fogbell-seats');
    roster.append(el('summary', null, '终局身份'), seats);
    roster.hidden = true;
    const history = el('details', 'fogbell-fold');
    const historyRows = el('ol', 'fogbell-history');
    history.append(el('summary', null, '说书人公告记录'), historyRows);
    const dm = el('details', 'fogbell-fold fogbell-whisper');
    const dmHeading = el('summary', null, '玩家私聊');
    const dmHistory = el('ul', 'fogbell-messages'), dmTargets = el('div', 'fogbell-actions');
    dmHistory.setAttribute('aria-label', '我的私聊记录');
    const form = el('form', 'fogbell-form');
    const input = el('input');
    input.type = 'text'; input.maxLength = TEXT_LIMIT; input.autocomplete = 'off';
    const submit = el('button', 'fogbell-button', '发送'); submit.type = 'submit';
    form.append(input, submit);
    const dmHint=el('p','fogbell-prompt');
    dm.append(dmHeading, dmHint, dmTargets, dmHistory, form);
    const status = el('p', 'fogbell-status'); status.setAttribute('role', 'status');
    const admin = el('div', 'fogbell-actions fogbell-admin');
    for (const section of [own, controls, dm, history, admin, time, form]) section.hidden = true;
    const scriptHost = el('dialog', 'fogbell-editor-dialog fogbell-script-dialog');
    scriptHost.setAttribute('aria-label', '查看剧本');
    const scriptBody = el('div', 'fogbell-script-body');
    scriptHost.append(scriptBody, button('关闭', () => scriptHost.close()));
    const scriptButton = button('查看剧本', openScript);
    scriptButton.dataset.action = 'script';
    const links=el('div','fogbell-library-actions');
    box.append(heading, announcement, prompt, controls, status, dm, own, history, roster, links, admin);
    const editorHost = el('dialog', 'fogbell-editor-dialog');
    editorHost.setAttribute('aria-label', '编辑血染钟楼剧本');
    const editorRoot = el('div'); editorHost.append(editorRoot);
    const tableCards=el('div','fogbell-table-cards');
    tableCards.setAttribute('aria-label','桌上玩家座位卡');
    const noteHint = el('span', 'fog-seat-note-hint', '右键，或按 Shift+F10，打开仅自己可见的推理标记。');
    noteHint.id = `${box.id}-note-hint`;
    const noteMenu = el('div', 'fog-seat-note-menu');
    noteMenu.setAttribute('role', 'menu');
    noteMenu.hidden = true;
    const noteItems = noteKinds.map(([kind, , label]) => {
      const item = button(label, () => setSeatNote(kind), 'fog-seat-note-item');
      item.setAttribute('role', 'menuitemradio');
      item.tabIndex = -1;
      noteMenu.append(item);
      return item;
    });
    root.replaceChildren(tableCards, noteHint, noteMenu, ...(!panelToggle ? [toggle] : []), ...(!panelHost ? [box] : []), editorHost, scriptHost);
    if (panelHost) {
      panelHost.classList.toggle('fogbell-panel-host', true);
      panelHost.replaceChildren(box);
    }
    root.hidden = false;

    let view = null, target = null, closed = false, editor = null, lastPhaseText = '';
    let threads = new Map(), lastMessages = [];
    const unread = new Map(), peerButtons = new Map();
    let unseenRole = false, needsAction = false;
    syncToggle();
    let library,libraryOwner,brewingEditor,brewingEditorOwner,brewingSeats=5;
    let selectedTargets=[],targetPrompt='',dayKind=null,dayKey='',controlKey='',refreshTargets=null,cardTargeting=false;
    const cards=new Map();
    // These guesses belong to this HUD only; never add them to view or an action payload.
    const seatNotes = new Map();
    let noteSeat = null;
    const noteAvailable = seat => local() && seat !== view.selfSeat && !!seatUid(view, seat);
    const closeSeatNotes = (restoreFocus = false) => {
      if (noteSeat === null) return;
      const card = cards.get(noteSeat);
      noteSeat = null;
      noteMenu.hidden = true;
      if (restoreFocus && card && !card.host.hidden) card.action.focus({preventScroll:true});
    };
    function layoutNoteMenu() {
      if (noteSeat === null) return;
      const card = cards.get(noteSeat);
      if (!card || card.host.hidden) return closeSeatNotes();
      const anchor = card.host.getBoundingClientRect(), bounds = tableCards.getBoundingClientRect();
      const inset = 4, width = noteMenu.offsetWidth, height = noteMenu.offsetHeight;
      const left = Math.max(bounds.left + inset, Math.min(anchor.left, bounds.right - width - inset));
      const top = anchor.bottom + inset + height <= bounds.bottom - inset ? anchor.bottom + inset : anchor.top - height - inset;
      noteMenu.style.left = `${Math.round(left)}px`;
      noteMenu.style.top = `${Math.round(Math.max(bounds.top + inset, top))}px`;
    }
    function openSeatNotes(seat, event) {
      const card = cards.get(seat);
      if (closed || !card || card.host.hidden || !noteAvailable(seat)) return;
      event.preventDefault();
      event.stopPropagation();
      if (doc.pointerLockElement) doc.exitPointerLock?.();
      noteSeat = seat;
      noteMenu.setAttribute('aria-label', `${seat+1} 号 ${rosterName(seat)}的推理标记 · 仅自己可见`);
      const current = seatNotes.get(seat) ?? '';
      noteItems.forEach((item, index) => item.setAttribute('aria-checked', String(noteKinds[index][0] === current)));
      noteMenu.hidden = false;
      layoutNoteMenu();
      noteItems[noteKinds.findIndex(([kind]) => kind === current)].focus({preventScroll:true});
    }
    function setSeatNote(kind) {
      if (noteSeat === null || !noteAvailable(noteSeat)) return;
      if (kind) seatNotes.set(noteSeat, kind);
      else seatNotes.delete(noteSeat);
      updateSeatNote(noteSeat, cards.get(noteSeat));
      closeSeatNotes(true);
    }
    function updateSeatNote(seat, card) {
      const player = view.seats[seat], enabled = noteAvailable(seat);
      const note = enabled && noteKinds.find(([kind]) => kind === seatNotes.get(seat));
      card.note.hidden = !note;
      const badge = note ? note[1] : '';
      if (card.note.textContent !== badge) card.note.textContent = badge;
      card.note.dataset.tone = note ? note[0] : '';
      const label = `${seat+1} 号 ${card.name.textContent}${player.bot?'，电脑':''}`;
      card.action.setAttribute('aria-label', note ? `${label}，我的推理：${note[2]}` : label);
      card.action.title = enabled ? `${rosterName(seat)} · 右键添加推理标记（仅自己可见）` : rosterName(seat);
      if (enabled) {
        card.action.setAttribute('aria-describedby', noteHint.id);
        card.action.setAttribute('aria-keyshortcuts', 'Shift+F10');
      } else {
        card.action.removeAttribute('aria-describedby');
        card.action.removeAttribute('aria-keyshortcuts');
      }
    }
    function syncSeatNotes(next) {
      const seat = next.selfSeat;
      if (next.floorId !== view?.floorId || next.roundId !== view?.roundId || seat !== view?.selfSeat ||
        seatUid(next, seat) !== seatUid(view, seat) || (next.phase === 'waiting') !== (view?.phase === 'waiting')) {
        closeSeatNotes();
        seatNotes.clear();
        return;
      }
      for (const i of seatNotes.keys()) if (seatUid(next,i) !== seatUid(view,i)) seatNotes.delete(i);
      if (noteSeat !== null && seatUid(next,noteSeat) !== seatUid(view,noteSeat)) closeSeatNotes();
    }
    noteMenu.addEventListener('keydown', event => {
      if (event.key === 'Tab') return closeSeatNotes(true);
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); closeSeatNotes(true); return;
      }
      const index = noteItems.indexOf(doc.activeElement), length = noteItems.length;
      const next = event.key === 'ArrowDown' ? (index+1)%length : event.key === 'ArrowUp' ? (index+length-1)%length :
        event.key === 'Home' ? 0 : event.key === 'End' ? length-1 : -1;
      if (next < 0) return;
      event.preventDefault(); event.stopPropagation(); noteItems[next].focus({preventScroll:true});
    });
    noteMenu.addEventListener('focusout', event => { if (!noteMenu.contains(event.relatedTarget)) closeSeatNotes(); });
    const onNoteOutside = event => { if (noteSeat !== null && !noteMenu.contains(event.target)) closeSeatNotes(); };
    win.addEventListener('pointerdown', onNoteOutside);
    const externalObstacles=doc.querySelectorAll?.('#conn-bar, #walk-hud')??[];
    let cardFrame=null,lastLayout=-100;
    function updateCardStates(){
      for(const [i,card] of cards){
        const player=view?.seats?.[i];
        const marked=selectedTargets.includes(i), nominated=view?.brewing?.ballot?.nominee===i;
        card.host.classList.toggle('fog-card-selected',marked);
        card.host.classList.toggle('fog-card-nominee',nominated);
        card.host.classList.toggle('fog-card-unread',unread.has(i));
        card.host.classList.toggle('fog-card-dead',player?.alive===false&&view?.phase!=='waiting');
        const status=[`${i+1} 号`,i===view?.selfSeat?'你':player?.bot?'电脑':player?.connected===false?'离线':'',
          nominated?'被提名':marked?'已选':unread.has(i)?'新私聊':player?.alive===false&&view?.phase!=='waiting'?'出局':''].filter(Boolean).join(' · ');
        if(card.status.textContent!==status)card.status.textContent=status;
      }
    }
    function layoutCards(time){
      if(closed)return;
      if(cards.size&&time-lastLayout>=27){
        lastLayout=time;
        // The external sidebar is outside the table viewport; only avoid HUD overlays here.
        const visible=[...externalObstacles].filter(node=>!node.hidden)
          .map(node=>node.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
        const placed=new Map(lists(globals('HoldLab3D')?.layoutFogSeatCards?.(visible)).map(rect=>[rect.seat,rect]));
        for(const [seat,card] of cards){
          const rect=placed.get(seat);
          card.host.hidden=!rect;
          if(!rect)continue;
          const {x,y,width,height,speaking}=rect;
          const key=[x,y,width,height].map(Math.round).join(':');
          if(key!==card.position){
            card.position=key;
            Object.assign(card.host.style,{left:`${Math.round(x)}px`,top:`${Math.round(y)}px`,width:`${Math.round(width)}px`,height:`${Math.round(height)}px`});
          }
          card.host.classList.toggle('fog-card-speaking',speaking);
        }
        layoutNoteMenu();
      }
      cardFrame=win.requestAnimationFrame(layoutCards);
    }
    function updateCards(){
      if(!win.requestAnimationFrame||!globals('HoldLab3D')?.layoutFogSeatCards)return;
      if(!local()){
        cards.clear();tableCards.replaceChildren();
        if(cardFrame!==null)win.cancelAnimationFrame(cardFrame);
        cardFrame=null;lastLayout=-100;return;
      }
      for(const [i,card] of cards)if(!occupied(view.seats[i])){card.host.remove();cards.delete(i);}
      for(const [i,player] of lists(view.seats).entries())if(seatIndex(i)&&occupied(player)){
        let card=cards.get(i);
        if(!card){
          const host=el('div','opponent-slot fogbell-table-card');host.dataset.fogSeat=String(i);host.hidden=true;
          const face=el('span','seat-avatar'),portrait=el('span','seat-portrait');
          face.setAttribute('aria-hidden','true');portrait.append(face);
          const name=el('span','seat-name'),nameLine=el('span','seat-name-line');
          const note=el('span','fog-seat-note');note.setAttribute('aria-hidden','true');nameLine.append(name,note);
          const status=el('span','seat-stack-line fog-card-status'),info=el('span','seat-identity');info.append(nameLine,status);
          const row=el('span','seat-top-row');row.append(portrait,info);
          const action=button('',()=>selectSeat(i),'seat-card is-opponent');action.append(row);
          action.addEventListener('contextmenu', event=>openSeatNotes(i,event));
          action.addEventListener('keydown', event=>{
            if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')openSeatNotes(i,event);
          });
          host.append(action);tableCards.append(host);cards.set(i,card={host,action,face,name,status,note});
        }
        const avatars=globals('HoldLabProtocol')?.AVATARS??[];
        const face=(avatars.find(a=>a.id===player.avatar)??avatars[i%avatars.length])?.emoji??'●';
        if(card.face.textContent!==face)card.face.textContent=face;
        const name=rosterName(i).replace(/ · 电脑$/u,'');
        if(card.name.textContent!==name)card.name.textContent=name;
        card.host.classList.toggle('fog-card-self',i===view.selfSeat);
        card.action.classList.toggle('my-plaque',i===view.selfSeat);
        updateSeatNote(i,card);
      }
      updateCardStates();
      if(cardFrame===null)cardFrame=win.requestAnimationFrame(layoutCards);
    }
    const brewingTeam=value=>value==='light'?'善良方':value==='fog'?'邪恶方':'';
    const brewingRole=id=>globals('FogBrewing')?.roles?.[id];
    const referenceCommand=changes=>options.onReference?.(changes,versionOf(view))===true;
    let narrationDialog=null;
    const cardName=card=>card?.name===card?.id?(globals('HoldLabWiki')?.lookup(card?.id)?.name||card?.name):card?.name;
    const nightHint=card=>card?.activeNights?.length?' 生效夜晚 · 第 '+card.activeNights.join('、')+' 夜。':'';
    function openNarration(){
      if(!view?.reference||!managing()||view.phase!=='waiting')return false;
      const reference=globals('HoldLabReference').parse(view.reference).script;
      const version=versionOf(view);
      if(doc.pointerLockElement)doc.exitPointerLock?.();
      narrationDialog=globals('HoldLabNarrationDialog').open({root,view,reference,
        submit:plan=>options.onReference?.({narration:plan},version)===true});
      if(!narrationDialog)return report('请确保有 5–9 个可用角色，且人数不少于已入座玩家。',true);
      return true;
    }
    function openLibrary(text,tab){
      if(!view||closed)return;
      const api=globals('HoldLabScriptLibrary');
      if(!api)return report('无法载入剧本工具。',true);
      const owner=managing()&&view.phase==='waiting';
      if(!library||libraryOwner!==owner){
        library?.destroy();libraryOwner=owner;
        library=api.mount({root,onShare:owner?source=>{
          if(!managing()||view.phase!=='waiting')return false;
          const parsed=globals('HoldLabReference').forTable(source);
          if(!parsed.ok)return report(parsed.error,true);
          return referenceCommand({reference:parsed.source});
        }:undefined});
      }
      if(doc.pointerLockElement)doc.exitPointerLock?.();
      const source=text??view.reference??'';
      library.open(source,tab??(source?'script':'index'));
    }
    const localButton=button('本地剧本',()=>{
      const api=globals('HoldLabBrewingEditor');
      if(!api||!view)return;
      const owner=managing()&&view.phase==='waiting';
      if(!brewingEditor||owner!==brewingEditorOwner){
        brewingEditor?.destroy();brewingEditorOwner=owner;
        brewingEditor=api.mount({root,seats:brewingSeats,onShare:owner?(source,n)=>{
          if(!managing()||view.phase!=='waiting')return false;
          const parsed=globals('HoldLabReference').forTable(source);
          if(!parsed.ok)return report(parsed.error,true);
          brewingSeats=n;
          return referenceCommand({reference:parsed.source});
        }:null});
      }
      if(doc.pointerLockElement)doc.exitPointerLock?.();
      brewingEditor.open();
    },'fogbell-button fogbell-primary');
    localButton.dataset.action='local-script';
    const libraryButton=button('剧本与百科',()=>openLibrary(),'fogbell-button fogbell-quiet');
    libraryButton.dataset.action='library';
    links.append(localButton,libraryButton,scriptButton);
    libraryButton.hidden=!globals('HoldLabScriptLibrary');
    function openScript() {
      if (!view || scriptHost.open) return;
      const script = view.config?.script;
      const rolesList = el('ul', 'fogbell-script-roles');
      const publicData=view.reference?globals('HoldLabReference').parse(view.reference).script:null;
      const publicIds=view.brewing?lists(script?.roles):globals('FogBrewing')?.pool(publicData);
      const renderer=globals('HoldLabBrewingEditor')?.sheet;
      scriptHost.classList.toggle('fog-brewing-script',!!publicIds);
      if(publicIds&&renderer){
        const rules=el('details','fog-sheet-rules');
        rules.append(el('summary',null,'查看胜负与行动规则'),
          el('p',null,'首夜无袭击。每天每位活人至多主动提名一次，每位玩家至多被提名一次。票数须达到存活人数的一半（向上取整）；最高票平票则无人处决。死者只有一张遗票。'),
          el('p',null,'恶魔死亡且无人接任时善良方获胜；恶魔仍活着且只剩两人存活时邪恶方获胜。圣徒和镇长可能改变结果。'));
        scriptBody.replaceChildren(renderer(doc,{title:publicData?.title??script?.title,ids:publicIds,seats:view.brewing?script?.seats:undefined}),rules);
        if(doc.pointerLockElement)doc.exitPointerLock?.();
        scriptHost.showModal();return;
      }
      const reference=view.narration&&view.reference?globals('HoldLabReference').parse(view.reference).script:null;
      const cards=reference?view.narration.indices.map(i=>reference.roles[i]):[];
      const keys=reference?script.roles:[...new Set(lists(script?.roles))];
      for (const [i,id] of keys.entries()) {
        const info = role(id);
        if (!info) continue;
        const row = el('li');
        const count = script.roles.filter(key => key === id).length;
        const name=cardName(cards[i]);
        row.append(personalIcon(info.id, info.label), el('strong', null, name?name+' · '+globals('HoldLabNarration').labels[info.ability]:count > 1 ? `${info.label} × ${count}` : info.label),
          el('span', null, teamName(info.team)), el('small', null, info.description+nightHint(cards[i])));
        rolesList.append(row);
      }
      const attacker=cardName(cards[keys.indexOf('blade')])||'刃手';
      scriptBody.replaceChildren(el('h2', null, text(script?.title) || '血染钟楼'),
        el('p', null, text(script?.description)), el('h3', null, '胜负与行动规则'),
        el('p', null, '5–9 人。夜间存活玩家同时行动。首夜无袭击，第二夜起'+attacker+'可袭击一名守序方玩家。'),
        el('p', null, '白天讨论结束后投票放逐，只能投给其他存活玩家。唯一最高票者出局，平票无人出局。出局者不再行动。'),
        el('p', null, attacker+'出局，守序方获胜。影盟存活人数达到守序方人数，或第 5 日投票后仍未分出胜负，影盟获胜。'),
        el('h3', null, '剧本角色'), rolesList);
      if (doc.pointerLockElement) doc.exitPointerLock?.();
      scriptHost.showModal();
    }
    const local = () => seatIndex(view?.selfSeat) && occupied(view.seats?.[view.selfSeat]);
    const managing = () => view?.canManage === true;
    const rosterName = seat => {
      const player = view?.seats?.[seat];
      return text(player?.name || player?.nickname) || `${seat + 1} 号位`;
    };
    function report(message, outside = false) {
      status.textContent = message;
      if (outside && typeof notify === 'function') notify(message);
      return false;
    }
    function transmit(action) {
      if (closed || !view) return false;
      try {
        if (send({ ...action, ...versionOf(view) }) === false) return report('未能发送，请检查房间连接。');
        status.textContent = '';
        return true;
      } catch (_) { return report('未能发送，请检查房间连接。'); }
    }
    function control(callback, fallback, ...args) {
      if (!view || closed) return false;
      if (typeof callback !== 'function') return transmit(fallback);
      try {
        if (callback(...args, versionOf(view)) === false) return report('未能发送，请检查房间连接。');
        return true;
      } catch (_) { return report('未能发送，请检查房间连接。'); }
    }
    function syncCompose() {
      const allowed = allowedWhispers(view);
      if (!allowed.has(target) && !threads.has(target)) target = null;
      form.hidden = !allowed.has(target);
      if (form.hidden) input.value = '';
      if (!form.hidden) {
        input.setAttribute('aria-label', `私聊 ${rosterName(target)}`);
        input.placeholder = `发给 ${rosterName(target)}`;
      }
      const count = [...unread.values()].reduce((sum, amount) => sum + amount, 0);
      syncToggle();
      const heading = target === null ? '玩家私聊' : `私聊 · ${rosterName(target)}`;
      dmHeading.textContent = count ? `${heading}（${count} 条新消息）` : heading;
      const computer=target!==null&&view?.seats[target]?.bot;
      dmHint.textContent=computer?'电脑按本地规则回复，不联网。':
        allowed.size?'选择真人或电脑玩家，私聊不公开。':'暂无可私聊的玩家，离线或未入座的玩家不接收消息。';
      dmHint.hidden=allowed.size>0&&target!==null&&!computer;
      updateCardStates();
      submit.disabled = form.hidden || !input.value.trim();
    }
    function openWhisper(seat) {
      if (closed || !allowedWhispers(view).has(seat)) return report('该座位目前不能私聊。', true);
      if (target !== seat) input.value = '';
      target = seat;
      setPanel(true);
      unread.delete(seat);
      dm.open = true;
      status.textContent = '';
      syncCompose();
      renderThreads();
      input.focus();
      return true;
    }
    function selectSeat(seat){
      const state=view?.brewing;
      const task=!view?.paused&&(view?.phase==='day'?lists(state?.choices).find(choice=>choice.kind===dayKind):
        cardTargeting&&!state?.submitted?state?.prompt:null);
      if(task&&refreshTargets){
        if(!task.targets.includes(seat))return report('这个座位不是当前动作的合法目标。',true);
        if(task.count===1)selectedTargets=[seat];
        else if(selectedTargets.includes(seat))selectedTargets=selectedTargets.map(i=>i===seat?null:i);
        else{
          const slot=Array.from({length:task.count},(_,i)=>i).find(i=>!seatIndex(selectedTargets[i]));
          selectedTargets[slot??task.count-1]=seat;
        }
        refreshTargets();return true;
      }
      if(seat===view?.selfSeat){setPanel(true);return true;}
      return openWhisper(seat);
    }
    const onWhisper = event => selectSeat(event?.detail?.seat);
    win.addEventListener('fog-whisper', onWhisper);
    input.addEventListener('input', syncCompose);
    input.addEventListener('keydown',event=>{
      if(event.key!=='Enter'||event.isComposing||event.keyCode===229||event.repeat)return;
      event.preventDefault();
      if(!submit.disabled)form.requestSubmit(submit);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const message = input.value.trim();
      if (!allowedWhispers(view).has(target)) return report('这位玩家已离线或离座，消息未发送。',true);
      if (!message || message.length > TEXT_LIMIT) return;
      if (transmit({ kind: 'whisper', target, text: message })) input.value = '';
      syncCompose();
    });
    function closeEditor() {
      editor?.close(); editor = null;
      if (editorHost.open) editorHost.close();
    }
    editorHost.addEventListener('close', () => {
      if (!editorHost.open) { editor?.close(); editor = null; }
    });
    function openEditor() {
      if (!view || closed || !managing() || view.phase !== 'waiting') return false;
      if (editorHost.open) return true;
      const api = globals('HoldLabFogEditor');
      if (typeof api?.mountEditor !== 'function') {
        if (typeof options.onSettings === 'function') return options.onSettings(view.config?.script) !== false;
        return report('剧本编辑器暂不可用。', true);
      }
      editor = api.mountEditor(editorRoot, {
        script: view.config?.script,
        onReference:source=>{closeEditor();openLibrary(source);},
        onCancel: closeEditor,
        onApply: script => {
          if (!managing() || view.phase !== 'waiting') return false;
          const ok = control(onConfigure, { kind: 'configure', script }, script);
          if (ok) closeEditor();
          return ok;
        }
      });
      if (doc.pointerLockElement) doc.exitPointerLock?.();
      editorHost.showModal();
      return true;
    }

    function updateClock() {
      if (!view || !active(view.phase)) { time.hidden = true; return; }
      const end = view.endsAt;
      const clock = view.paused ? (Number.isFinite(view.remainingMs) ? `暂停 · ${Math.ceil(view.remainingMs / 1000)} 秒` : '暂停') : Number.isFinite(end) && end > 0
        ? `${Math.max(0, Math.ceil((end - Date.now()) / 1000))} 秒` : '进行中';
      time.hidden = false;
      if (time.textContent !== clock) time.textContent = clock;
    }
    const tick = win.setInterval(updateClock, 250);
    tick?.unref?.();

    function renderThreads() {
      const messages = threads.get(target) || [];
      dmHistory.replaceChildren(...messages.map(message => {
        const row = el('li');
        row.append(el('strong', null, message.from === view.selfSeat ? '你' : rosterName(message.from)),
          el('span', null, text(message.text)));
        return row;
      }));
      dmHistory.hidden = !messages.length;
      dmHistory.scrollTop = dmHistory.scrollHeight;
      const peers = new Set([...allowedWhispers(view), ...threads.keys()]);
      for (const [seat, item] of peerButtons) {
        if (!peers.has(seat)) { item.remove(); peerButtons.delete(seat); }
      }
      // Keep existing thread buttons in place when unread counts change, so a
      // message arriving while the player is tabbing does not move their focus.
      for (const [index, seat] of [...peers].sort((a, b) => a - b).entries()) {
        let item = peerButtons.get(seat);
        if (!item) {
          item = button('', () => {
            if (allowedWhispers(view).has(seat)) openWhisper(seat);
            else {
              target = seat;
              unread.delete(seat);
              syncCompose();
              renderThreads();
            }
          }, 'fogbell-button fogbell-quiet');
          peerButtons.set(seat, item);
          dmTargets.insertBefore(item, dmTargets.children[index] ?? null);
        }
        const count = unread.get(seat);
        const label = count ? `${rosterName(seat)}（${count}）` : rosterName(seat);
        if (item.textContent !== label) item.textContent = label;
        item.setAttribute('aria-pressed', String(target === seat));
      }
    }
    function updateThreads() {
      const messages = local() ? lists(view.messages).filter(message => message &&
        (message.from === view.selfSeat || message.to === view.selfSeat) &&
        seatIndex(message.from) && seatIndex(message.to)) : [];
      const key = message => JSON.stringify([message.from, message.to, message.text, message.at]);
      const previous = new Map();
      for (const message of lastMessages) previous.set(key(message), (previous.get(key(message)) || 0) + 1);
      threads = new Map();
      for (const message of messages) {
        const incoming = message.to === view.selfSeat;
        const other = incoming ? message.from : message.to;
        if (!threads.has(other)) threads.set(other, []);
        threads.get(other).push(message);
        const count = previous.get(key(message)) || 0;
        if (count) previous.set(key(message), count - 1);
        else if (incoming && (other !== target || !dm.open || box.hidden)) unread.set(other, (unread.get(other) || 0) + 1);
      }
      lastMessages = messages;
      dm.hidden=!local();
      syncCompose();
      renderThreads();
    }
    dm.addEventListener('toggle', () => {
      if (dm.open && target !== null) { unread.delete(target); syncCompose(); renderThreads(); }
    });
    function brewingControls(state){
      const box=el('div','fog-brewing-controls');
      refreshTargets=null;
      const name=i=>`${i+1} 号 · ${rosterName(i)}${view.seats[i]?.alive===false?'（已死亡）':''}`;
      const version=`${view.floorId}:${view.roundId}:${view.revision}:${view.selfSeat}:${view.phase}`;
      const choices=lists(state.choices);
      if(dayKey!==version){dayKey=version;dayKind=null;cardTargeting=false;selectedTargets=[];}
      if(view.phase==='vote'&&state.ballot){
        const {nominator,nominee,threshold}=state.ballot;
        box.append(el('p','fog-action-heading',`表决 · ${name(nominee)}`),
          el('p','fog-action-detail',`${name(nominator)}发起提名 · 至少需要 ${threshold} 票`));
      }
      const standings=lists(state.standings).filter(row=>seatIndex(row.nominee)&&Number.isInteger(row.votes))
        .map(row=>`${row.nominee+1} 号 ${row.votes} 票`);
      if(standings.length)box.append(el('p','fog-action-detail','今日计票：'+standings.join('；')));
      const day=choices.filter(c=>c.kind==='nominate'||c.kind==='slay');
      if(dayKind&&!day.some(c=>c.kind===dayKind)){dayKind=null;selectedTargets=[];}
      const repaint=()=>{controls.replaceChildren(brewingControls(view.brewing));};
      if(day.length){
        for(const {kind} of day){
          const mode=button(kind==='nominate'?'提名':'猎手声明',()=>{dayKind=kind;selectedTargets=[];repaint();controls.querySelector('select')?.focus();});
          mode.dataset.action=kind;
          mode.setAttribute('aria-pressed',String(kind===dayKind));box.append(mode);
        }
      }
      const task=state.prompt??day.find(c=>c.kind===dayKind);
      if(task&&(!state.submitted||view.phase==='day')){
        const {kind,count}=task,targets=lists(task.targets).filter(seatIndex);
        const fingerprint=`${version}:${kind}:${count}:${targets.join(',')}`;
        if(targetPrompt!==fingerprint){targetPrompt=fingerprint;selectedTargets=[];}
        const picker=el('section','fog-action-picker');picker.dataset.kind=kind;
        const mode=state.prompt?button('',()=>{cardTargeting=!cardTargeting;refresh();},'fogbell-button fogbell-quiet'):null;
        picker.append(el('p','fog-action-heading',kind==='nominate'?'提名目标':kind==='slay'?'猎手射击目标':task.label||'夜间行动'));
        if(kind==='slay')picker.append(el('p','fog-action-detail','确认后会向全桌公开声明和目标。若你是猎手，本局机会只用一次。'));
        const summary=el('p','fog-action-detail');summary.setAttribute('aria-live','polite');
        const confirm=button(kind==='nominate'?'确认提名':kind==='slay'?'确认射击':'确认行动',()=>{
          const live=view.brewing?.prompt??lists(view.brewing?.choices).find(c=>c.kind===dayKind);
          const now=`${view.floorId}:${view.roundId}:${view.revision}:${view.selfSeat}:${view.phase}:${live?.kind}:${live?.count}:${lists(live?.targets).filter(seatIndex).join(',')}`;
          const picks=selectedTargets.filter(seatIndex);
          if(view.paused||view.phase!=='day'&&view.brewing?.submitted||now!==fingerprint||new Set(picks).size!==count||picks.some(i=>!targets.includes(i)))
            return report('目标或阶段已变化，请重新选择。',true);
          transmit({kind,targets:picks});
        },'fogbell-button fogbell-primary');
        const selects=Array.from({length:count},(_,slot)=>{
          const field=el('select');field.setAttribute('aria-label',`目标 ${slot+1}`);
          const placeholder=el('option',null,count===1?'选择目标':`选择第 ${slot+1} 个目标`);placeholder.value='';field.append(placeholder);
          for(const i of targets){const option=el('option',null,name(i));option.value=String(i);field.append(option);}
          field.addEventListener('change',()=>{selectedTargets[slot]=field.value===''?null:Number(field.value);refresh();});
          return field;
        });
        function refresh(){
          const picked=selectedTargets.filter(seatIndex);
          selects.forEach((field,slot)=>{
            field.value=seatIndex(selectedTargets[slot])?String(selectedTargets[slot]):'';
            for(const item of field.options)item.disabled=item.value!==''&&selectedTargets.some((x,i)=>i!==slot&&x===Number(item.value));
          });
          summary.textContent=picked.length?`已选 ${picked.length}/${count} · ${picked.map(name).join('、')}`:`请选择 ${count} 位目标`;
          confirm.disabled=new Set(picked).size!==count;
          if(mode){
            mode.textContent=cardTargeting?'退出桌面选目标':'在桌面选目标';
            mode.setAttribute('aria-pressed',String(cardTargeting));
          }
          updateCardStates();
        }
        if(mode)picker.append(mode);
        picker.append(...selects,summary,confirm,button(kind==='nominate'||kind==='slay'?'取消选择':'清空选择',()=>{
          selectedTargets=[];
          if(kind==='nominate'||kind==='slay'){dayKind=null;repaint();controls.querySelector('button')?.focus();}
          else{refresh();selects[0]?.focus();}
        },'fogbell-button fogbell-quiet'));
        refreshTargets=refresh;refresh();box.append(picker);
      }
      for(const {kind,label} of choices.filter(c=>['yes','no','pass','endDay'].includes(c.kind))){
        const labels={yes:'投赞成票',no:'不投票',pass:'结束今日提名',endDay:'结束今日提名'};
        box.append(button(label||labels[kind],()=>transmit({kind,targets:[]}),kind==='yes'?'fogbell-button fogbell-primary':'fogbell-button fogbell-quiet'));
      }
      if(view.phase==='day'&&state.nominationStatus==='used')box.append(el('p','fog-action-detail','你今天已发起过提名，仍可参与其他提名的表决。'));
      if(view.phase==='day'&&state.nominationStatus==='passed')box.append(el('p','fog-action-detail','你已结束今日提名，仍可参与其他提名的表决。'));
      if(!task&&!choices.length&&!state.submitted&&local()&&!state.nominationStatus)box.append(el('p','fog-action-detail',
        view.phase==='night'?'此刻没有需要选择目标的技能，等待说书人结算。':view.phase==='vote'?'本轮没有可用投票。':'你当前不能提名，仍可查看讨论。'));
      if(state.submitted)box.append(el('p','fog-action-receipt',lists(state.confirmedTargets).length?'已确认 · '+state.confirmedTargets.map(name).join('、'):'已提交，等待说书人结算。'));
      return box;
    }
    function brewingStart(data,ids){
      const box=el('div','fog-brewing-start');
      const minimum=Math.max(5,lists(view.seats).filter(seat=>occupied(seat)&&!seat.bot).length);
      const select=el('select');select.setAttribute('aria-label','暗流涌动开局人数');
      for(let n=minimum;n<=9;n++){const item=el('option',null,`${n} 人`);item.value=String(n);select.append(item);}
      brewingSeats=Math.max(minimum,brewingSeats);select.value=String(brewingSeats);
      const tip=el('p');tip.setAttribute('role','status');
      const launch=test=>referenceCommand({narration:{mode:'brewing',seats:Number(select.value),test}});
      const start=button('开始对局',()=>launch(false),'fogbell-button fogbell-primary');start.dataset.action='brewing-start';
      const practice=button('AI 测试',()=>launch(true));practice.dataset.action='brewing-test';
      const validate=()=>{
        brewingSeats=Number(select.value);
        let error='';try{globals('FogBrewing').plan(ids,brewingSeats,()=>0.5);}catch(err){error=err.message;}
        tip.textContent=error||`${data.roles.length} 个公开候选 · 空位由电脑补齐。正式联机需两位真人，单人可选 AI 测试。`;
        start.disabled=practice.disabled=!!error;
      };
      select.addEventListener('change',validate);box.append(select,tip,start,practice);validate();return box;
    }
    function update(next) {
      if (closed || !next || !Object.hasOwn(phases, next.phase)) return;
      const changedSeat = next.roundId !== view?.roundId || next.selfSeat !== view?.selfSeat;
      if (changedSeat) {
        target = null; input.value = ''; dm.open = false; status.textContent = '';
        unread.clear(); lastMessages = []; unseenRole = false;
      }
      const nextRole = next.brewing?.role ?? next.role ?? next.myIndex;
      const prevRole = view?.brewing?.role ?? view?.role ?? view?.myIndex;
      if (box.hidden && active(next.phase) && seatIndex(next.selfSeat) && (
        nextRole != null && (changedSeat || nextRole !== prevRole || next.myIndex !== view?.myIndex))) unseenRole = true;
      if(narrationDialog?.open&&(!next.canManage||next.phase!=='waiting'||next.reference!==view?.reference||
        next.revision!==view?.revision||next.roundId!==view?.roundId))narrationDialog.close();
      if(next.phase!==view?.phase && next.phase!=='finished')roster.open=false;
      if(next.revision!==view?.revision||next.roundId!==view?.roundId||next.selfSeat!==view?.selfSeat){
        selectedTargets=[];cardTargeting=false;dayKind=null;
      }
      syncSeatNotes(next);
      view = next;
      if (!managing() || view.phase !== 'waiting') closeEditor();
      const imported=view.reference?globals('HoldLabReference').parse(view.reference):null;
      const data=imported?.script;
      const myCard=data?.roles[view.myIndex];
      const brewing=view.brewing;
      const brewingIds=data&&!view.narration?globals('FogBrewing')?.pool(data):null;
      localButton.hidden=view.phase!=='waiting';
      scriptButton.hidden=(view.phase==='waiting'||!!data&&!view.narration)&&!brewingIds;
      scriptButton.textContent=brewing||brewingIds?'本桌角色表':view.narration?'本局技能与规则':'本桌角色表';
      const [phaseLabel, phasePrompt] = phases[view.phase];
      const phaseText = view.phase==='waiting'?'等待系统说书人开局':active(view.phase) ? `第 ${Number.isInteger(view.round) ? view.round : 1} 日 · ${phaseLabel}` : phaseLabel;
      if (phaseText !== lastPhaseText) { phaseLine.textContent = (brewing?(view.narration.test?'AI 测试 · 暗流涌动 · ':'暗流涌动 · '):view.narration?.test?'AI 测试 · 本地规则 · ':view.narration?'系统主持 · 本地规则 · ':'')+phaseText; lastPhaseText = phaseText; }
      title.textContent = view.phase==='waiting'?'血染钟楼':text(view.config?.script?.title) || '血染钟楼';
      box.dataset.phase=view.phase;
      const publicHistory = lists(view.history).filter(entry => text(entry?.text));
      const latest = publicHistory.at(-1)?.text || (view.phase==='night'&&view.round===1?'首夜无人遇袭。请查看身份，完成行动。':'');
      const announcementText = latest ? `说书人 · ${latest}` : '';
      if (announcement.textContent !== announcementText) announcement.textContent = announcementText;
      announcement.hidden = !latest;
      const eliminated = local() && view.seats[view.selfSeat].alive === false;
      prompt.textContent = view.phase === 'waiting'
        ? '可直接开暗流涌动。想换角色组合，可在「剧本与资料」里创建、随机生成或导入。'
        : text(view.waitReason) || (view.phase === 'finished' && teamName(view.winner)
        ? `${teamName(view.winner)}获胜` : view.paused ? '牌局已暂停，等待桌主继续。'
          : brewing?.prompt?.kind==='ravenkeeper' ? '你的守鸦人能力已触发，请选一人查验。'
          : view.phase==='vote'&&eliminated&&brewing?.choices.length ? '你还有一张遗票，可在本次表决使用。'
          : active(view.phase) && eliminated ? '你已出局，可以讨论和私聊；剩余遗票仍可用于表决。'
            : view.submitted && local() ? (seatIndex(view.confirmedTarget)
              ? '已确认 · '+(view.confirmedTarget+1)+' 号 '+rosterName(view.confirmedTarget)+'，等待本阶段结束。'
              : '已提交，等待本阶段结束。') : phasePrompt);
      own.hidden = !local();
      const description = local() ? role(view.role) : null;
      identity.replaceChildren(...(local() ? [personalIcon(view.role, description?.label),
        el('strong', null, description?.label || (view.phase === 'waiting' ? '已入座 · 等待分配身份' : '我的身份')),
        el('span', null, teamName(view.team)),
        el('small', null, description?.description || '')] : []));
      if(view.narration&&myCard&&description&&local()){
        identity.replaceChildren(personalIcon(view.role,description.label),
          el('strong',null,cardName(myCard)),el('span',null,teamName(view.team)),
          el('small',null,'本局技能 · '+globals('HoldLabNarration').labels[description.ability]),el('p','fogbell-ability',description.description+nightHint(myCard)));
        if(view.phase==='night'&&!eliminated&&!view.paused&&!view.submitted){
          const available=lists(view.choices).some(c=>c.kind==='night'&&seatIndex(c.target));
          const reminder=view.round===1?myCard.firstNightReminder:myCard.otherNightReminder;
          identity.append(el('small',null,available?'请选择目标，或结束夜间行动。':'今夜没有可选目标，可以直接结束行动。'));
          if(reminder)identity.append(el('p','fogbell-ability','剧本提示 · '+reminder));
        }
      }
      if(brewing){
        const ownCard=brewingRole(brewing.role);
        if(local()&&ownCard){
          identity.replaceChildren(el('strong',null,ownCard.name),el('span',null,brewingTeam(brewing.team)),el('p','fogbell-ability',ownCard.ability));
        }
        if(!view.waitReason&&!view.paused){
          if(view.phase==='finished')prompt.textContent=brewingTeam(view.winner)+'获胜';
          else if(brewing.prompt?.kind==='ravenkeeper')prompt.textContent='你的守鸦人能力已触发，请选一人查验。';
          else if(!local())prompt.textContent='正在旁观，私人行动与身份不会公开。';
          else if(eliminated)prompt.textContent=view.phase==='vote'&&brewing.choices.length
            ?'你还有一张遗票，可在本次表决使用。':'你已出局，仍可讨论和私聊。';
          else if(view.phase==='night')prompt.textContent='夜间行动只有本人可见，由说书人裁决。';
          else if(view.phase==='day')prompt.textContent='讨论后可提名。白天结束时，达到门槛的唯一最高票将被处决。';
          else if(view.phase==='vote')prompt.textContent='请投赞成票或弃权，结票前不会公开个人选择。';
        }
      }
      const allies = local() ? lists(view.knownAllies).filter(i => seatIndex(i) && i !== view.selfSeat && occupied(view.seats?.[i])) : [];
      if (allies.length) identity.append(el('small', 'fogbell-allies', `已知同伴：${allies.map(rosterName).join('、')}`));
      clueList.replaceChildren(...(local() ? lists(view.notes).slice(-8).map(note => el('li', null, (note?.round?'第 '+note.round+' 夜 · ':'')+text(note?.text))).filter(li => li.textContent) : []));
      clueList.hidden = clueList.childElementCount === 0;

      const choices = local() && !eliminated && active(view.phase) && !view.paused ? lists(view.choices) : [];
      needsAction = local() && active(view.phase) && !view.paused && (brewing
        ? !!(brewing.prompt && !brewing.submitted || lists(brewing.choices).length)
        : choices.length > 0);
      const nextKey=JSON.stringify([view.floorId,view.roundId,view.revision,view.selfSeat,view.phase,view.paused,
        choices,brewing?.prompt,brewing?.choices,brewing?.submitted,brewing?.nominationStatus,brewing?.confirmedTargets,brewing?.ballot,brewing?.standings,
        lists(view.seats).map(p=>[p?.uid,p?.name,p?.alive])]);
      if(nextKey!==controlKey){
        controlKey=nextKey;
        if(brewing&&active(view.phase)&&!view.paused){
          const stageControls=brewingControls(brewing);
          controls.replaceChildren(...(stageControls.childElementCount?[stageControls]:[]));
        }else{
          controls.replaceChildren(...choices.filter(choice => ['night', 'vote', 'ready'].includes(choice?.kind)).map(choice => {
            const { kind, target: seat } = choice;
            const heading = text(choice.label) || ({ night: '行动', vote: '投票', ready: '准备完成' })[kind];
            const payload = seatIndex(seat) ? { kind, target: seat } : { kind };
            const caption = seatIndex(seat) ? `${heading} · ${seat+1} 号 ${rosterName(seat)}` : heading;
            return button(caption, () => {
              if (!local() || view.paused || !lists(view.choices).some(c => c.kind === kind && c.target === seat)) return;
              transmit(payload);
            });
          }));
        }
        controls.hidden = controls.childElementCount === 0;
      }
      updateThreads();
      updateCards();

      roster.hidden=view.phase!=='finished';
      seats.replaceChildren(...(roster.hidden ? [] : lists(view.seats).slice(0, 9)).map((player, i) => {
        if(!occupied(player))return null;
        const ended = view.roles?.[i];
        const revealed = role(typeof ended === 'string' ? ended : ended?.role ?? ended?.id);
        const suffix = i === view.selfSeat ? '（你）' : player?.bot ? '' : player?.connected === false ? '（离线）' : '';
        const life = view.phase !== 'waiting' && player?.alive === false ? ' · 出局' : '';
        const label = `${i + 1} 号 · ${rosterName(i)}${suffix}${life}`;
        const row = el('li');
        const sourceName=cardName(data?.roles[view.revealedIndices?.[i]]);
        const caption = brewingRole(ended)&&brewing ? `${label} · ${brewingRole(ended).name}` : sourceName&&revealed?label+' · '+sourceName+' · '+teamName(revealed.team):revealed ? `${label} · ${revealed.label}` : label;
        row.append(el('span','fogbell-seat-name',caption));
        return row;
      }).filter(Boolean));
      history.hidden = !publicHistory.length;
      historyRows.replaceChildren(...publicHistory.map(entry => el('li', null, entry.round?'第 '+entry.round+' 日 · '+entry.text:entry.text)));
      const adminButtons = [];
      if(!data&&managing()&&view.phase==='waiting'&&globals('FogBrewing')){
        adminButtons.push(brewingStart({roles:globals('FogBrewing').ids},globals('FogBrewing').ids));
      }
      if(view.narration&&!brewing&&view.phase==='finished'){
        const living=lists(view.seats).filter(p=>occupied(p)&&p.alive);
        const fog=lists(view.roles).filter((key,i)=>view.seats[i]?.alive&&role(key)?.team==='fog').length;
        const reason=view.winner==='light'?'袭击者已出局':fog*2>=living.length?'影盟人数达到守序方人数':'第五日投票结束';
        prompt.textContent=teamName(view.winner)+'获胜 · '+reason;
      }
      if(data&&!view.narration){
        title.textContent='血染钟楼';
        phaseLine.textContent=data.title+' · '+data.roles.length+' 个候选 · '+'等待开局';
        lastPhaseText='';
        announcement.hidden=true;
        const wiki=globals('HoldLabWiki');
        prompt.textContent=
          data.roles.length<5?'系统主持需要至少 5 项角色。':
          brewingIds?'剧本候选池已就绪。选择人数，由暗流涌动系统说书人开局。':'此名单不适用暗流涌动的 22 角色规则。可配置旧版通用技能，或改用本地暗流涌动剧本。';
        const card=myCard;
        own.hidden=!card;
        identity.replaceChildren();
        if(card){
          const page=wiki?.lookup(card.id);
          const name=page&&card.name===card.id?page.name:card.name;
          identity.append(el('strong',null,name),el('span',null,card.team||page?.team||''));
          if(card.id&&card.id!==name)identity.append(el('small','fogbell-role-id',card.id));
          const localAbility=globals('FogKnowledgeData')?.entry(card.id)?.ability;
          identity.append(el('p','fogbell-ability',card.ability||localAbility||'文件未提供技能说明。'));
        }
        if(managing()){
          if(view.phase==='waiting'&&brewingIds){
            adminButtons.push(brewingStart(data,brewingIds));
          }else if(view.phase==='waiting'&&data.roles.length>=5){
            const narrate=button('系统说书人',openNarration,'fogbell-button fogbell-primary');
            narrate.dataset.action='narration';
            const narration=globals('HoldLabNarration');
            const minimum=Math.max(5,lists(view.seats).filter(seat=>occupied(seat)&&!seat.bot).length);
            const inferred=narration.autoPlan(data,minimum);
            const plan=inferred&&{...inferred,test:false};
            if(plan&&narration.compile(data,plan,view.config.script).ok){
              adminButtons.push(button('开始对局',()=>referenceCommand({narration:{test:false}}),'fogbell-button fogbell-primary'));
              narrate.className='fogbell-button';
            }
            adminButtons.push(narrate);
          }
          adminButtons.push(button('移除本桌剧本',()=>referenceCommand({reference:null})));
        }
      }
      if(managing()&&view.narration&&view.phase==='finished'){
        adminButtons.push(button('再开一局',()=>referenceCommand({narration:view.narration}),'fogbell-button fogbell-primary'));
      }
      if (managing() && active(view.phase)) {
        if(view.narration?.test){
          const step=button('AI 代打并快进',()=>referenceCommand({stepTest:true}),'fogbell-button fogbell-primary');
          step.disabled=view.paused;
          step.dataset.action='step-test';
          adminButtons.push(step);
        }
        adminButtons.push(button(view.paused ? '继续' : '暂停', () => {
          if (managing() && active(view.phase)) control(onPause, { kind: 'pause', paused: !view.paused }, !view.paused);
        }));
      }
      if (managing() && view.phase !== 'waiting' && typeof onEnd === 'function') {
        adminButtons.push(button('返回等待', () => {
          if (managing() && view.phase !== 'waiting') control(onEnd, { kind: 'end' });
        }));
      }
      admin.replaceChildren(...adminButtons);
      admin.hidden = !adminButtons.length;
      updateClock();
    }
    function dismiss() {
      closeSeatNotes();
      if(narrationDialog?.open)narrationDialog.close();
      closeReader();library?.close();closeEditor(); if (scriptHost.open) scriptHost.close();
      if (panelHost) setPanel(false);
      target = null; input.value = ''; dm.open = false; syncCompose(); renderThreads();
    }
    function destroy() {
      if (closed) return;
      closed = true;
      win.removeEventListener('fog-whisper', onWhisper);
      win.removeEventListener('pointerdown', onNoteOutside);
      seatNotes.clear();
      toggle.removeEventListener('click', onPanelClick);
      toggle.removeAttribute('aria-controls');
      unread.clear(); unseenRole = needsAction = false;
      setPanel(false);
      win.clearInterval(tick);
      if(cardFrame!==null)win.cancelAnimationFrame(cardFrame);
      cards.clear();
      dismiss();library?.destroy();brewingEditor?.destroy();view=null;
      peerButtons.clear();
      if (panelHost) {
        panelHost.replaceChildren();
        panelHost.classList.toggle('fogbell-panel-host', false);
      }
      root.replaceChildren(); root.hidden = true;
    }
    onPanelChange?.(false);
    return { update, openWhisper, openEditor, openLibrary, openNarration, show:()=>setPanel(true), dismiss, destroy, close: destroy };
  }
  return { mount, allowedWhispers };
});
