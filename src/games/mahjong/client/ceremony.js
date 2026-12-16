import {createPortrait} from './portrait.js';
import {winds} from './tileArt.js';
import {makeMahjongTimeline,presentationHandKey,publicWinnerTiles} from './presentation.js';
import {markDoraElement,winnerDoraTargets} from './doraHighlights.js';

export const roundLabel = n => ('东南西北'[Math.floor((n-1)/4)]||'东')+('一二三四'[(n-1)%4]||'一')+'局';
export const matchLabel = config => config?.variant?(config.variant==='qiao'?'敲麻':'清混碰'):({single:'一局战',south:'半庄战',east:'东风战'}[config?.length]||'东风战');
const names={chi:'吃',pon:'碰',kan:'杠',riichi:'立直',ron:'荣和',tsumo:'自摸',draw:'流局'};
const format = n => n.toLocaleString('zh-CN');
const node=(tag,cls,text)=>{
  const el=document.createElement(tag);el.className=cls;
  if(text!=null)el.textContent=text;
  return el;
};
const sound = action => window.HoldLabAudio?.playMahjong?.(action);
const localYaku = name => ({
  '門前清自摸和':'门前清自摸和','断幺九':'断幺九','一盃口':'一杯口','二盃口':'二杯口','三色同順':'三色同顺',
  '一気通貫':'一气通贯','七対子':'七对子','対々和':'对对和','三暗刻':'三暗刻','嶺上開花':'岭上开花',
  '槍槓':'抢杠','裏ドラ':'里宝牌','ドラ':'宝牌','赤ドラ':'赤宝牌','ダブル立直':'双立直',
  '海底摸月':'海底摸月','河底撈魚':'河底捞鱼','混一色':'混一色','清一色':'清一色','大三元':'大三元',
  '九種九牌':'九种九牌','荒牌平局':'荒牌流局','四風連打':'四风连打','四家立直':'四家立直','四槓散了':'四杠散了'
}[name]||name?.replaceAll('東','东').replaceAll('發','发').replaceAll('風','风').replaceAll('萬','万').replaceAll('國','国').replaceAll('槓','杠').replaceAll('雙','双'));
function limitText(r) {
  if(r.yakuman)return (r.yakuman>1?r.yakuman+' 倍':'')+'役满';
  if(r.fanshu>=13)return '累计役满';
  if(r.fanshu>=11)return '三倍满';
  if(r.fanshu>=8)return '倍满';
  if(r.fanshu>=6)return '跳满';
  if(r.fanshu>=5||r.fu*2**(r.fanshu+2)>=2000)return '满贯';
  return '';
}
export function createCeremony(root, miniTile, combination){
  const dialog=node('dialog','club-panel');dialog.id='mj-settlement';
  dialog.setAttribute('aria-labelledby','mj-settlement-title');
  const flash=node('div','mj-declare');flash.setAttribute('role','status');
  root.append(dialog,flash);
  const timeline=makeMahjongTimeline();
  let pageTimer,flashTimer,settleTimer,scoreFrame,lastKey,lastCue,current,scorePlayed=false,live=false;
  const close=()=>{cancelAnimationFrame(scoreFrame);clearTimeout(pageTimer);clearTimeout(settleTimer);if(dialog.open)dialog.close();};
  const button=(label,fn,cls='')=>{
    const b=node('button','btn small '+cls,label);b.type='button';b.onclick=fn;return b;
  };
  function signal(prev,s){
    timeline.update(s);
    const same=prev&&presentationHandKey(prev)===presentationHandKey(s);
    live=!!same&&!s.reconnected&&s.revision>prev.revision;
    if(!same||s.reconnected){clearTimeout(flashTimer);flash.replaceChildren();lastCue=null;return;}
    const cue=s.cue;
    if(!cue){
      if(live&&s.lastDiscard&&(s.lastDiscard.seat!==prev.lastDiscard?.seat||s.lastDiscard.slot!==prev.lastDiscard?.slot))sound('discard');
      return;
    }
    if(lastCue===cue.id||prev.cue?.id===cue.id)return;
    lastCue=cue.id;sound(cue.action);
    clearTimeout(flashTimer);flash.replaceChildren();
    if(s.settling||cue.seat<0)return;
    const p=s.seats[cue.seat],strip=node('div','mj-strike');
    strip.dataset.kind=cue.action;
    strip.append(createPortrait(p.avatar),node('span','',winds[p.wind]+' · '+p.name),node('b','',s.game==='shanghai'&&cue.action==='riichi'?'敲牌':names[cue.action]));
    flash.dataset.side=(cue.seat-Math.max(0,s.selfSeat)+4)%4;
    flash.append(strip);
    flashTimer=setTimeout(()=>flash.replaceChildren(),cue.action==='riichi'?1450:980);
  }
  function winner(s,r){
    const shanghai=s.game==='shanghai', p=s.seats[r.winner],wrap=node('div','mj-win');
    const head=node('div','mj-win-heading'),info=node('div','mj-winner-id');
    info.append(node('strong','',p.name),node('span','',winds[p.wind]+'家'+(r.from!=null?'　·　'+s.seats[r.from].name+(shanghai?' 点炮':' 放铳'):'')));
    const total=node('div','mj-win-total');
    total.append(node('span','',shanghai||r.yakuman?'':limitText(r)),node('strong','',format(r.defen)),node('small','',shanghai?'分':'点'));
    head.append(createPortrait(p.avatar),info,node('b','mj-win-type',r.from==null?'自摸':s.game==='shanghai'?'胡牌':'荣和'),total);
    const tiles=node('div','mj-win-hand');
    tiles.setAttribute('aria-label','和牌牌型');
    const winningTiles=publicWinnerTiles(r), dora=winnerDoraTargets(s,r);
    const describedTile=code=>markDoraElement(miniTile(code),code,dora);
    tiles.append(...winningTiles.filter(t=>!t.winning).map(t=>describedTile(t.code)));
    if(shanghai&&r.yaku?.includes('八花齐')&&!r.hand?.length){
      tiles.setAttribute('aria-label','八花齐');
      tiles.append(...(p.flowers||[]).map(miniTile));
    }
    const final=winningTiles.find(t=>t.winning);
    if(final){const win=describedTile(final.code);win.classList.add('winning');win.title='和牌 · '+win.title;tiles.append(win);}
    for(const meld of r.melds||[]){
      const group=combination(meld);
      for(const piece of group.querySelectorAll('[data-tile]'))markDoraElement(piece,piece.dataset.tile,dora);
      tiles.append(group);
    }
    const lower=node('div','mj-win-details'),yaku=node('div','mj-yaku'),meta=node('div','mj-fan');
    const details=r.yakuDetails||r.yaku?.map(name=>({name}))||[];
    for(const item of details){
      const line=node('div','');
      line.append(node('span','',localYaku(item.name)),node('b','',s.game==='shanghai'?item.fan:typeof item.fan==='number'?item.fan+' 番':item.fan==='**'?'双倍役满':item.fan?'役满':''));
      yaku.append(line);
    }
    meta.append(node('strong','',s.game==='shanghai'?'每份 '+r.unit+' 分':r.yakuman?limitText(r):[r.fanshu?r.fanshu+' 番':'',r.fu?r.fu+' 符':''].filter(Boolean).join('　')));
    for(const [label,codes] of [['宝牌指示',s.dora],['里宝指示',r.ura]]){
      if(!codes?.length)continue;
      const row=node('div','mj-indicator',label);
      row.append(...Array.from({length:5},(_,i)=>miniTile(codes[i])));meta.append(row);
    }
    lower.append(yaku,meta);wrap.append(head,tiles,lower);return wrap;
  }
  function scoreBoard(s,final){
    const board=node('div',final?'mj-ranking':'mj-transfers');
    const deltas=s.seats.map((_,i)=>s.result.reduce((t,r)=>t+(r.delta?.[i]||0),0));
    const ready=s.result.at(-1)?.tenpai;
    const values=[];
    const order=[0,1,2,3];if(final)order.sort((a,b)=>s.ranking[a]-s.ranking[b]);
    for(const i of order){
      const p=s.seats[i],delta=deltas[i],row=node('div','mj-account');
      row.dataset.side=(i-Math.max(s.selfSeat,0)+4)%4;row.dataset.delta=Math.sign(delta);
      if(final)row.append(node('b','mj-place',String(s.ranking[i])));
      const who=node('div','mj-account-who');
      who.append(node('span','',p.name+(s.selfSeat===i?' · 我':'')),node('small','',final?(s.game==='shanghai'?'最终分数':'最终点数'):winds[p.wind]+'家'+(ready?(ready.includes(i)?' · 听牌':' · 未听'):'')));
      row.append(createPortrait(p.avatar),who);
      const points=node('div','mj-account-value');
      if(!final)points.append(node('b','',(delta>0?'+':'')+format(delta)));
      const digits=node('strong','',format(p.points));
      if(!final&&delta)values.push({digits,end:p.points,delta});
      points.append(digits);
      row.append(points);board.append(row);
    }
    if(!final)board.append(node('strong','mj-transfer-center',s.result.at(-1)?.winner!=null?'点数结算':localYaku(s.result.at(-1)?.name)||'流局'));
    if(current?.animateScores&&!scorePlayed&&values.length&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      const start=performance.now();
      const tick=now=>{
        const t=Math.max(0,Math.min(1,(now-start)/850));
        for(const {digits,end,delta} of values)digits.textContent=format(end-Math.round(delta*(1-t)**3/(s.game==='shanghai'?1:100))*(s.game==='shanghai'?1:100));
        if(t<1)scoreFrame=requestAnimationFrame(tick);
      };
      tick(start);
    }
    return board;
  }
  function showPage(index,auto=false){
    clearTimeout(pageTimer);cancelAnimationFrame(scoreFrame);
    const {s,title}=current,final=s.phase==='finished',wins=s.result.filter(r=>r.winner!=null);
    const win=wins[index],head=node('header','mj-result-header'),footer=node('footer','mj-result-footer');
    const h=node('h2','',final?matchLabel(s.config)+' · 最终排名':title+' · '+(win?'和牌':'结算'));
    h.id='mj-settlement-title';head.append(h);
    if(wins.length>1&&win)head.append(node('span','',(index+1)+' / '+wins.length+' 家和牌'));
    const page=win?winner(s,win):scoreBoard(s,final);
    if(!final){
      wins.forEach((r,i)=>{
        const b=button(wins.length===1?'和牌详情':s.seats[r.winner].name,()=>showPage(i));
        b.setAttribute('aria-pressed',String(index===i));footer.append(b);
      });
      if(wins.length){
        const b=button('点数结算',()=>showPage(-1));b.setAttribute('aria-pressed',String(!win));footer.append(b);
      }
    }
    if(!win&&!scorePlayed){if(!final&&wins.length)sound('score');scorePlayed=true;}
    footer.append(button('知道了',close,'champagne'));
    dialog.replaceChildren(head,page,footer);
    if(auto&&win)pageTimer=setTimeout(()=>{if(dialog.open)showPage(-1);},4700);
  }
  function render(s,title){
    timeline.update(s);
    if(!s.settling&&s.phase!=='finished'){close();lastKey=null;return;}
    const key=`${presentationHandKey(s)}/${s.phase}/${s.result.map(r=>r.winner??r.name).join(',')}`;
    if(root.hidden)return;
    if(lastKey===key){if(current)current={...current,s,title};return;}
    close();clearTimeout(flashTimer);flash.replaceChildren();
    lastKey=key;current={s,title,animateScores:live};scorePlayed=false;
    const open=()=>{
      if(lastKey!==key||root.hidden)return;
      const focus=document.activeElement,latest=current.s;
      showPage(latest.phase==='finished'?-1:latest.result.filter(r=>r.winner!=null).length-1,true);
      if(!dialog.open){dialog.show();if(focus instanceof HTMLElement&&focus.isConnected)focus.focus({preventScroll:true});}
    };
    const delay=s.phase==='finished'?0:timeline.frame().delay;
    if(delay>0)settleTimer=setTimeout(open,Math.ceil(delay));else open();
  }
  return {signal,render,dialog,close,dispose(){close();clearTimeout(flashTimer);flash.remove();dialog.remove();}};
}
