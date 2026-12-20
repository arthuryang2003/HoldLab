'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mount } = require('../src/games/fogbell/client');
const scripts = require('../src/games/fogbell/scripts');

function hud() {
  const doc = {}, hooks = new Map(), packets = [];
  let frame = null, nextFrameId = 0;
  const win = doc.defaultView = {
    FogScripts: scripts,
    HoldLab3D: {layoutFogSeatCards: () => Array.from({length:4}, (_,seat) => ({seat,x:330,y:230,width:100,height:44}))},
    requestAnimationFrame(callback) { frame = callback; return ++nextFrameId; },
    cancelAnimationFrame() { frame = null; },
    addEventListener(type, callback) { hooks.set(type, callback); },
    removeEventListener(type, callback) { if (hooks.get(type) === callback) hooks.delete(type); },
    setInterval() { return 1; }, clearInterval() {}
  };
  const hasClass = (node, cls) => node.className.split(/\s+/).includes(cls);
  class Node {
    constructor(tag) {
      Object.assign(this, {tag, ownerDocument:doc, className:'', children:[], dataset:{}, attrs:{}, handlers:{}, style:{}});
      this.classList = {toggle:(name, enabled) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (enabled) classes.add(name); else classes.delete(name);
        this.className = [...classes].join(' ');
      }};
    }
    set textContent(value) { this.replaceChildren(); this.label = String(value); }
    get textContent() { return (this.label || '') + this.children.map(node => node.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    get options() { return this.children; }
    get offsetWidth() { return 110; }
    get offsetHeight() { return 90; }
    getBoundingClientRect() {
      return hasClass(this, 'fogbell-table-cards') ? {left:0,top:0,right:440,bottom:285} : {left:330,top:230,right:430,bottom:274};
    }
    focus() { doc.activeElement = this; }
    query(selector) {
      for (const node of this.children) {
        if (selector(node)) return node;
        const child = node.query(selector);
        if (child) return child;
      }
    }
    querySelector(tag) { return this.query(node => node.tag === tag); }
    contains(other) { return this === other || !!this.query(node => node === other); }
    setAttribute(name, value) { this.attrs[name] = value; }
    removeAttribute(name) { delete this.attrs[name]; }
    insertBefore(node, before) {
      if (node === before) return;
      node.remove(); this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node); node.parent = this;
    }
    remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
    append(...nodes) { for (const node of nodes) this.insertBefore(node); }
    replaceChildren(...nodes) { for (const child of this.children) child.parent = null; this.children = []; this.label = ''; this.append(...nodes); }
    addEventListener(type, callback) { this.handlers[type] = callback; }
    removeEventListener(type) { delete this.handlers[type]; }
    fire(type, extra) {
      const event = {target:this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra};
      if (!(type === 'click' && this.disabled)) this.handlers[type]?.(event);
      return event;
    }
  }
  doc.createElement = tag => new Node(tag);
  doc.createElementNS = (_, tag) => new Node(tag);
  const root = new Node('div'), app = mount({root, send:packet=>packets.push(packet)});
  const find = (cls, inNode = root) => inNode.query(node => hasClass(node, cls));
  const host = seat => root.query(node => node.dataset.fogSeat === String(seat));
  return {doc, root, app, packets, hooks, host, find,
    card: seat => host(seat).children[0],
    badge: seat => find('fog-seat-note', host(seat)),
    menu: find('fog-seat-note-menu'),
    btn: label => root.query(node => node.tag === 'button' && node.textContent === label),
    update(view) { app.update(view); frame?.(1000); }
  };
}

const base = overrides => ({floorId:'f', roundId:3, revision:9, phase:'day', round:1, selfSeat:0, whisperTargets:[1,2,3],
  seats:Array.from({length:4}, (_,i) => ({uid:`u${i}`, name:`玩家${i}`, bot:i===3, connected:true, alive:true})),
  notes:[], choices:[], history:[], messages:[], config:{script:scripts.presets[0]}, ...overrides});
const mark = (ui, seat, index=0) => { ui.card(seat).fire('contextmenu'); ui.menu.children[index].fire('click'); };

test('right-click and keyboard set and clear private badges without mutating or sending the view', () => {
  const first = hud(), other = hud(), snapshot = base();
  const original = structuredClone(snapshot);
  first.update(snapshot); other.update(snapshot);
  const card = first.card(1), self = first.card(0);
  assert.equal(self.fire('contextmenu').defaultPrevented, undefined);
  assert.equal(first.menu.hidden, true);
  assert.equal(card.attrs['aria-keyshortcuts'], 'Shift+F10');
  assert.equal(card.fire('contextmenu').defaultPrevented, true);
  assert.equal(first.menu.hidden, false);
  assert.match(first.menu.attrs['aria-label'], /2 号 玩家1.*仅自己可见/);
  assert.equal(first.menu.style.left, '326px');
  assert.equal(first.menu.style.top, '136px');
  assert.equal(first.doc.activeElement.textContent, '清除标记');
  first.menu.children[1].fire('click');
  assert.equal(first.doc.activeElement, card);
  assert.equal(first.badge(1).textContent, '疑恶');
  assert.match(card.attrs['aria-label'], /我的推理：推测邪恶/);
  assert.equal(other.badge(1).hidden, true);
  assert.equal(first.find('fogbell-hud').hidden, true);

  const keyboard = card.fire('keydown', {key:'F10', shiftKey:true});
  assert.equal(keyboard.defaultPrevented, true);
  assert.equal(keyboard.stopped, true);
  assert.equal(first.doc.activeElement.attrs['aria-checked'], 'true');
  first.menu.fire('keydown', {key:'ArrowDown'});
  assert.equal(first.doc.activeElement.textContent, '暂时存疑');
  first.menu.fire('keydown', {key:'End'});
  first.doc.activeElement.fire('click');
  assert.equal(first.badge(1).hidden, true);
  assert.doesNotMatch(card.attrs['aria-label'], /我的推理/);

  card.fire('keydown', {key:'ContextMenu'});
  assert.equal(first.menu.hidden, false);
  assert.equal(first.menu.fire('keydown', {key:'Escape'}).stopped, true);
  assert.equal(first.doc.activeElement, card);
  card.fire('contextmenu');
  first.hooks.get('pointerdown')({target:self});
  assert.equal(first.menu.hidden, true);
  assert.deepEqual(snapshot, original);
  assert.deepEqual([...first.packets, ...other.packets], []);
  first.app.destroy(); other.app.destroy();
  assert.equal(first.hooks.size, 0);
});

test('notes persist within one game but clear on a replacement, new game, floor change, or local seat change', () => {
  const ui = hud(), current = base();
  ui.update(current);
  mark(ui, 1); mark(ui, 2, 1); mark(ui, 3, 2);
  assert.equal(ui.badge(3).textContent, '存疑');
  ui.update({...current, phase:'night', round:2, revision:10});
  assert.equal(ui.badge(1).textContent, '疑善');
  assert.equal(ui.badge(2).textContent, '疑恶');
  ui.card(1).fire('contextmenu');
  const seats = current.seats.map((p,i) => i===1 ? {...p, uid:'replacement'} : i===2 ? {...p, connected:false} : p);
  ui.update({...current, seats, revision:11});
  assert.equal(ui.menu.hidden, true);
  ui.menu.children[0].fire('click');
  assert.equal(ui.badge(1).hidden, true);
  assert.equal(ui.badge(2).textContent, '疑恶', 'unchanged UID retains a badge while offline');
  ui.update({...current, roundId:4});
  assert.equal(ui.badge(2).hidden, true);
  mark(ui,2); ui.update({...current, roundId:4, floorId:'other'});
  assert.equal(ui.badge(2).hidden, true);
  mark(ui,2); ui.update({...current, roundId:4, floorId:'other', selfSeat:1});
  assert.equal(ui.badge(2).hidden, true);
  mark(ui,2); ui.update({...current, roundId:4, floorId:'other', selfSeat:1, seats});
  assert.equal(ui.badge(2).hidden, true, 'new local user in the same physical seat never inherits markers');
  mark(ui,2); ui.update({...current, roundId:4, floorId:'other', selfSeat:1, seats, phase:'waiting'});
  assert.equal(ui.badge(2).hidden, true, 'returning to waiting clears the finished game even before the next round id');
  mark(ui,2); ui.update({...current, roundId:4, floorId:'other', selfSeat:-1, seats, phase:'waiting'});
  assert.equal(ui.host(2), undefined);
  assert.equal(ui.menu.hidden, true);
  assert.deepEqual(ui.packets, []);
  ui.app.destroy();
});

test('left click still opens private chat or selects a target, and only explicit confirmation submits it', () => {
  const ui = hud(), current = base();
  ui.update(current);
  mark(ui, 1, 2);
  assert.equal(ui.find('fogbell-hud').hidden, true);
  ui.card(1).fire('click');
  const input = ui.doc.activeElement;
  assert.equal(input.attrs['aria-label'], '私聊 玩家1');
  ui.update({...current, phase:'night', revision:10, narration:{test:false},
    brewing:{choices:[], prompt:{kind:'night', count:1, targets:[1,2]}, notes:[]}});
  ui.btn('在桌面选目标').fire('click');
  const confirm = ui.btn('确认行动');
  assert.equal(confirm.disabled, true);
  mark(ui,2,1);
  assert.equal(confirm.disabled, true, 'right-click does not select a gameplay target');
  ui.card(1).fire('click');
  assert.equal(confirm.disabled, false);
  assert.doesNotMatch(ui.doc.activeElement.attrs['aria-label'], /私聊 玩家2/);
  assert.deepEqual(ui.packets, []);
  confirm.fire('click');
  assert.deepEqual(ui.packets, [{kind:'night', targets:[1], roundId:3, revision:10}]);
  ui.app.destroy();
});
