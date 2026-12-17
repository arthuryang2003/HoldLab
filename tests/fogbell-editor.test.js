'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const scripts = require('../src/games/fogbell/scripts');
const {mountEditor,resizeDraft,prepareImport} = require('../src/games/fogbell/client/editor');

// Minimal DOM event double; this checks the actual editor handlers without opening Electron.
function container() {
  class Node {
    constructor(tag, document){this.tagName=tag;this.ownerDocument=document;this.children=[];this.attrs={};this.events={};this.value='';this.checked=false;this.textContent='';this.classList={toggle(){}};}
    setAttribute(name,value){this.attrs[name]=String(value);}
    addEventListener(name,callback){this.events[name]=callback;}
    append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}
    replaceChildren(...nodes){this.children=[];this.append(...nodes);}
    remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);}
    async trigger(name){return this.events[name]?.();}
    click(){return this.trigger('click');}
    focus(){}
    select(){}
  }
  const document={defaultView:{},createElement(tag){return new Node(tag,this);},createElementNS(_namespace,tag){return this.createElement(tag);}};
  return document.createElement('div');
}
const all = (node,filter) => [node,...node.children.flatMap(n=>all(n,()=>true))].filter(filter);
const one = (node,filter) => all(node,filter)[0];
const action = (node,text) => one(node,n=>n.tagName==='button'&&n.textContent===text);

test('resizing an edited draft preserves valid teams, format and preset immutability',()=>{
  const source=scripts.presets[0];
  for(let seats=5;seats<=9;seats++){
    const fixed=resizeDraft(scripts.presets.at(-1),seats);
    assert.equal(fixed.roles.length,seats);
    assert.equal(scripts.validate(fixed).ok,true);
  }
  const changed=resizeDraft(source,8);changed.roles[0]='ringer';
  assert.equal(source.roles[0],'blade');
  assert.throws(()=>resizeDraft(source,10));
});

test('imports use shared schema, byte limit and accept a local role list',()=>{
  const expected=scripts.presets[0];
  assert.deepEqual(prepareImport('\uFEFF'+scripts.exportJson(expected)).script,expected);
  const list=[{id:'_meta',name:'临时审判'},'blade',{id:'sounder'},'keeper','watcher','watcher'];
  const imported=prepareImport(JSON.stringify(list));
  assert.equal(imported.script.title,'临时审判');
  assert.deepEqual(imported.script.roles,['blade','sounder','keeper','watcher','watcher']);
  const unknown={...expected,roles:[...expected.roles.slice(1),'constructor']};
  assert.equal(prepareImport(JSON.stringify(unknown)).ok,false);
  assert.equal(prepareImport('测'.repeat(1800)).ok,false);
  assert.equal(prepareImport('{"openTeam":true,').ok,false);
  assert.equal(prepareImport(null).ok,false);
});

test('real editor handlers edit safely, apply once, keep errors local and clean up',async()=>{
  const host=container(),sent=[];
  let accepted=false,cancelled=0;
  const editor=mountEditor(host,{onApply:s=>{sent.push(s);return accepted;},onCancel:()=>{cancelled++;}});
  const json=one(host,n=>n.attrs.placeholder==='在这里粘贴剧本 JSON');
  const status=one(host,n=>n.attrs.role==='status');
  assert.equal(all(host,n=>n.tagName==='svg').length,5);
  assert.ok(one(host,n=>n.tagName==='path').attrs.d);
  json.value='{"notARealScript":true}';await action(host,'导入 JSON').click();
  assert.notEqual(status.textContent,'');assert.equal(sent.length,0);
  const preset=one(host,n=>n.attrs['aria-label']==='内置剧本');
  preset.value='1';await action(host,'载入预设').click();
  await action(host,'应用剧本').click();
  assert.equal(sent.length,1);assert.equal(sent[0].id,scripts.presets[1].id);assert.equal(sent[0].version,2);
  assert.match(status.textContent,/暂未应用/);
  await action(host,'导出 JSON').click();
  assert.deepEqual(scripts.importJson(json.value).script,sent[0]);
  await action(host,'随机生成').click();
  await action(host,'导出 JSON').click();
  assert.equal(scripts.importJson(json.value).script.seats,scripts.presets[1].seats);
  const invalidCounter=all(host,n=>n.attrs.type==='number').at(0);
  const prior=invalidCounter.value;invalidCounter.value='4';
  await action(host,'应用剧本').click();assert.equal(sent.length,1);
  assert.match(status.textContent,/时长/);invalidCounter.value=prior;
  accepted=true;await action(host,'应用剧本').click();assert.equal(sent.length,2);
  assert.match(status.textContent,/已提交/);
  await action(host,'取消').click();assert.equal(cancelled,1);
  editor.close();assert.deepEqual(host.children,[]);assert.equal(editor.render(scripts.presets[0]),false);
});

test('file import rejects overlarge files without reading and stale file completion cannot overwrite newer edits',async()=>{
  const host=container();
  const editor=mountEditor(host,{});
  const file=one(host,n=>n.attrs.type==='file');
  const title=one(host,n=>n.attrs.type==='text');
  const status=one(host,n=>n.attrs.role==='status');
  file.files=[{size:scripts.limits.jsonBytes+1,text(){throw Error('large reads must not occur');}}];
  await file.trigger('change');
  assert.match(status.textContent,/不能超过/);
  let resolve;
  const text=new Promise(r=>{resolve=r;});
  file.files=[{size:700,text:()=>text}];
  const pending=file.trigger('change');
  title.value='保留新编辑';await title.trigger('input');
  resolve(scripts.exportJson(scripts.presets[1]));await pending;
  assert.equal(title.value,'保留新编辑');
  file.files=[{size:700,text:async()=>scripts.exportJson(scripts.presets[2])}];
  await file.trigger('change');
  assert.equal(title.value,scripts.presets[2].title);
  assert.match(status.textContent,/已导入/);
  editor.close();
});


test('random scripts across seat counts stay valid and unique roles cannot repeat',()=>{
  for(let seats=5;seats<=9;seats++){
    for(const sample of [0,0.25,0.5,0.75,0.999]){
      const script=scripts.randomScript(seats,{rng:()=>sample});
      assert.equal(scripts.validate(script).ok,true);
      assert.equal(script.roles.filter(id=>id==='blade').length,1);
      assert.equal(script.roles.filter(id=>scripts.roles[id].team==='fog').length,seats>=8?3:2);
    }
  }
  const preset=scripts.presets[0];
  assert.equal(scripts.validate({...preset,roles:['blade','blade','sounder','keeper','watcher']}).ok,false);
  assert.equal(scripts.validate({...preset,roles:['watcher','shrouder','sounder','keeper','watcher']}).ok,false);
  assert.equal(scripts.validate({...preset,roles:['blade','shrouder','sounder','sounder','watcher']}).ok,false);
  assert.equal(scripts.validate({...preset,version:1}).ok,false);
});
