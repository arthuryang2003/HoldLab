'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { setImmediate: render } = require('node:timers/promises');

const js = readFileSync(require.resolve('../src/client/roomSaves'), 'utf8');
const html = readFileSync(require.resolve('../src/client/index.html'), 'utf8');
const cloudOwner = { cloud:true, ownerUid:'HL-OWNER', playerToken:'private-player-token', roomCode:'AB12CD', roomId:'instance-1' };
const localOwner = { ownerUid:'HL-OWNER', playerToken:'private-local-token', hostKey:'private-host-key', roomId:'local-instance' };
const restoredInfo = { roomId:'instance-2', roomCode:'DE43FA', playerToken:'private-restored-token', cloud:{} };
const secret = 'private-ciphertext-or-hole-cards';
const saveSummary = { game:'poker', floorNumber:1, floorCount:1, playerCount:2, roomCode:'AB12CD',
  floors:[{ number:1, game:'poker', holeCards:secret }], playerToken:secret, holeCards:secret };
const publicSlots = [
  { slot:1, empty:false, cloud:true, summary:saveSummary, savedAt:1, sealed:secret },
  { slot:2, empty:false, summary:saveSummary, savedAt:2 },
  { slot:3, empty:true }
];

function renderer({ owner, cloud = true, list = () => publicSlots, load = () => restoredInfo } = {}) {
  const calls = [], restored = [], nodes = new Map();
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.dataset = {};
      this.children = [];
      this.events = {};
      this.classList = { remove() {}, toggle() {} };
      this.hidden = this.disabled = this.open = false;
      this.textContent = '';
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    querySelectorAll(tag) {
      return this.children.flatMap(child => [...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag)]);
    }
    focus() { this.focused = true; }
    click() { if (!this.disabled) return this.onclick?.(); }
    close() { this.open = false; this.events.close?.(); }
    showModal() { this.open = true; }
    addEventListener(name, fn) { this.events[name] = fn; }
  }
  const $ = id => nodes.get(id);
  function node(id, tag) { nodes.set(id, new Element(tag)); return $(id); }
  for (const id of ['room-settings','room-saves','save-slots','save-confirm','save-status','save-hint','save-target-field',
    'room-title','save-question']) node(id,'div');
  for (const id of ['save-confirm-apply','save-confirm-cancel','close-room','lobby-saves','create-local-restore']) node(id,'button');
  const target = node('save-target','select'), dialog = $('room-settings'), panel = $('room-saves'), slots = $('save-slots');
  $('save-confirm').append($('save-confirm-apply'), $('save-confirm-cancel'));
  panel.append(slots, $('save-confirm'), target);
  const apiCall = (action, fn) => async request => { calls.push([action,{...request}]); return fn(request); };
  const context = {
    document:{ getElementById:$, createElement:tag => new Element(tag),
      querySelectorAll:() => [$('lobby-saves'), $('create-local-restore')] },
    window:{ holdlab:{ listRoomSaves:apiCall('list',list), loadRoomSlot:apiCall('load',load),
      saveRoomSlot:apiCall('save',() => publicSlots), deleteRoomSave:apiCall('delete',() => publicSlots) } }
  };
  vm.runInNewContext(js, context);
  const controller = context.window.createRoomSaves(lobby => lobby ? { ownerUid:'HL-OWNER', targetCloud:cloud } : owner,
    result => restored.push(result));
  return { $, target, dialog, panel, slots, controller, calls, restored, setOwner(value) { owner = value; },
    openRoom() { dialog.showModal(); controller.open(false); },
    openLobby() { $('lobby-saves').click(); },
    confirm() { $('save-confirm-apply').click(); },
    choose(value) { target.value = value; target.onchange(); },
    button(action, slot) { return slots.querySelectorAll('button').find(b => b.dataset[action+'Slot'] === slot); },
    visibleText(root = dialog) { return [root.textContent,...root.children.map(child=>this.visibleText(child))].join(' '); }
  };
}

test('the two existing lobby entrances and dialog restore-destination control are present', () => {
  assert.match(html, /id="lobby-saves"[^>]+data-open-lobby-saves/);
  assert.match(html, /id="create-local-restore"[^>]+data-open-lobby-saves/);
  assert.match(html, /<select id="save-target"[^>]*>\s*<option value="cloud">云端房间<\/option>\s*<option value="local">本机房间<\/option>/);
});

test('only a connected cloud owner sees manual save, overwrite and delete; room restore stays disabled', async () => {
  const h = renderer({owner:cloudOwner});
  h.openRoom(); await render();
  assert.equal(h.panel.hidden,false);
  assert.equal(h.$('save-target-field').hidden,true);
  assert.match(h.$('save-hint').textContent,/返回大厅/);
  assert.equal(h.slots.children.length,3);
  assert.equal(h.button('load',1).disabled,true);
  assert.equal(h.button('load',2).disabled,true);
  h.button('load',1).click(); h.confirm();
  assert.equal(h.calls.length,1);
  assert.match(h.visibleText(h.slots),/云房存档.*房间 AB12CD.*2 人/s);
  assert.doesNotMatch(h.visibleText(h.slots),/private-/);
  h.button('save',3).click(); await render();
  assert.deepEqual(h.calls.at(-1),['save',{...cloudOwner,slot:3,overwrite:false}]);
  h.button('save',1).click();
  assert.match(h.$('save-question').textContent,/覆盖存档 1/);
  assert.equal(h.calls.length,2);
  h.confirm(); await render();
  assert.deepEqual(h.calls.at(-1),['save',{...cloudOwner,slot:1,overwrite:true}]);
  h.button('delete',1).click();
  assert.match(h.$('save-question').textContent,/删除存档 1/);
  h.confirm(); await render();
  assert.deepEqual(h.calls.at(-1),['delete',{...cloudOwner,slot:1}]);
  h.setOwner(null); h.controller.refresh();
  assert.equal(h.panel.hidden,true);
  assert.equal(h.slots.children.length,0);
  const guest = renderer(); guest.openRoom(); await render();
  assert.equal(guest.panel.hidden,true);
  assert.deepEqual(guest.calls,[]);
});

test('lobby defaults to the create mode; cloud and local restore choices control the IPC request', async () => {
  const h = renderer(); h.openLobby(); await render();
  assert.equal(h.target.value,'cloud');
  assert.equal(h.$('save-target-field').hidden,false);
  assert.equal(h.button('save',1),undefined);
  assert.equal(h.button('load',1).disabled,false);
  h.button('load',1).click();
  assert.match(h.$('save-question').textContent,/开启云端房间/);
  h.confirm(); await render();
  assert.deepEqual(h.calls.at(-1),['load',{ownerUid:'HL-OWNER',slot:1,targetCloud:true}]);
  assert.deepEqual(h.restored,[restoredInfo]);
  assert.equal(h.dialog.open,false);

  const local = renderer({cloud:false}); local.openLobby(); await render();
  assert.equal(local.target.value,'local');
  assert.equal(local.button('load',1).disabled,true);
  local.button('load',1).click(); local.confirm();
  assert.equal(local.calls.length,1);
  local.button('load',2).click();
  assert.match(local.$('save-question').textContent,/开启本机房间/);
  local.choose('cloud'); local.confirm();
  assert.equal(local.calls.length,1,'changing the destination invalidates the old confirmation');
  assert.equal(local.button('load',1).disabled,false);
  local.button('load',2).click(); local.confirm(); await render();
  assert.deepEqual(local.calls.at(-1),['load',{ownerUid:'HL-OWNER',slot:2,targetCloud:true}]);
  local.openLobby(); await render();
  assert.equal(local.target.value,'local','changing the dialog destination does not change the create mode');
  local.button('load',2).click(); local.confirm(); await render();
  assert.deepEqual(local.calls.at(-1),['load',{ownerUid:'HL-OWNER',slot:2,targetCloud:false}]);
});

test('an open local room rejects sealed cloud slots but still restores a plain local checkpoint', async () => {
  const h = renderer({owner:localOwner}); h.openRoom(); await render();
  assert.equal(h.button('load',1).disabled,true);
  assert.equal(h.button('load',2).disabled,false);
  h.button('load',1).click(); h.confirm();
  assert.equal(h.calls.length,1);
  h.button('load',2).click();
  assert.match(h.$('save-question').textContent,/当前房间未保存的进度将丢失/);
  h.confirm();
  assert.equal(typeof h.controller.loading?.then,'function');
  await h.controller.loading;
  assert.deepEqual(h.calls.at(-1),['load',{...localOwner,slot:2}]);
});

test('late slot replies and raw IPC errors do not expose private save payloads', async () => {
  let finish;
  const late = renderer({owner:cloudOwner,list:() => new Promise(resolve => { finish = resolve; })});
  late.openRoom(); late.setOwner(null); late.controller.refresh();
  finish(publicSlots); await render();
  assert.equal(late.panel.hidden,true);
  assert.equal(late.slots.children.length,0);

  const h = renderer({load:() => { throw new Error(`server error: ${secret}`); }});
  h.openLobby(); await render();
  h.button('load',1).click(); h.confirm(); await render();
  assert.equal(h.dialog.open,true);
  assert.match(h.$('save-status').textContent,/无法在云端恢复房间/);
  assert.doesNotMatch(h.$('save-status').textContent,/private-/);
  assert.deepEqual(h.restored,[]);

  const full = renderer({load:() => { throw new Error('Error invoking IPC: Error: 服务器房间已满'); }});
  full.openLobby(); await render();
  full.button('load',1).click(); full.confirm(); await render();
  assert.equal(full.$('save-status').textContent,'服务器房间已满');
});
