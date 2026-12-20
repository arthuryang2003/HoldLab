'use strict';
const { once } = require('node:events');
const WebSocket = require('ws');
const { RoomServer } = require('../server/roomServer');

// Exercise the desktop join form against a real local room and a separate WS host.
module.exports = async function networkSmoke({js,until}) {
  const room = new RoomServer({port:0,walkEnabled:true,startGame:'empty',enableP2p:false});
  const info = await room.start();
  const host = new WebSocket(info.localUrl);
  try {
    await once(host,'open');
    host.send(JSON.stringify({type:'join',roomCode:info.roomCode,hostKey:info.hostKey,clientUid:'HL-NET234',nickname:'Host',walk:true}));
    await until(()=>room.social.members.size===1,'local host did not join');
    const hostSocket = [...room.social.members.keys()][0];
    const guest = () => [...room.social.members.keys()].find(s=>s!==hostSocket);
    await js(`(async()=>{
      const enabled = await window.holdlab.eosAvailable();
      const controls = [...document.querySelectorAll('.room-transport')];
      const create=document.querySelector('#form-create .room-transport');
      const join=document.querySelector('#form-join .room-transport');
      if (controls.length!==2 || controls.some(s=>s.querySelector('[value=eos]').disabled===enabled) ||
          create.value!==(enabled?'eos':'easytier') || join.value!=='auto') throw Error('incorrect route defaults');
      const invite=document.getElementById('join-invite');
      invite.value=${JSON.stringify(info.roomCode)};
      invite.dispatchEvent(new Event('input'));
      if(!document.getElementById('join-p2p-peers').disabled) throw Error('bare code should select EOS');
      invite.value+='-'+${info.port};
      invite.dispatchEvent(new Event('input'));
      if(document.getElementById('join-p2p-peers').disabled) throw Error('port should select LAN/EasyTier');
      document.getElementById('btn-join').click();
      return true;
    })()`);
    await until(()=>guest() && js(`document.getElementById('conn-ping').title.includes('平均')`),'guest join or RTT tooltip failed');
    const first=guest();
    const identity=room.social.members.get(first).player;
    await until(()=>room.social.members.get(first)?.voiceOpus===true,'Opus negotiation failed');
    first.terminate();
    await until(()=>guest() && guest()!==first && room.social.members.get(guest()).player.clientUid===identity.clientUid,'no automatic rejoin');
    await until(()=>room.social.members.get(guest())?.voiceOpus===true,'no codec renegotiation');
    process.stdout.write('NETWORK_REJOIN_OK\n');
    await js(`document.getElementById('conn-ping').title`);
  } finally {
    host.terminate();
    await room.stop();
  }
};
