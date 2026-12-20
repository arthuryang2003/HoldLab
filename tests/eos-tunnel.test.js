'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const { createInterface } = require('node:readline');
const WebSocket = require('ws');
const { RoomServer } = require('../src/server/roomServer');
const { EosTunnel, loadEos } = require('../src/main/eosTunnel');
const load = () => ({ exe:'test.exe', config:{ clientSecret:'test-only' } });
test('friend build pins the restricted game client without copying extra profile data', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const pack = require('../scripts/pack-friend-eos');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'holdlab-eos-test-'));
  const original = process.env.APPDATA;
  t.after(()=>{
    if (original === undefined) delete process.env.APPDATA; else process.env.APPDATA = original;
    fs.rmSync(root,{recursive:true,force:true});
  });
  process.env.APPDATA = root;
  const profile = path.join(root,'HoldLab');
  const runtime = path.join(root,'resources','eos');
  fs.mkdirSync(profile);fs.mkdirSync(runtime,{recursive:true});
  for(const file of ['HoldLabEOS.exe','EOSSDK-Win64-Shipping.dll']) fs.writeFileSync(path.join(runtime,file),'fixture');
  const build = () => pack({appOutDir:root,electronPlatformName:'win32'});
  await assert.rejects(build,/Missing EOS/);
  const config = {productId:'test',sandboxId:'dev',deploymentId:'test-room',clientId:'game',clientSecret:'fixture'};
  const local = path.join(profile,'eos.json');
  fs.writeFileSync(local,JSON.stringify({...config,unrelated:'do-not-ship'}));
  assert.deepEqual(loadEos(runtime,profile).config,config);
  await build();
  const bundled = path.join(runtime,'game-client.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(bundled,'utf8')),config);
  fs.unlinkSync(local);
  assert.deepEqual(loadEos(runtime,profile).config,config);
  fs.writeFileSync(local,JSON.stringify({...config,deploymentId:'old'}));
  assert.deepEqual(loadEos(runtime,profile).config,config);
  await assert.rejects(build,/clean output/);
  fs.writeFileSync(bundled,'{}');
  assert.equal(loadEos(runtime,profile),null);
});
function child() {
  const proc = Object.assign(new EventEmitter(), {stdin:new PassThrough(), stdout:new PassThrough(), exitCode:null});
  proc.stdin.on('end', () => { proc.exitCode=0; proc.emit('exit',0); });
  proc.kill = () => proc.stdin.end();
  proc.emitMessage = m => proc.stdout.write(JSON.stringify(m)+'\n');
  return proc;
}
test('EOS missing installation, timeout, cancellation and late callbacks fail closed', async () => {
  assert.equal(loadEos(__dirname,__dirname),null);
  const pending = [];
  const statuses = [];
  const tunnel = new EosTunnel({load, launch:()=>{const p=child();pending.push(p);return p;},timeout:30,onStatus:s=>statuses.push(s)});
  const start=()=>tunnel.start('client',{roomCode:'ABC234'});
  const old=start();
  const current=start();
  pending[0].emitMessage({type:'ready'});
  assert.equal((await old).ok,false);
  assert.match((await current).error,/超时/);
  assert.equal(tunnel.session,null);
  assert(!JSON.stringify(statuses).includes('test-only'));
  const missing=start();
  pending.at(-1).emitMessage({type:'error',message:'EOS room code not found'});
  assert.match((await missing).error,/未找到 EOS 房间/);
  for (const [message, hint] of [['EOS Device ID login: EOS_NoConnection',/无法连接/], ['EOS create lobby: EOS_AccessDenied',/授权失败/], ['EOS publish room code: EOS_InvalidParameters',/发布大厅失败/]]) {
    const attempt=start();
    pending.at(-1).emitMessage({type:'error',message});
    assert.match((await attempt).error,hint);
  }
  const invalid=start();
  pending.at(-1).emitMessage({type:'error',message:'test-only'});
  assert(!JSON.stringify(await invalid).includes('test-only'));
  tunnel.load=()=>null;
  assert.equal((await start()).ok,false);
});

test('mock EOS pipes carry real WebSocket joins and private pongs to separate seats', {timeout:6000}, async t => {
  const room = new RoomServer({transport:'eos',enableP2p:true,port:0,maxSeats:3});
  const info = await room.start();
  assert.equal(room.host,'127.0.0.1');
  assert(!room.lanDiscovery);
  const bridges = new Map(), clients=[];
  t.after(async()=>{ for (const ws of clients) ws.terminate(); for(const b of bridges.values()) b.tunnel.stop(); await room.stop(); });
  async function start(id) {
    const host=id==='host';
    const p=child();
    const tunnel=new EosTunnel({load,onStatus:()=>{},launch:()=>p});
    bridges.set(id,{p,tunnel});
    createInterface({input:p.stdin}).on('line',line=>{
      const msg=JSON.parse(line);
      if (msg.type==='start') return p.emitMessage({type:'ready'});
      const remote=bridges.get(msg.peer).p;
      const link=bridges.get(host ? msg.peer : id);
      if (msg.type==='open') {
        assert.match(msg.streamId,/^[0-9a-f]{32}$/);
        link.client=msg.streamId;
        link.server=msg.streamId+'a'.repeat(32);
        p.emitMessage(msg);
      }
      assert.equal(msg.streamId,host ? link.server : link.client);
      remote.emitMessage({...msg,peer:id,streamId:host ? link.client : link.server});
    });
    const result=await tunnel.start(host?'host':'client',{roomCode:info.roomCode,roomPort:info.port});
    assert.equal(result.ok,true);
    return result.localUrl;
  }
  await start('host');
  const seen=[];
  for (let seat=0;seat<3;seat++) {
    const ws=new WebSocket(seat ? await start('p'+seat) : info.localUrl);
    clients.push(ws);
    ws.on('message', data=>{const m=JSON.parse(data);if(m.type==='pong')seen.push([seat,m.ts]);});
    await once(ws,'open');
    ws.send(JSON.stringify({type:'join',roomCode:info.roomCode,seatIndex:seat,...(!seat?{hostKey:info.hostKey}:{})}));
    const welcome=JSON.parse((await once(ws,'message'))[0]);
    assert.equal(welcome.type,'welcome',JSON.stringify(welcome));
    assert.equal(welcome.seatIndex,seat);
  }
  // Delayed messages from a prior stream must not close or corrupt this one.
  bridges.get('host').p.emitMessage({type:'close',peer:'p1',streamId:'b'.repeat(64)});
  bridges.get('p1').p.emitMessage({type:'data',peer:'host',streamId:'c'.repeat(32),data:'AAAA'});
  for(const i of [1,2]) {
    clients[i].send(JSON.stringify({type:'ping',ts:i,padding:'x'.repeat(18000)}));
    while(!seen.some(([id])=>id===i)) await once(clients[i],'message');
  }
  assert.deepEqual(seen,[[1,1],[2,2]]);
});
