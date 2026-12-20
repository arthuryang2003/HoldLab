'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { mount, allowedWhispers } = require('../src/games/fogbell/client');
const scripts = require('../src/games/fogbell/scripts');

function ui() {
  const events = new Map(), timers = new Map(), doc = {};
  let serial = 0;
  const listen = (map, type, handler) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(handler);
  };
  const unlisten = (map, type, handler) => {
    map.get(type)?.delete(handler);
    if (!map.get(type)?.size) map.delete(type);
  };
  const fire = (map, type, event) => {
    for (const handler of map.get(type) ?? []) handler(event);
  };
  const win = {
    FogScripts: scripts,
    addEventListener(type, handler) { listen(events, type, handler); },
    removeEventListener(type, handler) { unlisten(events, type, handler); },
    setInterval(callback) { const id = ++serial; timers.set(id, callback); return id; },
    clearInterval(id) { timers.delete(id); }
  };
  class Node {
    constructor(tag) { this.tag = tag; this.ownerDocument = doc; this.children = []; this.events = new Map(); this.attrs = {}; this.dataset = {}; this.value = ''; }
    get classList() {
      return {toggle:(name,force)=>{
        const classes=new Set((this.className??'').split(/\s+/).filter(Boolean));
        const enabled=force??!classes.has(name);
        if(enabled)classes.add(name);else classes.delete(name);
        this.className=[...classes].join(' ');
        return enabled;
      }};
    }
    set textContent(value) { this.valueText = String(value); this.children = []; }
    get textContent() { return (this.valueText || '') + this.children.map(child => child.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    append(...children) { this.children.push(...children); }
    insertBefore(child, next) {
      child.parentNode = this;
      this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
    }
    remove() {
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      if (doc.activeElement === this) doc.activeElement = null;
      this.parentNode = null;
    }
    replaceChildren(...children) { this.children = children; this.valueText = ''; }
    setAttribute(name, value) { this.attrs[name] = value; }
    removeAttribute(name) { delete this.attrs[name]; }
    addEventListener(type, handler) { listen(this.events, type, handler); }
    removeEventListener(type, handler) { unlisten(this.events, type, handler); }
    run(type) { fire(this.events, type, { preventDefault() {} }); }
    click() { if (!this.disabled) this.run('click'); }
    focus() { doc.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.run('close'); }
  }
  doc.defaultView = win;
  doc.createElement = tag => new Node(tag);
  doc.createElementNS = (_ns, tag) => new Node(tag);
  const root = new Node('section');
  function all(match, current = root) {
    return current.children.flatMap(node => [...(match(node) ? [node] : []), ...all(match, node)]);
  }
  return { root, win, doc, timers, events, all,
    byClass: label => all(n => n.className?.split(' ').includes(label))[0],
    btn: label => all(n => n.tag === 'button' && n.textContent === label)[0],
    select: seat => fire(events, 'fog-whisper', { detail: { seat } }) };
}
const seats = Array.from({length:8}, (_,i) => i < 5
  ? {uid:`p${i}`,name:`玩家${i+1}`,connected:true} : {uid:null,name:'',avatar:null,connected:false});
const view = overrides => ({ phase:'day', round:1, roundId:7, revision:13, selfSeat:0, role:'blade', team:'fog',
  knownAllies:[2], whisperTargets:[2], choices:[], seats, paused:false, history:[], notes:[], messages:[],
  config:{script:scripts.presets[0]}, ...overrides });

test('click and form use only the private whisper allowlist; an unauthorized click never sends or guesses a team', () => {
  const env = ui(), packets = [], notices = [];
  const app = mount({ root:env.root, send:packet=>packets.push(packet), notify:message=>notices.push(message) });
  app.update(view({knownAllies:[1,2]}));
  assert.deepEqual([...allowedWhispers(view({whisperTargets:[0,2,2,5,8,-1,'2',null]}))],[2]);
  env.select(1);
  assert.equal(notices[0], '该座位目前不能私聊。');
  assert.equal(env.byClass('fogbell-form').hidden, true);
  assert.equal(packets.length, 0);
  env.select(2);
  const form=env.byClass('fogbell-form'), input=env.all(n=>n.tag==='input')[0];
  assert.equal(form.hidden,false);
  assert.equal(env.doc.activeElement,input);
  assert.equal(input.attrs['aria-label'],'私聊 玩家3');
  assert.equal(input.maxLength,120);
  input.value='  选我  ';input.run('input');form.run('submit');
  assert.deepEqual(packets,[{kind:'whisper',target:2,text:'选我',roundId:7,revision:13}]);
  assert.equal(input.value,'');
  assert.doesNotMatch(env.root.textContent,/选我/,'do not display an optimistic message in any HUD');
  input.value='不应泄露的草稿';
  app.update(view({revision:14,whisperTargets:[]}));
  form.run('submit');
  assert.equal(input.value,'');
  assert.equal(form.hidden,true);
  assert.equal(packets.length,1);
  app.destroy();
  assert.equal(env.events.has('fog-whisper'),false);
  assert.equal(env.timers.size,0);
  assert.equal(env.root.hidden,true);
  assert.equal(env.root.childElementCount,0);
});

test('unrelated occupants and spectators show no private text, while the pair renders exactly server-supplied messages', () => {
  const message={from:0,to:2,text:'<img src=none>选我',at:1};
  for (const seat of [0,2,1,-1]) {
    const env=ui(), app=mount({root:env.root,send:()=>assert.fail('updating a view must never send a command')});
    const mine=seat===0||seat===2;
    app.update(view({selfSeat:seat,whisperTargets:mine?[seat===0?2:0]:[],messages:[message],notes:[{text:'本席自己的调查'}]}));
    if (mine) app.openWhisper(seat === 0 ? 2 : 0);
    assert.equal(env.root.textContent.includes(message.text),mine);
    assert.equal(env.all(n=>n.tag==='img').length,0);
    if (seat===-1) {
      assert.doesNotMatch(env.root.textContent,/本席自己的调查/);
      assert.equal(env.byClass('fogbell-private').hidden,true);
      assert.equal(app.openWhisper(2),false);
    }
    app.update(view({selfSeat:-1,messages:[message],notes:[{text:'本席自己的调查'}]}));
    assert.doesNotMatch(env.root.textContent,/选我|本席自己的调查/);
    app.destroy();
  }
});

test('phase controls and original icons follow the current authoritative version', () => {
  const env=ui(), calls=[];
  const app=mount({root:env.root,send:payload=>calls.push(payload)});
  app.update(view({phase:'waiting',canManage:true,canStart:false,role:null}));
  for(const label of ['开始游戏 · 本地规则','AI 测试','编辑剧本','离座']){
    assert.equal(env.btn(label),undefined);
  }
  assert.equal(env.byClass('fogbell-script-dialog').open,undefined);
  assert.equal(calls.length,0);
  assert.equal(env.byClass('fogbell-seats').textContent,'');
  assert.doesNotMatch(env.root.textContent,/桌上座位/);
  app.update(view({phase:'vote',round:2,revision:15,canManage:true,choices:[{kind:'vote',target:2,label:'放逐'}]}));
  assert.match(env.byClass('fogbell-prompt').textContent,/平票无人出局/);
  assert.equal(env.btn('离座'),undefined);
  assert.equal(env.all(n=>n.tag==='path')[0].attrs.d,scripts.roleIcon('blade'));
  env.btn('放逐 · 3 号 玩家3').click();
  assert.deepEqual(calls.shift(),{kind:'vote',target:2,roundId:7,revision:15});
  app.update(view({phase:'vote',round:2,revision:16,paused:true,remainingMs:5100,canManage:true}));
  assert.equal(env.byClass('fogbell-time').textContent,'暂停 · 6 秒');
  assert.equal(app.openWhisper(2),true);
  app.update(view({phase:'finished',winner:'fog',revision:17,roles:['blade','sounder','ringer']}));
  assert.match(env.byClass('fogbell-prompt').textContent,/影盟获胜/);
  assert.match(env.byClass('fogbell-seats').textContent,/辨迹官/);
  assert.equal(env.btn('离座'),undefined);
  app.close();
});

test('classic browser loading exposes the same mount entry without a module loader', () => {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(require.resolve('../src/games/fogbell/client'),'utf8'),context);
  assert.equal(typeof context.HoldLabFogbell.mount,'function');
});

test('waiting and eliminated players can open separate human and bot threads from seats and model clicks', () => {
  const env = ui(), app = mount({ root:env.root, send:()=>assert.fail('unexpected command') });
  const players = seats.map((player, i) => i === 4 ? { name:'电脑',bot:true } : { ...player, alive:i !== 0 });
  const messages = [{ from:2,to:0,text:'第三座线索',at:1 }, { from:1,to:0,text:'第二座线索',at:2 }];
  app.update(view({ phase:'waiting',seats:players,whisperTargets:[1,2,4],messages }));
  assert.match(env.byClass('fogbell-whisper').textContent,/2 条新消息/);
  assert.equal(app.openWhisper(4),true);
  assert.match(env.byClass('fogbell-whisper').textContent,/电脑按本地规则回复/);
  env.btn('玩家3（1）').click();
  assert.match(env.byClass('fogbell-messages').textContent,/第三座线索/);
  assert.doesNotMatch(env.byClass('fogbell-messages').textContent,/第二座线索/);
  env.select(1);
  assert.match(env.byClass('fogbell-messages').textContent,/第二座线索/);
  assert.doesNotMatch(env.byClass('fogbell-messages').textContent,/第三座线索/);
  app.update(view({ phase:'night',seats:players,whisperTargets:[1,2],messages,
    choices:[{kind:'night',label:'结束夜间行动'}],history:[{round:1,text:'第一夜开始。'}] }));
  assert.equal(env.byClass('fogbell-announcement').textContent,'说书人 · 第一夜开始。');
  assert.match(env.byClass('fogbell-prompt').textContent,/你已出局/);
  assert.equal(env.btn('结束夜间行动'),undefined);
  const history=env.all(n=>n.tag==='details'&&n.children.some(c=>c.textContent==='说书人公告记录'))[0];
  assert.ok(env.byClass('fogbell-hud').children.includes(history),'history is a standalone panel section');
  assert.ok(!history.open);
  assert.match(history.textContent,/第一夜开始/);
  history.open=true;
  app.update(view({phase:'day',history:[{round:1,text:'进入白天。'}]}));
  assert.equal(history.open,true);
  assert.match(history.textContent,/进入白天/);
  env.btn('本桌角色表').click();
  assert.match(env.byClass('fogbell-script-dialog').textContent,/胜负与行动规则/);
  app.destroy();
});


test('external toggle controls only the sidebar and keeps it closed across private messages and game phases', () => {
  const env = ui(), panelHost = env.doc.createElement('aside'), panelToggle = env.doc.createElement('button');
  panelHost.id = 'fogbell-sidebar';
  const state = [];
  const options = { root:env.root, panelHost, panelToggle, send:()=>assert.fail('unexpected command'),
    onPanelChange:open=>{ panelHost.hidden = !open; state.push(open); } };
  const app = mount(options);
  const panel = panelHost.children[0];
  assert.equal(panel.hidden, true);
  assert.deepEqual(state, [false]);
  assert.equal(panelToggle.attrs['aria-controls'], 'fogbell-sidebar');
  assert.equal(panelToggle.attrs['aria-expanded'], 'false');
  assert.equal(panelToggle.textContent, '剧本与操作');
  assert.ok(!env.byClass('fogbell-hud'));
  assert.ok(env.byClass('fogbell-table-cards'));
  assert.ok(env.byClass('fogbell-script-dialog'));

  app.update(view({phase:'waiting',role:null}));
  panelToggle.focus();
  panelToggle.click();
  assert.equal(panelHost.hidden, false);
  assert.equal(panel.hidden, false);
  assert.equal(panelToggle.attrs['aria-expanded'], 'true');
  assert.equal(panelToggle.textContent, '剧本与操作');
  panelToggle.click();
  assert.equal(panelHost.hidden, true);
  assert.equal(panel.hidden, true);

  const privateText = '只有你听得到';
  const messages = [{from:2,to:0,text:privateText,at:1}];
  app.update(view({phase:'waiting',role:null,messages}));
  assert.equal(panelToggle.textContent, '剧本与操作 · 新私聊');
  assert.equal(env.doc.activeElement, panelToggle);
  app.update(view({phase:'night',messages,choices:[{kind:'night',target:2}]}));
  assert.equal(panelToggle.textContent, '剧本与操作 · 新私聊 · 新身份 · 待操作');
  assert.deepEqual(state, [false,true,false], 'passive updates never reopen the panel');
  assert.equal(env.doc.activeElement, panelToggle);
  assert.doesNotMatch(env.root.textContent, new RegExp(privateText));

  app.show();
  assert.equal(panelToggle.textContent, '剧本与操作 · 新私聊');
  assert.equal(env.doc.activeElement, panelToggle, 'opening the panel does not move focus');
  const peerButton = env.all(n=>n.tag==='button' && n.textContent==='玩家3（1）', panelHost)[0];
  peerButton.focus();
  app.update(view({phase:'night',messages:[...messages,{from:2,to:0,text:'再来一条',at:2}],choices:[{kind:'night',target:2}]}));
  assert.equal(env.all(n=>n.tag==='button' && n.textContent==='玩家3（2）', panelHost)[0], peerButton);
  assert.equal(env.doc.activeElement, peerButton);
  assert.equal(app.openWhisper(2), true);
  assert.equal(panelToggle.textContent, '剧本与操作');
  assert.match(panel.textContent, new RegExp(privateText));
  assert.equal(env.doc.activeElement.tag, 'input', 'an explicit whisper starts composition');
  assert.deepEqual(state, [false,true,false,true], 'opening an already visible panel does not notify twice');
  app.dismiss();
  assert.equal(panelHost.hidden, true);
  assert.equal(panelToggle.attrs['aria-expanded'], 'false');
  assert.equal(panelToggle.textContent, '剧本与操作 · 待操作');
  app.update(view({phase:'day',selfSeat:1,messages}));
  assert.equal(panelToggle.textContent, '剧本与操作 · 新身份');
  assert.doesNotMatch(panel.textContent, new RegExp(privateText));

  app.show();
  app.destroy();
  assert.equal(panelHost.hidden, true);
  assert.equal(panelHost.childElementCount, 0);
  assert.equal(env.root.childElementCount, 0);
  assert.equal(env.events.size, 0);
  assert.equal(env.timers.size, 0);
  assert.equal(panelToggle.events.size, 0);
  assert.equal(panelToggle.attrs['aria-controls'], undefined);
  assert.equal(panelToggle.textContent, '剧本与操作');
  assert.deepEqual(state, [false,true,false,true,false,true,false]);
  panelToggle.click();
  app.show();
  assert.equal(panelHost.hidden, true);

  const next = mount(options);
  assert.equal(panelToggle.events.get('click').size, 1);
  assert.equal(env.events.get('fog-whisper').size, 1);
  panelToggle.click();
  assert.equal(panelHost.hidden, false);
  assert.deepEqual(state.slice(-2), [false,true]);
  next.destroy();
});
