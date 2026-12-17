'use strict';
const { test } = require('node:test');
const { setImmediate: yieldEventLoop } = require('node:timers/promises');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { createSaveStore } = require('../src/main/saveStore');
const ownerUid='host-a';
const fixtureData=(uid=ownerUid)=>({
  version:1,savedAt:1760000000000,
  owner:{clientUid:uid,nickname:'测试房主',avatar:'fox',playerToken:'private-player-token'},
  snapshot:{roomCode:'ABC123',seats:[{hand:['m1','m9'],token:'private-guest-token'}]},
  club:{floors:[{id:1,number:1,table:{wall:['m2','m3','m4']}}]},
  summary:{game:'riichi',floorNumber:1,floorCount:1,phase:'playing',privateField:'not public'}
});

function storage(){
  const key=randomBytes(32);
  const cipher='aes-256-gcm';
  return {
    isEncryptionAvailable:()=>true,
    encryptString(plain){
      const iv=randomBytes(12),enc=createCipheriv(cipher,key,iv);
      const body=Buffer.concat([enc.update(plain),enc.final()]);
      return Buffer.concat([iv,enc.getAuthTag(),body]);
    },
    decryptString(bytes){
      const dec=createDecipheriv(cipher,key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));
      return Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]).toString('utf8');
    }
  };
}
async function make(t){
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'holdlab-save-test-'));
  t.after(()=>fs.rm(tmp,{force:true,recursive:true}));
  const safe=storage(),store=createSaveStore(tmp,safe);
  const root=path.join(tmp,'saves');
  return {tmp,root,safe,store,file:slot=>path.join(root,`slot-${slot}.holdlab`)};
}
const empty=[1,2,3].map(slot=>({slot,empty:true}));

test('exactly three stable slots; encrypted binary round trip exposes only public metadata',async t=>{
  const {tmp,root,safe,store,file}=await make(t);
  assert.deepEqual(await store.list(ownerUid),empty);
  const d=fixtureData();
  const written=await store.write(2,d);
  assert.deepEqual(written,{slot:2,empty:false,savedAt:d.savedAt,summary:{game:'riichi',floorNumber:1,floorCount:1,phase:'playing'}});
  const bytes=await fs.readFile(file(2));
  for(const value of [d.owner.playerToken,d.owner.nickname,'private-guest-token','ABC123','snapshot','privateField']){
    assert.equal(bytes.includes(Buffer.from(value)),false);
    assert.equal(JSON.stringify(written).includes(value),false);
  }
  assert.deepEqual(await fs.readdir(root),['slot-2.holdlab']);
  const reopened=createSaveStore(tmp,safe);
  assert.deepEqual(await reopened.list(ownerUid),[empty[0],written,empty[2]]);
  assert.deepEqual(await reopened.read(2,ownerUid),d);
  await assert.rejects(()=>reopened.read(1,ownerUid),{code:'SAVE_NOT_FOUND'});
});

test('whole-room metadata lists all public floors and never exposes nested private fields', async t => {
  const {store,file}=await make(t);
  const d=fixtureData();
  Object.assign(d.summary,{roomCode:'ABC123',playerCount:3,floorNumber:2,floorCount:2,floors:[
    {number:1,game:'poker',id:77,ownerUid:'private-floor-owner',table:{deck:'private-deck'}},
    {number:2,game:'riichi',playerToken:'private-floor-token'}
  ]});
  const expected={slot:1,empty:false,savedAt:d.savedAt,summary:{
    game:'riichi',floorNumber:2,floorCount:2,phase:'playing',roomCode:'ABC123',playerCount:3,
    floors:[{number:1,game:'poker'},{number:2,game:'riichi'}]
  }};
  assert.deepEqual(await store.write(1,d),expected);
  assert.deepEqual((await store.list(ownerUid))[0],expected);
  assert.deepEqual(await store.read(1,ownerUid),d);
  assert.equal((await fs.readFile(file(1))).includes(Buffer.from('ABC123')),false);
  assert.deepEqual((await store.list('other-host'))[0],{slot:1,empty:false,broken:true});
  for(const summary of [
    {...d.summary,roomCode:'bad code'}, {...d.summary,playerCount:0}, {...d.summary,playerCount:'3'},
    {...d.summary,floors:[{number:1,game:'poker'}]},
    {...d.summary,floors:[{number:1,game:'poker'},{number:1,game:'riichi'}]},
    {...d.summary,floors:[{number:1,game:'mystery'},{number:2,game:'riichi'}]},
    {...d.summary,floors:[{number:1,game:'poker'},{number:2,game:'pool'}]}
  ])await assert.rejects(()=>store.write(2,{...d,summary}),{code:'SAVE_BROKEN'});
  assert.deepEqual((await store.list(ownerUid))[1],empty[1]);
});

test('saving again needs explicit overwrite permission and cannot cross owner identities',async t=>{
  const {store,file}=await make(t);
  const a=fixtureData();await store.write(2,a);
  const original=await fs.readFile(file(2));
  const updated={...a,savedAt:a.savedAt+1};
  await assert.rejects(()=>store.write(2,updated),{code:'SAVE_EXISTS'});
  await assert.rejects(()=>store.write(2,updated,{overwrite:'true'}),{code:'SAVE_EXISTS'});
  assert.deepEqual(await fs.readFile(file(2)),original);
  const other='other-host';
  await assert.rejects(()=>store.read(2,other),{code:'SAVE_OWNER'});
  await assert.rejects(()=>store.write(2,fixtureData(other),{overwrite:true}),{code:'SAVE_OWNER'});
  assert.deepEqual(await store.list(other),[empty[0],{slot:2,empty:false,broken:true},empty[2]]);
  await store.write(2,updated,{overwrite:true});
  assert.deepEqual(await store.read(2,ownerUid),updated);
});

test('invalid versions, owner fields, slots and overlarge payloads never write',async t=>{
  const {store,root}=await make(t);
  const d=fixtureData();
  for(const invalid of [0,4,'2','../slot-2',null,NaN,1.5]){
    await assert.rejects(()=>store.write(invalid,d),{code:'SAVE_SLOT'});
    await assert.rejects(()=>store.read(invalid,ownerUid),{code:'SAVE_SLOT'});
  }
  await assert.rejects(()=>store.list(''),{code:'SAVE_OWNER'});
  await assert.rejects(()=>store.list('a\u0000b'),{code:'SAVE_OWNER'});
  await assert.rejects(()=>store.write(1,{...d,version:999}),{code:'SAVE_BROKEN'});
  await assert.rejects(()=>store.write(1,{...d,owner:{...d.owner,playerToken:''}}),{code:'SAVE_BROKEN'});
  await assert.rejects(()=>store.write(1,{...d,club:null}),{code:'SAVE_BROKEN'});
  const cyclic={...d};cyclic.self=cyclic;
  await assert.rejects(()=>store.write(1,cyclic),{code:'SAVE_BROKEN'});
  await assert.rejects(()=>store.write(1,{...d,snapshot:{large:'x'.repeat(16*1024*1024)}}),{code:'SAVE_TOO_LARGE'});
  await assert.rejects(()=>fs.access(root),{code:'ENOENT'});
});

test('damaged and unsupported slots do not hide other slots and require repair confirmation',async t=>{
  const {store,safe,file}=await make(t);
  const d=fixtureData();await store.write(1,d);
  await fs.writeFile(file(2),Buffer.from('invalid encrypted data'));
  await fs.writeFile(file(3),safe.encryptString(JSON.stringify({...d,version:77,owner:{...d.owner,clientUid:'other-host'}})));
  const listed=await store.list(ownerUid);
  assert.equal(listed[0].summary.game,'riichi');
  assert.deepEqual(listed.slice(1),[2,3].map(slot=>({slot,empty:false,broken:true})));
  await assert.rejects(()=>store.read(2,ownerUid),{code:'SAVE_BROKEN'});
  await assert.rejects(()=>store.write(2,d),{code:'SAVE_EXISTS'});
  await assert.rejects(()=>store.write(3,d,{overwrite:true}),{code:'SAVE_OWNER'});
  await store.write(2,d,{overwrite:true});assert.deepEqual(await store.read(2,ownerUid),d);
  assert.deepEqual(await store.read(1,ownerUid),d);
});

test('no plaintext fallback on unsupported, failed, or unavailable system encryption',async t=>{
  const {tmp,store,safe,file}=await make(t);
  await store.write(2,fixtureData());const original=await fs.readFile(file(2));
  for(const stub of [
    {...safe,isEncryptionAvailable:()=>false},
    {...safe,encryptString:()=>{throw Error('access denied');}},
    {...safe,encryptString:plain=>Buffer.from(plain)},
    {...safe,getSelectedStorageBackend:()=> 'basic_text'}
  ]){
    const broken=createSaveStore(tmp,stub);
    await assert.rejects(()=>broken.write(2,fixtureData(),{overwrite:true}),{code:'SAVE_UNAVAILABLE'});
    assert.deepEqual(await fs.readFile(file(2)),original);
  }
});

test('uses the async Electron result shape and never falls back after async denial',async t=>{
  const {tmp,safe}=await make(t);let calls=0;
  const deniedSync=()=>{throw Error('unexpected synchronous API call');};
  const api={isEncryptionAvailable:deniedSync,encryptString:deniedSync,decryptString:deniedSync,
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async plain=>{calls++;return safe.encryptString(plain);},
    decryptStringAsync:async bytes=>({result:safe.decryptString(bytes),shouldReEncrypt:false})};
  const asyncStore=createSaveStore(tmp,api);
  const d=fixtureData();await asyncStore.write(3,d);
  assert.deepEqual(await asyncStore.read(3,ownerUid),d);assert.equal(calls,1);
  const denied=createSaveStore(tmp,{...api,isAsyncEncryptionAvailable:async()=>false});
  await assert.rejects(()=>denied.read(3,ownerUid),{code:'SAVE_UNAVAILABLE'});
  await assert.rejects(()=>denied.list(ownerUid),{code:'SAVE_UNAVAILABLE'});
});

test('parallel first writes cannot silently overwrite; published file is complete',async t=>{
  const {tmp,store,safe,root}=await make(t);
  const peer=createSaveStore(tmp,safe);
  const a=fixtureData(),b={...a,savedAt:a.savedAt+1};
  const results=await Promise.allSettled([store.write(2,a),peer.write(2,b)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const rejected=results.find(r=>r.status==='rejected');assert.equal(rejected.reason.code,'SAVE_EXISTS');
  const actual=await peer.read(2,ownerUid);
  assert.ok(actual.savedAt===a.savedAt||actual.savedAt===b.savedAt);
  assert.deepEqual(await fs.readdir(root),['slot-2.holdlab']);
});

test('storage folder does not follow a redirected parent for the three slots',async t=>{
  const {tmp,root,store}=await make(t);
  const outside=path.join(tmp,'other-directory');await fs.mkdir(outside);
  try { await fs.symlink(outside,root,process.platform==='win32'?'junction':'dir'); }
  catch (error) { if(['EPERM','EACCES','ENOSYS'].includes(error.code)){t.skip('test platform disallows symlinks');return;}throw error; }
  await assert.rejects(()=>store.write(2,fixtureData()),{code:'SAVE_IO'});
  await assert.rejects(()=>store.list(ownerUid),{code:'SAVE_IO'});
  assert.deepEqual(await fs.readdir(outside),[]);
});

test('oversized on-disk entry is isolated without asking safeStorage to decrypt it',async t=>{
  const {tmp,store,safe,file}=await make(t);
  await store.write(1,fixtureData());
  const tooLarge=await fs.open(file(2),'w');
  try { await tooLarge.truncate(32*1024*1024); } finally { await tooLarge.close(); }
  let decryptions=0;
  const observed=createSaveStore(tmp,{...safe,decryptString(bytes){decryptions++;return safe.decryptString(bytes);}});
  const entries=await observed.list(ownerUid);
  assert.equal(decryptions,1);
  assert.equal(entries[0].empty,false);
  assert.deepEqual(entries[1],{slot:2,empty:false,broken:true});
  await assert.rejects(()=>observed.read(2,ownerUid),{code:'SAVE_BROKEN'});
  assert.equal(decryptions,1);
});


test('remove is idempotent for empty slots and clears only an owned or broken regular file',async t=>{
  const {tmp,root,safe,store,file}=await make(t);
  assert.deepEqual(await store.remove(1,ownerUid),empty);
  await assert.rejects(()=>fs.access(root),{code:'ENOENT'});
  for(const invalid of [0,4,'2',null,NaN])await assert.rejects(()=>store.remove(invalid,ownerUid),{code:'SAVE_SLOT'});
  await assert.rejects(()=>store.remove(2,'\u0000'),{code:'SAVE_OWNER'});
  const other='other-host';
  await store.write(1,fixtureData(other));
  await store.write(2,fixtureData());
  await fs.writeFile(file(3),Buffer.from('damaged archive'));
  await assert.rejects(()=>store.remove(1,ownerUid),{code:'SAVE_OWNER'});
  // A private owner marker in an unsupported but readable checkpoint is still protected.
  await fs.writeFile(file(1),safe.encryptString(JSON.stringify({...fixtureData(other),version:99})));
  await assert.rejects(()=>store.remove(1,ownerUid),{code:'SAVE_OWNER'});
  assert.deepEqual((await store.remove(3,ownerUid))[2],empty[2]);
  const result=await store.remove(2,ownerUid);
  assert.deepEqual(result,[{slot:1,empty:false,broken:true},empty[1],empty[2]]);
  const reopened=createSaveStore(tmp,safe);
  assert.deepEqual(await reopened.list(ownerUid),result);
  await assert.rejects(()=>reopened.read(2,ownerUid),{code:'SAVE_NOT_FOUND'});
  assert.deepEqual(await reopened.remove(2,ownerUid),result);
  assert.deepEqual(await fs.readdir(root),['slot-1.holdlab']);
});

test('remove refuses slot symlinks, directory targets and a redirected save directory',async t=>{
  const {tmp,root,store,file}=await make(t);
  await fs.mkdir(root);
  await fs.mkdir(file(2));
  await assert.rejects(()=>store.remove(2,ownerUid),{code:'SAVE_IO'});
  const outside=path.join(tmp,'other-directory');
  await fs.mkdir(outside);
  const target=path.join(outside,'untouched.txt');
  await fs.writeFile(target,'keep');
  try { await fs.symlink(outside,file(3),process.platform==='win32'?'junction':'dir'); }
  catch(error){ if(['EPERM','EACCES','ENOSYS'].includes(error.code)){t.skip('test platform disallows symlinks');return;}throw error; }
  await assert.rejects(()=>store.remove(3,ownerUid),{code:'SAVE_IO'});
  assert.equal((await fs.lstat(file(3))).isSymbolicLink(),true);
  assert.equal(await fs.readFile(target,'utf8'),'keep');
  const relocated=path.join(tmp,'original-saves');
  await fs.rename(root,relocated);
  await fs.symlink(outside,root,process.platform==='win32'?'junction':'dir');
  await assert.rejects(()=>store.remove(1,ownerUid),{code:'SAVE_IO'});
  assert.deepEqual(await fs.readdir(outside),['untouched.txt']);
});

test('writes and deletions share a mutex across stores rooted at the same directory',async t=>{
  const {tmp,safe,store}=await make(t);
  const entered=Promise.withResolvers();
  const release=Promise.withResolvers();
  const delayed=createSaveStore(tmp,{
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async text=>{entered.resolve();await release.promise;return safe.encryptString(text);},
    decryptStringAsync:async bytes=>({result:safe.decryptString(bytes)})
  });
  const first=delayed.write(1,fixtureData());
  await entered.promise;
  let resolved=false;
  const competing=store.remove(1,'other-id').finally(()=>{resolved=true;});
  // Attach before releasing so a rejection cannot become unhandled.
  const refused=assert.rejects(competing,{code:'SAVE_OWNER'});
  await yieldEventLoop();
  try { assert.equal(resolved,false); }
  finally { release.resolve(); }
  await first;
  await refused;
  assert.equal((await store.read(1,ownerUid)).owner.clientUid,ownerUid);
  assert.deepEqual(await store.remove(1,ownerUid),empty);
});

test('a file externally replaced during deletion is not mistaken for the authenticated checkpoint',async t=>{
  const {tmp,safe,store,file}=await make(t);
  await store.write(2,fixtureData());
  const replacement=fixtureData('new-owner');
  const replacementBytes=safe.encryptString(JSON.stringify(replacement));
  const changing=createSaveStore(tmp,{
    isAsyncEncryptionAvailable:async()=>true,
    encryptStringAsync:async text=>safe.encryptString(text),
    decryptStringAsync:async bytes=>{
      const target=file(2),temp=path.join(tmp,'changed.holdlab');
      await fs.writeFile(temp,replacementBytes);
      await fs.rename(temp,target);
      return {result:safe.decryptString(bytes)};
    }
  });
  await assert.rejects(()=>changing.remove(2,ownerUid),{code:'SAVE_CHANGED'});
  assert.deepEqual(await store.read(2,'new-owner'),replacement);
});
