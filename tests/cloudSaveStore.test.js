'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { createSaveStore, MAX_CLOUD_PLAIN } = require('../src/main/saveStore');
const { createCloudSaves } = require('../src/main/cloudSaves');

const ownerUid = 'HL-ABC123';
const otherUid = 'HL-DEF456';
const scope = { roomId:'room-0123456789ab', roomCode:'ABC234', ownerUid,
  playerToken:'01234567-89ab-4def-8abc-0123456789ab' };
const restoredInfo = { roomId:'room-123456789abc', roomCode:'DEF567', playerToken:'01234567-89ab-4def-9abc-0123456789ab',
  nickname:'房主 A', avatar:'fox', walkEnabled:true, flatTable:false };
const summary = { game:'poker', floorNumber:1, floorCount:1, phase:'preflop', roomCode:scope.roomCode, playerCount:2 };
const savedAt = 1760000000000;
const privateText = 'Player B: private token, hole cards and unseen deck';
const sealed = 'aGVsbG8gd29ybGQh'; // Fixture stands in for opaque bytes from the gateway.
const cloudData = { version:1, cloud:true, owner:{clientUid:ownerUid}, savedAt, summary, sealed };
const localData = { version:1, owner:{ clientUid:ownerUid, nickname:'房主 A', avatar:'fox', playerToken:scope.playerToken },
  savedAt, summary, snapshot:{ privateText, streetBet:80, lastSpent:60 }, club:{ floors:[] } };
const empty = [1,2,3].map(slot => ({ slot, empty:true }));

async function makeStore(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'holdlab-cloud-save-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  const key = randomBytes(32);
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync(text) {
      const iv = randomBytes(12);
      const enc = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([enc.update(text, 'utf8'), enc.final()]);
      return Buffer.concat([iv, enc.getAuthTag(), data]);
    },
    async decryptStringAsync(bytes) {
      const dec = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      dec.setAuthTag(bytes.subarray(12, 28));
      return { result:Buffer.concat([dec.update(bytes.subarray(28)), dec.final()]).toString('utf8') };
    }
  };
  return { store:createSaveStore(dir, storage), reopen:() => createSaveStore(dir, storage), storage,
    file:slot => path.join(dir, 'saves', `slot-${slot}.holdlab`) };
}

async function gateway(t, listener, options) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const call = { method:req.method, url:req.url, type:req.headers['content-type'], body:text ? JSON.parse(text) : null };
      calls.push(call);
      listener(call, res);
    });
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `ws://127.0.0.1:${server.address().port}/`;
  return { calls, url, remote:createCloudSaves(() => url, options) };
}

function reply(res, result, status = 200) {
  res.writeHead(status, {'Content-Type':'application/json'});
  res.end(JSON.stringify(result));
}

function privateLeak(value) {
  for (const secret of [privateText, 'snapshot', 'sealed', sealed, scope.playerToken]) {
    assert.equal(JSON.stringify(value).includes(secret), false, secret);
  }
}

test('sealed cloud save uses the existing slots and returns only public, owner-scoped metadata', async t => {
  const { store, reopen, storage, file } = await makeStore(t);
  const { calls, remote } = await gateway(t, (call, res) => {
    assert.equal(call.url, '/save');
    reply(res, {ok:true,data:{...cloudData, owner:{clientUid:ownerUid, privateText}, summary:{...summary, privateText}, privateText}});
  });
  const data = await remote.save({...scope, address:'ws://should-not-be-used.invalid', extra:privateText});
  assert.deepEqual(calls, [{method:'POST',url:'/save',type:'application/json',body:scope}]);
  const item = await store.write(2, data, {ownedOnly:true});
  assert.deepEqual(item, {slot:2,empty:false,savedAt,summary,cloud:true});
  privateLeak(item);
  const savedFile = await fs.readFile(file(2));
  assert.equal(savedFile.includes(Buffer.from(sealed)), false);
  assert.equal(savedFile.includes(Buffer.from(scope.roomCode)), false);
  const decrypted = JSON.parse((await storage.decryptStringAsync(savedFile)).result);
  assert.deepEqual(decrypted, cloudData);
  assert.deepEqual(await reopen().read(2, ownerUid), cloudData);
  assert.deepEqual(await reopen().list(ownerUid, {ownedOnly:true}), [empty[0],item,empty[2]]);
  assert.deepEqual(await reopen().list(otherUid, {ownedOnly:true}), empty);
  await assert.rejects(() => reopen().read(2, otherUid), {code:'SAVE_OWNER'});
  await assert.rejects(() => reopen().remove(2, otherUid, {ownedOnly:true}), {code:'SAVE_OWNER'});
  await assert.rejects(() => reopen().write(2, {...cloudData, owner:{clientUid:otherUid}}, {overwrite:true}), {code:'SAVE_OWNER'});
  await assert.rejects(() => reopen().write(2, cloudData), {code:'SAVE_EXISTS'});
  await fs.writeFile(file(3), Buffer.from('unreadable'));
  await assert.rejects(() => reopen().remove(3, ownerUid, {ownedOnly:true}), {code:'SAVE_OWNER'});
  await assert.rejects(() => reopen().write(3, cloudData, {ownedOnly:true,overwrite:true}), {code:'SAVE_OWNER'});
  assert.deepEqual(await reopen().remove(2, ownerUid, {ownedOnly:true}), empty);
});

test('cloud restore sends only the requested local or sealed archive and projects only own connection info', async t => {
  const { store } = await makeStore(t);
  const { calls, url, remote } = await gateway(t, (call,res) => {
    assert.equal(call.url,'/restore');
    reply(res, { ok:true, info:{...restoredInfo, snapshot:{privateText}, guestToken:privateText, wsUrl:'ws://untrusted.invalid'}, privateText });
  });
  await store.write(1, localData);
  await store.write(2, cloudData);
  for (const slot of [1,2]) {
    const data = await store.read(slot, ownerUid);
    const info = await remote.restore(ownerUid, data);
    assert.deepEqual(info, {...restoredInfo, cloud:{},wsUrl:url,fromSave:true});
    privateLeak(info);
  }
  assert.deepEqual(calls, [localData,cloudData].map(data => ({method:'POST',url:'/restore',type:'application/json',body:{ownerUid,data}})));
  await assert.rejects(() => remote.restore(otherUid, cloudData), /原房主/);
  await assert.rejects(() => remote.save({...scope,playerToken:''}), /无效/);
  assert.equal(calls.length, 2);
});

test('only valid sealed archives may use the larger cloud budget', async t => {
  const { store, storage, file } = await makeStore(t);
  const larger = 'a'.repeat(17 * 1024 * 1024);
  await store.write(1, {...cloudData,sealed:larger});
  assert.equal((await store.read(1, ownerUid)).sealed.length, larger.length);
  await assert.rejects(() => store.write(2, {...localData,snapshot:{larger}}), {code:'SAVE_TOO_LARGE'});
  await fs.writeFile(file(2), await storage.encryptStringAsync(JSON.stringify({...localData,snapshot:{larger}})));
  await assert.rejects(() => store.read(2, ownerUid), {code:'SAVE_BROKEN'});
  await assert.rejects(() => store.write(3, {...cloudData,sealed:'a'.repeat(MAX_CLOUD_PLAIN)}), {code:'SAVE_TOO_LARGE'});
  for (const invalid of [
    {...cloudData,version:42}, {...cloudData,cloud:false}, {...cloudData,sealed:''}, {...cloudData,sealed:'AB=='},
    {...cloudData,sealed:'YQ=\n'}, {...cloudData,sealed:'bad_'}, {...cloudData,snapshot:{}},
    {...cloudData,owner:{}}, {...cloudData,summary:{privateText}}
  ]) await assert.rejects(() => store.write(3, invalid), {code:'SAVE_BROKEN'});
  assert.deepEqual((await store.list(ownerUid))[2], empty[2]);
});

test('cloud gateway refuses redirects, invalid and oversized replies; does not store rejected data', async t => {
  let mode = 'redirect';
  const { calls, remote } = await gateway(t, (call, res) => {
    if (mode === 'redirect') {
      res.writeHead(307, {Location:'/stolen'});
      return res.end();
    }
    if (mode === 'denied') return reply(res,{ok:false,message:'仅当前在线房主可保存云端房间'},403);
    if (mode === 'private-error') return reply(res,{ok:false,message:privateText},500);
    if (mode === 'wrong-owner') return reply(res,{ok:true,data:{...cloudData,owner:{clientUid:otherUid}}});
    if (mode === 'bad-restore') return reply(res,{ok:true,info:{...restoredInfo,roomCode:'invalid'}});
    if (mode === 'oversized') {
      res.writeHead(200, {'Content-Length':MAX_CLOUD_PLAIN + 128 * 1024});
      return res.end();
    }
    res.end('{no json');
  });
  await assert.rejects(() => remote.save(scope), /重定向/);
  assert.deepEqual(calls.map(call => call.url), ['/save']);
  mode = 'denied'; await assert.rejects(() => remote.save(scope), /仅当前在线房主/);
  mode = 'private-error'; await assert.rejects(() => remote.save(scope), /无效数据/);
  mode = 'wrong-owner'; await assert.rejects(() => remote.save(scope), /无效数据/);
  mode = 'bad-restore'; await assert.rejects(() => remote.restore(ownerUid, cloudData), /无效数据/);
  mode = 'oversized'; await assert.rejects(() => remote.save(scope), /无效数据/);
  mode = 'invalid'; await assert.rejects(() => remote.save(scope), /无效数据/);
  const insecure = createCloudSaves(() => 'ws://example.invalid');
  await assert.rejects(() => insecure.save(scope), /网关无效/);
});

test('cloud gateway bounds replies without a Content-Length header', async t => {
  const { remote } = await gateway(t, (_call,res) => {
    res.writeHead(200, {'Content-Type':'application/json'});
    const chunk = Buffer.alloc(1024 * 1024, 0x20);
    for (let i = 0; i < 26; i++) res.write(chunk);
    res.end();
  });
  await assert.rejects(() => remote.save(scope), /无效数据/);
});

test('cloud gateway POST timeout applies even when a response trickles', async t => {
  const { remote } = await gateway(t, (_call,res) => {
    res.writeHead(200, {'Content-Type':'application/json'});
    res.write('{');
    const ticker = setInterval(() => res.write(' '), 12);
    res.on('close', () => clearInterval(ticker));
  }, {timeoutMs:135});
  await assert.rejects(() => remote.save(scope), /超时/);
});
