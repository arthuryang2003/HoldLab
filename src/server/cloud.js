'use strict';

const http = require('node:http');
const { once } = require('node:events');
const { WebSocketServer, WebSocket } = require('ws');
const { RoomServer } = require('./roomServer');
const { archiveHandler } = require('./cloudArchive');
const { generateRoomCode } = require('./network');
const protocol = require('../shared/protocol');

// Only expose settings from the multiplayer form. Never forward credentials,
// snapshots, listener options or engine overrides supplied by the client.
function settings(o = {}) {
  const game = protocol.clubGame(o.startGame);
  const startGame = o.startGame === 'empty' && o.walkEnabled === true ? 'empty' : game?.id || 'poker';
  return {
    cloud: true, startGame, walkEnabled: game?.supports2D === false || o.walkEnabled === true,
    flatTable: o.flatTable === true && ['riichi', 'shanghai'].includes(startGame),
    mahjongConfig: o.mahjongConfig, dealerAvatar: o.dealerAvatar,
    turnTimeLimitSec: protocol.normalizeTurnTimeLimit(o.turnTimeLimitSec),
    maxSeats: Number.isInteger(o.maxSeats) ? o.maxSeats : undefined,
    allowCoach: false, autoStart: false, offlineLeaveMs: 60000
  };
}

async function startCloud({ host = '127.0.0.1', port = 8787, accessKey, saveKey, roomCodeOnly = false, maxRooms = 32 } = {}) {
  if (roomCodeOnly !== true && (typeof accessKey !== 'string' || accessKey.trim().length < 16)) {
    throw new Error('HOLDLAB_ACCESS_KEY must contain at least 16 characters');
  }
  const rooms = new Map();
  const archive = archiveHandler({ key: saveKey, rooms, restore, authorized: body => roomCodeOnly === true || body.accessKey === accessKey });
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && (req.url === '/save' || req.url === '/restore')) return void archive(req, res);
    if (req.method === 'GET' && req.url === '/healthz') return res.end('ok\n');
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  let closing = false;
  async function remove(room) {
    if (rooms.get(room.roomCode) !== room) return;
    rooms.delete(room.roomCode);
    clearTimeout(room.creationTimeout);
    await room.stop();
  }
  async function create(options) {
    if (rooms.size >= maxRooms) return null;
    let roomCode;
    do { roomCode = generateRoomCode(); } while (rooms.has(roomCode));
    const room = new RoomServer({ ...settings(options), roomCode, onRoomEmpty: remove });
    return register(room);
  }
  async function restore(data, source) {
    if (closing || rooms.size >= maxRooms) return null;
    let roomCode = data.snapshot?.roomCode;
    while (typeof roomCode !== 'string' || !/^[A-Z0-9]{6}$/.test(roomCode) || rooms.has(roomCode)) roomCode = generateRoomCode();
    const room = RoomServer.fromSave(data, { cloud: true, roomCode, offlineLeaveMs: 60000, onRoomEmpty: remove });
    room.archiveSource = source;
    await register(room);
    const { playerToken, nickname, avatar } = data.owner;
    return { roomId: room.roomId, roomCode, playerToken, nickname, avatar,
      walkEnabled: room.walkEnabled, flatTable: !!room.social.flatTable };
  }
  async function register(room) {
    rooms.set(room.roomCode, room);
    try {
      await room.startEmbedded();
      room.creationTimeout = setTimeout(() => {
        if (!room.hostHasConnected) void remove(room);
      }, 20000);
      return room;
    } catch (error) {
      await remove(room);
      throw error;
    }
  }
  function reject(ws, message) {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'cloud_error', message }));
    ws.close(1008);
  }
  function connect(ws) {
    ws.on('error', () => {});
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    const timeout = setTimeout(() => ws.terminate(), 10000);
    ws.once('close', () => clearTimeout(timeout));
    ws.once('message', async (data, binary) => {
      try {
        if (binary || data.length > 8192) return reject(ws, '云端请求无效');
        const msg = JSON.parse(data.toString());
        if (roomCodeOnly !== true && msg?.accessKey !== accessKey) return reject(ws, '服务器访问口令错误');
        const creating = msg.type === 'cloud_create';
        if (!creating && msg.type !== 'cloud_join') return reject(ws, '云端请求无效');
        const room = creating ? await create(msg.options) : rooms.get(String(msg.roomCode).trim().toUpperCase());
        const restoringOwner = room?.archiveSource && room._currentHost()?.clientUid === msg.clientUid;
        if (!room || room.roomClosing || (!creating && !room.hostHasConnected && !restoringOwner)) {
          return reject(ws, creating ? '服务器房间已满' : '房间不存在或已关闭');
        }
        if (closing || ws.readyState !== WebSocket.OPEN) return;
        if (!room.acceptSocket(ws)) return reject(ws, '房间已关闭');
        clearTimeout(timeout);
        const joinDeadline = setTimeout(() => {
          if (ws.seatIndex == null && !room.spectators.has(ws)) ws.terminate();
        }, 15000);
        ws.once('close', () => clearTimeout(joinDeadline));
        ws.send(JSON.stringify({ type: 'cloud_ready', roomCode: room.roomCode, roomId: room.roomId,
          walkEnabled: room.walkEnabled, ...(creating ? { hostKey: room.hostKey } : {}),
          ...(room.saveCredentials?.byUid.has(msg.clientUid) ? room.archiveSource : {}) }));
      } catch {
        reject(ws, '云端请求或房间设置无效');
      }
    });
  }
  server.on('upgrade', (req, socket, head) => {
    if (closing || req.url !== '/' || wss.clients.size >= 256) return socket.destroy();
    wss.handleUpgrade(req, socket, head, connect);
  });
  server.listen(port, host);
  await once(server, 'listening');
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive || ws.bufferedAmount > 4194304) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30000);
  return {
    port: server.address().port,
    async stop() {
      if (closing) return;
      closing = true;
      clearInterval(heartbeat);
      const closed = new Promise(resolve => server.close(resolve));
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await Promise.all([...rooms.values()].map(remove));
      await closed;
    }
  };
}

module.exports = { startCloud };
if (require.main === module) {
  startCloud({ host: process.env.HOLDLAB_HOST, port: Number(process.env.HOLDLAB_PORT || 8787),
    roomCodeOnly: process.env.HOLDLAB_ROOM_CODE_ONLY === '1',
    saveKey: process.env.HOLDLAB_SAVE_KEY ? Buffer.from(process.env.HOLDLAB_SAVE_KEY, 'hex') : undefined,
    accessKey: process.env.HOLDLAB_ACCESS_KEY }).then(service => {
    console.log(`HoldLab cloud listening on port ${service.port}`);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => service.stop());
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
