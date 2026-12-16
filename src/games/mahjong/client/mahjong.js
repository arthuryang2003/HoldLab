import {createYakuGuide} from './yaku.js';
import { makeScene } from './seated.js';
import { makeImmersiveScene } from './immersive.js';
import {relativeSeat} from './tileLayout.js';
import { createPortrait } from './portrait.js';
import { winds, tileName, tileArt, meldTiles as groupTiles } from './mahjongTable3d.js';
import {createCeremony,roundLabel,matchLabel} from './ceremony.js';
import {markDoraElement,publicDoraTargets} from './doraHighlights.js';
const labels={chi:'吃',pon:'碰',kan:'杠',ron:'胡 · 荣和',tsumo:'胡 · 自摸',riichi:'立直',skip:'跳过',abort:'九种九牌流局'};
const byId=id=>document.getElementById(id);
const btn=(text,cb)=>{const b=document.createElement('button'); b.type='button'; b.className='btn small champagne'; b.textContent=text; b.onclick=cb; return b;};

function drawMiniTile(code,game) {
  const node=document.createElement('span');node.className='mj-mini';node.setAttribute('role','img');
  if(!code){node.classList.add('covered');node.setAttribute('aria-label','盖牌');return node;}
  const art=tileArt(code,game),copy=document.createElement('canvas');
  copy.width=art.width;copy.height=art.height;copy.getContext('2d').drawImage(art,0,0);
  node.dataset.tile=code;node.title=tileName(code,game);node.setAttribute('aria-label',node.title);node.append(copy);
  return node;
}
function drawCombination(meld,miniTile) {
  const group=document.createElement('span');group.className='mj-group';
  const codes=groupTiles(meld);
  const called=meld.search(/[+=-]/)-2;
  group.append(...codes.map((code,i)=>{
    const tile=miniTile(called<0&&codes.length===4&&(i===0||i===3)?null:code);
    if(i===called)tile.classList.add('called');
    return tile;
  }));
  return group;
}

export const trayTileRatio = rows => rows>1 ? .58 : .70;
const trayGroupUnits = group => group.codes.length+(group.side ? .42 : 0)+.2;
// Keep each meld in one row. Split a wide public rack only at the boundary
// between groups, minimizing the widest of the two rows.
export function exposedTrayRows(handCount, groups) {
  const units=groups.map(trayGroupUnits);
  const total=units.reduce((sum,n)=>sum+n,0);
  if(groups.length<2||(total<=12&&handCount+total*trayTileRatio(1)<=15.2))return [groups];
  let split=1,left=0,lowest=Infinity;
  for(let i=1;i<groups.length;i++){
    left+=units[i-1];const width=Math.max(left,total-left);
    if(width<lowest){lowest=width;split=i;}
  }
  return [groups.slice(0,split),groups.slice(split)];
}

export function mountMahjong(send, settings, {direct,clubScene}={}) {
  const mount=byId('mj-stage'), status=byId('mj-status'), seats=byId('mj-seats'), round=byId('mj-round');
  const choices=byId('mj-choices'), hand=byId('mj-hand'), selfExposed=byId('mj-self-exposed');
  const handTray=hand.closest('.mj-hand-tray');
  const portraits=[];
  const context=document.createElement('div');context.className='mj-context';choices.before(context);
  const matchButton=byId('mj-panel-toggle'), matchPanel=byId('mj-match-panel');
  const desk=byId('mj-desk'), pause=byId('mj-pause'), root=byId('mahjong-floor');
  // Use the actual render decision, including resize and overlong score values.
  // Until the center is legible, the normal nameplate always has the score.
  const syncCenterDisplay=()=>{
    root.classList.toggle('mj-center-scores',directScene===true&&view?.game!=='shanghai'&&mount.dataset.centerScoresVisible==='true');
    const windsOnCenter=mount.dataset.centerWinds?.split(',').length===4;
    root.classList.toggle('mj-center-winds',directScene===true&&windsOnCenter);
  };
  const centerObserver=new MutationObserver(syncCenterDisplay);
  centerObserver.observe(mount,{attributes:true,attributeFilter:['data-center-scores-visible','data-center-winds']});
  const nameOf=code=>tileName(code,view?.game);
  const miniTile=code=>drawMiniTile(code,view?.game);
  const combination=meld=>drawCombination(meld,miniTile);
  function showMatch(open, focus=false){
    matchPanel.hidden=!open;matchButton.setAttribute('aria-expanded',String(open));
    if(focus)matchButton.focus();
  }
  matchButton.onclick=()=>showMatch(matchPanel.hidden);desk.onclick=settings;
  const clockEl=document.createElement('output');clockEl.className='mj-clock';clockEl.hidden=true;
  clockEl.setAttribute('aria-label','思考时间');
  const clockNumber=document.createElement('strong'), clockReserve=document.createElement('small');
  const flowerFeedback=document.createElement('output');
  flowerFeedback.className='mj-flower-feedback';
  flowerFeedback.setAttribute('aria-live','polite');flowerFeedback.setAttribute('aria-atomic','true');
  clockEl.append(clockNumber,clockReserve);context.append(status,flowerFeedback,clockEl);
  const guide=createYakuGuide(root);
  byId('mj-yaku').onclick=()=>{if(view?.game!=='shanghai')guide.open(view?.config);};
  const ceremony=createCeremony(root,miniTile,combination);
  const preview=document.createElement('div');preview.className='mj-wait-preview';preview.setAttribute('role','status');handTray.before(preview);
  function previewWaits(s,index){
    if(s!==view)return;
    preview.replaceChildren();
    if(!riichi||pending)return;
    // Keep the committed selection visible while the pointer moves across tiles.
    const tileIndex=selectedIndex??index;
    if(tileIndex==null)return;
    const waits=s.choices.find(c=>c.action==='riichi'&&c.index===tileIndex)?.waits;
    if(waits?.length)preview.append('打'+nameOf(s.hand[tileIndex])+'　听',...waits.map(miniTile));
  }
  const actions=document.createElement('div');actions.className='mj-actions';
  choices.replaceChildren(actions);
  let view, received=0, riichi=false, scene, directScene, sceneFailed=false, pending=null, choosingChi=false, selectedIndex=null;
  let highlighted, flowerTimer;
  root.classList.toggle('mj-immersive',!(direct??root.classList.contains('direct-table')));
  function showNewFlowers(before, after) {
    if(!before||after.game!=='shanghai'||after.selfSeat<0||before.selfSeat!==after.selfSeat)return;
    const existing=before.roundId===after.roundId ? before.seats[before.selfSeat]?.flowers??[] : [];
    const newFlowers=(after.seats[after.selfSeat]?.flowers??[]).filter(code=>!existing.includes(code));
    if(!newFlowers.length)return;
    clearTimeout(flowerTimer);
    flowerFeedback.textContent='补花：'+newFlowers.map(nameOf).join('、');
    flowerTimer=setTimeout(()=>{flowerFeedback.textContent='';},2800);
  }
  function paintClock(){
    const clock=view?.clock;clockEl.hidden=!clock;
    if(!clock)return;
    const elapsed=view.paused?0:performance.now()-received;
    const base=Math.max(0,clock.baseMs-elapsed),reserve=Math.max(0,clock.reserveMs-Math.max(0,elapsed-clock.baseMs));
    const main=base>0?base:reserve;
    clockNumber.textContent=String(Math.ceil(main/1000));
    clockReserve.hidden=base>0&&!reserve;
    clockReserve.textContent=base>0?'+'+Math.ceil(reserve/1000):'储备';
    clockEl.classList.toggle('urgent',base+reserve<=5000);
  }
  const ticker=setInterval(paintClock,125);
  const sameChoice=(choice,action,{index,meld})=>choice.action===action&&choice.index===index&&choice.meld===meld;
  function submit(s,action,extra={}) {
    if(s!==view||pending)return;
    pending={action,extra,paused:s.paused,choice:s.choices.some(c=>sameChoice(c,action,extra))};
    if(send({roundId:s.roundId,revision:s.revision,action,...extra})===false){pending=null;return;}
    selectedIndex=null;
    if(pending)paint();
  }
  function selectedStatus(s,index){
    const action=riichi?'确认'+(s.game==='shanghai'?'敲牌':'立直'):'出牌';
    return `已选 ${nameOf(s.hand[index])} · 再点同一张${action}`;
  }
  function discard(s,index) {
    const action=riichi?'riichi':'discard';
    if(s!==view||pending||!s.choices.some(c=>sameChoice(c,action,{index})))return;
    if(selectedIndex===index){submit(s,action,{index});return;}
    selectedIndex=index;highlight(s.hand[index]);previewWaits(s,index);
    for(const [i,b] of [...hand.children].entries()){
      b.classList.toggle('selected',i===index);
      b.classList.toggle('select-hop',i===index);
      b.setAttribute('aria-pressed',String(i===index));
      if(i===index)b.addEventListener('animationend',()=>b.classList.remove('select-hop'),{once:true});
    }
    context.classList.add("important");
    status.textContent=selectedStatus(s,index);
    if(s.waits?.length)status.textContent+=` · 听牌：等 ${s.waits.map(nameOf).join('、')}`;
  }
  // A refused resume arrives as a floor notice without a new table view.
  const toast=byId('toast');
  const notices=toast&&new MutationObserver(()=>{
    if(pending?.action==='resume'&&toast.textContent==='请先让暂离的玩家回到原座，再继续本局。'){
      pending=null;paint();
    }
  });
  notices?.observe(toast,{childList:true});
  function highlight(code){highlighted=code;scene?.highlight(code);}
  function updateScene() {
    const nextDirect=direct??root.classList.contains('direct-table');
    if(nextDirect===directScene)return;
    scene?.close();scene=null;sceneFailed=false;directScene=nextDirect;
    root.classList.toggle('mj-immersive',!directScene);
    try {scene=directScene ? makeScene(mount) : makeImmersiveScene(mount,{clubScene});}
    catch(error){
      console.error('Mahjong rendering failed',error);
      scene?.close();scene=null;mount.replaceChildren();sceneFailed=true;
    }
  }
  function paintSelfExposed(s,targets) {
    const own=directScene||s.selfSeat<0?null:s.seats[s.selfSeat];
    const groups=(own?.melds||[]).map(meld=>({meld,codes:groupTiles(meld),side:/[+=-]/.test(meld)}));
    const flowers=s.game==='shanghai'?own?.flowers||[]:[];
    for(let i=0;i<flowers.length;i+=4)groups.push({codes:flowers.slice(i,i+4)});
    root.classList.toggle('mj-has-exposed',groups.length>0);
    if(!groups.length){
      root.classList.remove('mj-exposed-two-rows');root.style.removeProperty('--mj-tray-units');
      root.style.removeProperty('--mj-exposed-ratio');selfExposed.replaceChildren();return;
    }
    const rows=exposedTrayRows(s.hand.length,groups), ratio=trayTileRatio(rows.length);
    const rowUnits=row=>row.reduce((sum,g)=>sum+trayGroupUnits(g),0);
    const total=Math.max(1,s.hand.length+Math.max(...rows.map(rowUnits))*ratio);
    root.classList.toggle('mj-exposed-two-rows',rows.length>1);
    root.style.setProperty('--mj-tray-units',String(total));
    root.style.setProperty('--mj-exposed-ratio',String(ratio));
    selfExposed.replaceChildren(...rows.map(row=>{
      const lane=document.createElement('div');lane.className='mj-exposed-row';
      lane.append(...row.map(group=>{
        if(group.meld){
          const node=combination(group.meld);node.dataset.meld=group.meld;
          for(const piece of node.querySelectorAll('[data-tile]'))markDoraElement(piece,piece.dataset.tile,targets);
          return node;
        }
        const node=document.createElement('span');node.className='mj-group mj-exposed-flowers';
        node.setAttribute('role','group');node.setAttribute('aria-label','花牌');
        node.append(...group.codes.map(miniTile));return node;
      }));
      return lane;
    }));
  }
  function paint() {
    const s=view;
    const sh=s.game==='shanghai', qiao=s.config.variant==='qiao';
    const declaration=sh?'敲牌':'立直';
    const waitingToResume=s.paused ? s.waitReason : null;
    const doraTargets=publicDoraTargets(s);
    round.classList.toggle('mj-public-dora',!sh);
    byId('mj-yaku').hidden=sh;
    const title=document.createElement('strong');title.textContent=sh?matchLabel(s.config):roundLabel(s.handNumber)+` · ${s.honba||0}本场`;

    const sub=document.createElement('span');
    if(sh){
      const flowers=s.seats[s.selfSeat]?.flowers||[];
      sub.textContent='补花 '+flowers.length+' 张 · '+(qiao?'先敲后胡':'限大牌')
        +(s.huang>0?' · 黄翻 '+s.huang+' 番':'');
      round.replaceChildren(title,sub);
    }else{
      const dora=document.createElement('div');dora.className='mj-dora';
      dora.setAttribute('aria-label','宝牌指示牌');
      dora.append(...Array.from({length:5},(_,i)=>miniTile(s.dora[i])));
      sub.textContent='宝牌指示 · 供托 '+s.riichiSticks;
      round.replaceChildren(title,dora,sub);
    }
    paintClock();
    seats.replaceChildren(...s.seats.flatMap((seat,i)=>{
      if((sh||!directScene)&&!seat.uid&&!seat.bot)return [];
      const d=document.createElement('div');d.className='mj-seat'+(s.turn===i&&!s.paused?' current':'');
      d.dataset.side=relativeSeat(i,s.selfSeat);d.dataset.seat=i;
      if(seat.uid)d.dataset.voiceUid=seat.uid;
      const w=document.createElement('b');w.textContent=winds[seat.wind??i];
      const score=document.createElement('small');
      score.textContent=(s.ranking?.[i]?`第 ${s.ranking[i]} 名 · `:'')+seat.points.toLocaleString('zh-CN')+(sh?' 分':'');
      const name=document.createElement('span');
      const nickname=seat.bot&&/^AI · [东南西北]$/.test(seat.name)?'电脑':seat.name;
      name.textContent=nickname+(i===s.selfSeat?' · 我':'')+(seat.riichi?' · '+declaration:'');name.title=name.textContent;
      if(directScene){
        const id=seat.avatar||['bear','fox','rabbit','shiba'][i];
        if(!portraits[i]||portraits[i].dataset.id!==id){
          portraits[i]=createPortrait(id);portraits[i].dataset.id=id;
        }
        d.append(portraits[i]);
      }
      // On a club floor, the room draws the seat names and scores; keep this
      // list only for screen readers and the shared voice indicator contract.
      d.append(w,name,score);
      return d;
    }));
    const ready=s.choices.some(c=>c.action==='riichi'), play=s.choices.some(c=>c.action==='discard');
    const result=s.result.map(r=>r.winner==null?(r.name==='荒牌平局'?'荒牌流局':r.name):
      `${s.seats[r.winner]?.name||'玩家'} ${r.from==null?'自摸':sh?'胡牌':'荣和'} · ${r.defen} ${sh?'分':'点'}`
      +(!sh&&r.fanshu?` · ${r.fanshu} 番`:'')+(!sh&&r.fu?` ${r.fu} 符`:'')
      +(r.yaku?.length?' · '+r.yaku.join(' / '):'')).join('；');
    status.textContent=s.paused?(waitingToResume ? `本局已暂停 · ${waitingToResume}` : directScene?'本局已暂停':'本局已暂停 · 可离座调节设置'):s.phase==='waiting'?(sh?'上海麻将 · ':'四人立直麻将 · ')+matchLabel(s.config):s.phase==='finished'?matchLabel(s.config)+'结束 · 查看最终排名':s.settling?result:choosingChi?'选择一种吃牌组合':riichi?'选择一张可用于'+declaration+'的手牌':play?'轮到你 · 点一下选牌，再点同一张出牌':s.choices.length?'选择响应，或点击「跳过」':s.selfSeat<0?'旁观中':`${s.seats[s.turn]?.name||'—'} 行动中`;
    if(selectedIndex!=null&&!s.paused&&s.hand[selectedIndex])status.textContent=selectedStatus(s,selectedIndex);
    if(s.waits?.length)status.textContent+=` · 听牌：等 ${s.waits.map(nameOf).join('、')}`;
    ceremony.render(s,title.textContent);
    if(sceneFailed)status.textContent+=' · 3D 桌面不可用';
    const other=s.choices.filter(c=>!['discard','riichi','chi'].includes(c.action));
    const chi=s.choices.filter(c=>c.action==='chi');
    const actionButton=(text,type,go)=>{const b=btn(text,go);b.dataset.action=type;return b;};
    if(choosingChi&&chi.length){
      actions.replaceChildren(...chi.map(c=>{
        const button=actionButton('','chi',()=>submit(s,'chi',{meld:c.meld}));
        button.setAttribute('aria-label','吃 '+groupTiles(c.meld).map(nameOf).join(' '));
        button.append(combination(c.meld));return button;
      }),actionButton('返回','skip',()=>{choosingChi=false;paint();}));
    }else{
      actions.replaceChildren(...other.map(c=>actionButton((sh&&c.action==='ron'?'胡牌':sh&&c.action==='tsumo'?'自摸':labels[c.action])+(c.meld&&other.filter(o=>o.action===c.action).length>1?' '+groupTiles(c.meld).map(nameOf).join(' '):''),c.action,()=>submit(s,c.action,c.meld?{meld:c.meld}:{}))));
      if(chi.length)actions.prepend(actionButton('吃','chi',()=>{choosingChi=true;paint();}));
    }
    if(ready) actions.append(actionButton(riichi?'取消'+declaration:declaration,'riichi',()=>{riichi=!riichi;selectedIndex=null;paint();}));
    if(s.phase!=='playing'&&s.canStart){
      const start=btn(s.phase==='finished'?'再打一局':'开始牌局',()=>submit(s,'start'));
      start.disabled=s.seats.filter(p=>p.uid).length+s.config.ai<4;actions.append(start);
    }
    desk.hidden=!s.canManage;
    pause.hidden=!s.canManage||s.phase!=='playing';pause.disabled=!!pending||Boolean(waitingToResume);
    pause.title=waitingToResume||'';
    pause.textContent=s.paused?'继续本局':'暂停本局';pause.onclick=()=>submit(s,s.paused?'resume':'pause');
    const heading=document.createElement('strong');heading.textContent=title.textContent;
    const info=document.createElement('p');info.textContent=matchLabel(s.config)+' · '+s.config.startPoints+' 点起始 · '+s.config.targetPoints+' 点目标 · '+(s.config.red?'赤 3':'无赤')+' · '+(s.config.open?'食断':'无食断')+' · '+`余 ${s.remaining} 张 · 供托 ${s.riichiSticks||0} · 宝牌指示 ${s.dora.map(nameOf).join('、')}`;
    if(sh)info.textContent=matchLabel(s.config)+' · 余 '+s.remaining+' 张'
      +(s.huang>0?' · 黄翻 '+s.huang+' 番':'')+'。'
      +(qiao?'春夏秋冬、梅兰竹菊补花；中发白正常使用。普通胡牌须先敲，敲后锁手。点炮胡至少一花。':'春夏秋冬、梅兰竹菊补花；中发白正常使用，无需敲牌。清一色、混一色、碰碰胡等大牌才能胡。');
    const scores=document.createElement('ul');
    s.seats.forEach(p=>{
      if(sh&&!p.uid&&!p.bot)return;
      const row=document.createElement('li');row.textContent=`${winds[p.wind]} · ${p.name}：${p.points.toLocaleString('zh-CN')} ${sh?'分':'点'}`+(sh?' · 补花 '+(p.flowers?.map(nameOf).join('、')||'无'):'');scores.append(row);
    });
    const summary=document.createElement('p');summary.textContent=result||'暂无结算';
    matchPanel.replaceChildren(heading,info,scores,summary);
    if(pending) for(const button of actions.children)button.disabled=true;

    context.classList.toggle('has-actions',!!actions.childElementCount);
    context.classList.toggle('important',!!(play||riichi||s.waits?.length||selectedIndex!=null));

    paintSelfExposed(s,doraTargets);
    hand.classList.toggle('declaring',riichi);previewWaits(s,selectedIndex);
    hand.replaceChildren(...s.hand.map((p,i)=>{
      const b=btn(nameOf(p),()=>discard(s,i));
      b.className=(p[1]==='0'?'red ':'')+(s.drawn&&i===s.hand.length-1?'drawn':'');
      b.classList.toggle('selected',i===selectedIndex);b.setAttribute('aria-pressed',String(i===selectedIndex));
      b.disabled=!!pending||!s.choices.some(c=>sameChoice(c,riichi?'riichi':'discard',{index:i})); b.title=nameOf(p); b.setAttribute('aria-label',nameOf(p));
      b.dataset.tile=p;markDoraElement(b,p,doraTargets);
      b.onpointerenter=b.onfocus=()=>{
        if(s!==view||!b.isConnected)return;
        highlight(p);
        if(!b.disabled)previewWaits(s,i);
      };
      b.onpointerleave=b.onblur=()=>{
        if(s!==view||!b.isConnected)return;
        highlight(s.hand[selectedIndex]);
        previewWaits(s,selectedIndex);
      };
      const art=tileArt(p,s.game), tile=document.createElement('canvas'); tile.width=art.width;tile.height=art.height;tile.getContext('2d').drawImage(art,0,0); b.replaceChildren(tile);return b;
    }));
  }
  return {
    update(s) {
      ceremony.signal(view,s);
      const newWindow=view?.roundId!==s.roundId||view?.revision!==s.revision||view?.selfSeat!==s.selfSeat;
      if(newWindow||s.paused||!s.choices.some(c=>c.action==='riichi'))riichi=false;
      if(newWindow||s.paused||!s.choices.some(c=>sameChoice(c,riichi?'riichi':'discard',{index:selectedIndex})))selectedIndex=null;
      if(newWindow||s.paused||!s.choices.some(c=>c.action==='chi'))choosingChi=false;
      if(pending){
        const actionUnavailable=pending.choice
          ? !s.choices.some(c=>sameChoice(c,pending.action,pending.extra))
          : pending.action==='start' ? !s.canStart : !s.canManage||s.phase!=='playing';
        if(newWindow||pending.paused!==s.paused||actionUnavailable||(pending.action==='resume'&&s.waitReason))pending=null;
      }
      highlighted=s.hand[selectedIndex];
      const previous=view;
      view=s;received=performance.now();updateScene();paint();scene?.render?.(s);scene?.highlight(highlighted);
      syncCenterDisplay();showNewFlowers(previous,s);
    },
    // The shared app owns WALK_STATE and updates the original renderer directly.
    updateWalk(){},
    getClubPresentation(){return scene?.presentation?.()??null;},
    getCenterState(){return scene?.centerState?.()??null;},
    dismiss(){if(ceremony.dialog.open)ceremony.close();else if(!matchPanel.hidden)showMatch(false,true);},
    close() {
      showMatch(false);matchPanel.replaceChildren();
      desk.hidden=pause.hidden=true;
      matchButton.onclick=desk.onclick=pause.onclick=null;
      guide.dispose();byId('mj-yaku').onclick=null;
      root.classList.remove('mj-immersive','mj-center-scores','mj-center-winds','mj-has-exposed','mj-exposed-two-rows');
      root.style.removeProperty('--mj-tray-units');root.style.removeProperty('--mj-exposed-ratio');
      clearInterval(ticker);clearTimeout(flowerTimer);centerObserver.disconnect();notices?.disconnect();scene?.close();ceremony.dispose();preview.remove();hand.classList.remove('declaring');
      context.before(status);context.remove();
      round.classList.remove('mj-public-dora');
      for(const node of [hand,selfExposed,seats,choices,round])node.replaceChildren();
      status.textContent='正在加载牌桌…';
    }
  };
}
