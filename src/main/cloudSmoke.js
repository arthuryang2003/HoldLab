'use strict';
const { once, on } = require('node:events');
const WebSocket = require('ws');

// Exercise either desktop form with a real second player on the same gateway.
module.exports = async function cloudSmoke({ js, until, join, getRoom, service, url }) {
  let peer, stream;
  async function openPeer() {
    peer = new WebSocket(url);
    stream = on(peer, 'message', { signal: AbortSignal.timeout(25000), close: ['close'] });
    await once(peer, 'open');
  }
  async function receive(type) {
    for (;;) {
      const { value, done } = await stream.next();
      if (done) throw Error('cloud peer disconnected');
      const msg = JSON.parse(value[0]);
      if (msg.type === type) return msg;
      if (msg.type === 'error' || msg.type === 'cloud_error') throw Error(msg.message);
    }
  }
  async function enter(roomCode, playerToken) {
    peer.send(JSON.stringify(roomCode ? { type: 'cloud_join', roomCode }
      : { type: 'cloud_create', options: { walkEnabled: true, startGame: 'empty' } }));
    const ready = await receive('cloud_ready');
    peer.send(JSON.stringify({ type: 'join', clientUid: 'HL-NET234', nickname: 'CloudPeer', walk: ready.walkEnabled,
      roomCode: ready.roomCode, hostKey: ready.hostKey, playerToken }));
    return receive('welcome');
  }
  try {
    await openPeer();
    const code = join ? (await enter()).roomCode : '';
    await js(`(()=>{
      const $ = id => document.getElementById(id);
      const mode = '${join ? 'join' : 'create'}';
      for (const prefix of ['join', 'create']) {
        const settings = $(prefix+'-network-settings');
        const roomMode = $(prefix+'-room-mode');
        if (!settings.contains(roomMode) || settings.open || roomMode.checkVisibility()) {
          throw Error(prefix+' room mode is not inside collapsed network settings');
        }
        if (roomMode.value !== 'cloud' || !$(prefix+'-local-network').hidden) {
          throw Error('cloud is not the default room mode');
        }
        if ($(prefix+'-cloud-address') || $(prefix+'-cloud-key')) throw Error('unexpected cloud credential fields');
      }
      if (mode==='join') {
        const invite = $('join-invite');
        if (!invite.checkVisibility()) throw Error('room number must be visible without opening settings');
        invite.value=${JSON.stringify(code)};
      }
      const submit = $('btn-'+mode);
      if (!submit.checkVisibility()) throw Error('submit must be visible without opening settings');
      submit.click();
    })()`);
    await until(() => js(`document.getElementById('conn-ping').title.includes('平均')`), 'cloud form did not connect');
    if (getRoom()) throw Error('unexpected local room');
    if (!join) {
      const displayed = await js(`document.getElementById('room-code-text').textContent.trim()`);
      if (!/^[A-Z0-9]{6}$/.test(displayed)) throw Error('wrong cloud invite format');
      const admitted = await enter(displayed);
      if (!admitted.playerToken) throw Error('cloud peer did not receive a reconnect token');
      const closed = once(peer, 'close');
      peer.terminate();
      await closed;
      await openPeer();
      const reconnected = await enter(displayed, admitted.playerToken);
      if (!reconnected.reconnected || reconnected.roomId !== admitted.roomId || reconnected.seatIndex !== admitted.seatIndex) {
        throw Error('cloud peer did not recover its original room and seat');
      }
    }
    process.stdout.write(`CLOUD_${join ? 'JOIN' : 'CREATE'}_OK\n`);
  } finally {
    peer?.terminate();
    await service.stop();
  }
};
