'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');

// Only the main process reads the public game-client policy credentials.
function loadEos(directory, profile) {
  const exe = path.join(directory, 'HoldLabEOS.exe');
  try {
    for (const file of [exe, path.join(directory, 'EOSSDK-Win64-Shipping.dll')]) {
      if (!fs.statSync(file).isFile()) return null;
    }
    // A friend build pins both ends to the same deployment, even on a PC
    // with a stale development profile. Normal builds use the local profile.
    const bundled = path.join(directory, 'game-client.json');
    const file = fs.existsSync(bundled) ? bundled : path.join(profile, 'eos.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const config = {};
    for (const key of ['productId','sandboxId','deploymentId','clientId','clientSecret']) {
      if (typeof raw[key] !== 'string' || !raw[key].trim() || raw[key].length > 512) return null;
      config[key] = raw[key].trim();
    }
    return { exe, config };
  } catch { return null; }
}

// A session owns one child and its sockets. Never route data from a previous
// generation into a new room, even if it has the same six-character code.
class EosTunnel {
  constructor({ load, onStatus, launch = spawn, timeout = 65000 }) {
    Object.assign(this, { load, onStatus, launch, timeout });
  }
  stop() { this.session?.finish(); }
  start(role, { roomCode, roomPort }) {
    this.stop();
    const setup = this.load();
    if (!setup) return Promise.resolve({ ok:false, error:'EOS 组件或配置缺失，请双方改选 EasyTier' });
    const host = role === 'host';
    if (!/^[A-Z0-9]{6}$/.test(roomCode) || (host && (!Number.isInteger(roomPort) || roomPort<1 || roomPort>65535))) {
      return Promise.resolve({ ok:false, error:'EOS 房间参数无效' });
    }
    return new Promise(resolve => {
      const sockets = new Map();
      let child, listener, buffer = '', ready = false, done = false;
      const report = (state, error) => {
        const status = { role, roomCode, mode:'eos', state, error };
        this.status = status;
        this.onStatus(status);
        return status;
      };
      const timer = setTimeout(() => finish('EOS 连接超时，请检查网络和房间号，或双方切换至 EasyTier'), this.timeout);
      const finish = error => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.session = null;
        listener?.close();
        for (const socket of sockets.values()) socket.destroy();
        sockets.clear();
        child?.stdin?.end();
        if (child && child.exitCode == null) setTimeout(() => { if (child.exitCode == null) child.kill(); }, 2500).unref();
        resolve({ ...report(error ? 'error' : 'idle', error), ok:false, error:error || 'EOS 连接已取消' });
      };
      this.session = { finish };
      report('starting');
      const fail = () => finish('EOS 通道异常，请检查组件、项目配置和网络，或双方切换至 EasyTier');
      const send = msg => {
        if (done) return;
        if (child.stdin.writableLength > 4194304) return fail();
        child.stdin.write(JSON.stringify(msg)+'\n');
      };
      const bind = (peer, socket, streamId) => {
        socket.streamId = streamId;
        sockets.set(peer, socket);
        socket.setNoDelay(true);
        socket.on('data', bytes => {
          if (sockets.get(peer) !== socket) return;
          for (let i=0; i<bytes.length; i+=16384) send({ type:'data', peer, streamId, data:bytes.subarray(i,i+16384).toString('base64') });
        });
        socket.on('error', () => socket.destroy());
        socket.on('close', () => {
          if (sockets.get(peer) !== socket) return;
          sockets.delete(peer);
          send({type:'close',peer,streamId});
        });
      };
      const connected = () => {
        if (done) return listener?.close();
        clearTimeout(timer);
        const localPort = listener?.address().port;
        resolve({ ...report('ready'), ok:true, ...(host ? {} : { localPort, localUrl:`ws://127.0.0.1:${localPort}` }) });
      };
      const receive = ({type, peer, streamId, data, message}) => {
        // Do not surface arbitrary SDK / child diagnostics to the renderer.
        if (type === 'error') {
          if (message === 'EOS room code not found') return finish('未找到 EOS 房间，请检查房号及双方的线路选择');
          if (String(message).startsWith('More than one EOS lobby')) return finish('EOS 房号冲突，请房主重新开桌');
          if (/EOS_(NoConnection|TimedOut|ServiceFailure)|timed out/i.test(message)) return finish('无法连接 Epic 服务，请检查网络或稍后重试');
          if (/EOS_(AccessDenied|MissingPermissions|InvalidAuth|InvalidCredentials|Auth_InvalidClient)/i.test(message)) return finish('Epic 授权失败，请检查客户端策略及部署配置');
          if (/login|device id|credential/i.test(message)) return finish('EOS 设备登录失败，请检查网络和客户端授权');
          if (/^EOS (create lobby|publish room code)/i.test(message)) return finish('已登录 Epic，但创建或发布大厅失败，请检查 Lobbies 权限');
          return fail();
        }
        if (type === 'ready' && !ready) {
          ready = true;
          if (host) return connected();
          listener = net.createServer(socket => {
            if (done || sockets.size) return socket.destroy();
            const streamId = randomBytes(16).toString('hex');
            bind('host',socket,streamId);
            send({type:'open',peer:'host',streamId});
          });
          listener.on('error',fail);
          listener.listen(0,'127.0.0.1',connected);
          return;
        }
        if (!ready || typeof peer !== 'string' || !peer || peer.length>128) return fail();
        if (typeof streamId !== 'string' || !(host ? /^[a-f0-9]{64}$/ : /^[a-f0-9]{32}$/).test(streamId)) return fail();
        const socket = sockets.get(peer);
        // A peer can reconnect before the old pipe's pending close/data drains.
        if (type !== 'open' && socket?.streamId !== streamId) return;
        if (type==='open' && !host && peer==='host') return;
        if (type==='open' && host) {
          if (!socket && sockets.size>=32) return send({type:'close',peer,streamId});
          socket?.destroy();
          bind(peer,net.connect(roomPort,'127.0.0.1'),streamId);
        } else if (type==='close') {
          sockets.delete(peer);
          socket?.destroy();
        } else if (type==='data') {
          if (!socket) return;
          if (typeof data!=='string' || data.length>21848 || socket.writableLength>2097152) return socket.destroy();
          socket.write(Buffer.from(data,'base64'));
        } else fail();
      };
      try {
        child = this.launch(setup.exe, [], { windowsHide:true, stdio:['pipe','pipe','ignore'], cwd:path.dirname(setup.exe) });
        child.on('error',fail).on('exit',fail);
        child.stdin.on('error',fail);
        child.stdout.on('error',fail).setEncoding('utf8').on('data', chunk => {
          buffer += chunk;
          let end;
          while (!done && (end=buffer.indexOf('\n'))>=0) {
            try { receive(JSON.parse(buffer.slice(0,end))); } catch { fail(); }
            buffer = buffer.slice(end+1);
          }
          if (buffer.length>32768) fail();
        });
        send({type:'start',role,roomCode,config:setup.config});
      } catch { fail(); }
    });
  }
}
module.exports = { EosTunnel, loadEos };
