'use strict';

const http = require('node:http');
const https = require('node:https');
const { MAX_CLOUD_PLAIN } = require('./saveStore');

// Allow room-archive JSON plus its small HTTP envelope, not unbounded replies.
const MAX_WIRE_BYTES = MAX_CLOUD_PLAIN + 64 * 1024;
const ROOM_ID = /^room-[0-9a-f]{12}$/;
const ROOM_CODE = /^[A-Z0-9]{6}$/;
const OWNER_UID = /^HL-[A-Z0-9]{6}$/;
const PLAYER_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Never relay arbitrary HTTP error text to the renderer, even from the fixed gateway.
const gatewayErrors = new Set([
  '云端存档无法验证，请使用原服务器和密钥',
  '存档内容无效或不支持云端恢复',
  '请等电梯到站、桌球停稳后再保存',
  '仅当前在线房主可保存云端房间',
  '服务器尚未配置存档密钥',
  '服务器房间已满'
]);
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value) && value.trim() === value;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const badReply = () => new Error('云端存档服务返回了无效数据。');

function cloudSaveScope(request) {
  if (!record(request)) throw new Error('无效的云房存档请求');
  const { roomId, roomCode, ownerUid, playerToken } = request;
  if (!matches(ROOM_ID, roomId) || !matches(ROOM_CODE, roomCode) ||
      !matches(OWNER_UID, ownerUid) || !matches(PLAYER_TOKEN, playerToken)) {
    throw new Error('无效的云房存档请求');
  }
  return { roomId, roomCode, ownerUid, playerToken };
}

function endpoint(address, route) {
  const url = new URL(address);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'wss:' && !(url.protocol === 'ws:' && local)) || url.username || url.password) {
    throw new Error('云端存档网关无效。');
  }
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = route;
  url.search = '';
  url.hash = '';
  return url;
}

function post(address, route, payload, timeoutMs) {
  const url = endpoint(address, route);
  const body = JSON.stringify(payload);
  const length = Buffer.byteLength(body);
  if (length > MAX_WIRE_BYTES) throw new Error('房间存档过大，未发送到云端。');
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Content-Length': length }
    });
    const timer = setTimeout(() => {
      finish(new Error('连接云端存档服务超时，请稍后重试。'));
      request.destroy();
    }, timeoutMs);
    let settled = false;
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    }
    request.on('error', () => finish(new Error('无法连接云端存档服务，请稍后重试。')));
    request.on('response', response => {
      if (settled) { response.destroy(); return; }
      const status = response.statusCode;
      if (status >= 300 && status < 400) {
        finish(new Error('云端存档服务拒绝重定向。'));
        response.destroy();
        return;
      }
      const declared = Number(response.headers['content-length']);
      if (declared > MAX_WIRE_BYTES) {
        finish(badReply());
        response.destroy();
        return;
      }
      const chunks = [];
      let total = 0;
      response.on('data', chunk => {
        total += chunk.length;
        if (total <= MAX_WIRE_BYTES) chunks.push(chunk);
        else {
          finish(badReply());
          response.destroy();
        }
      });
      response.on('error', () => finish(badReply()));
      response.on('aborted', () => finish(badReply()));
      response.on('end', () => {
        if (settled) return;
        let value;
        try { value = JSON.parse(Buffer.concat(chunks, total).toString('utf8')); }
        catch { return finish(badReply()); }
        if (!record(value)) return finish(badReply());
        if (value.ok === false && gatewayErrors.has(value.message)) {
          return finish(new Error(value.message));
        }
        if (status < 200 || status >= 300 || value.ok !== true) return finish(badReply());
        finish(null, value);
      });
    });
    request.end(body);
  });
}

function publicRestoreInfo(info) {
  if (!record(info)) throw badReply();
  const { roomId, roomCode, playerToken, nickname, avatar, walkEnabled, flatTable } = info;
  const cleanText = (value, limit) => typeof value === 'string' && value.length <= limit &&
    value.trim() === value && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
  if (!matches(ROOM_ID, roomId) || !matches(ROOM_CODE, roomCode) || !matches(PLAYER_TOKEN, playerToken) ||
      !cleanText(nickname, 80) || !nickname || !cleanText(avatar, 64) ||
      typeof walkEnabled !== 'boolean' || typeof flatTable !== 'boolean') throw badReply();
  // Never spread a gateway reply over IPC: a restored connection needs only its own credentials.
  return { roomId, roomCode, playerToken, nickname, avatar, walkEnabled, flatTable };
}

function createCloudSaves(gatewayAddress, { timeoutMs = 12_000 } = {}) {
  return {
    async save(request) {
      const scope = cloudSaveScope(request);
      const { data } = await post(gatewayAddress(), '/save', scope, timeoutMs);
      if (!record(data) || data.cloud !== true || data.owner?.clientUid !== scope.ownerUid) throw badReply();
      return data;
    },
    async restore(ownerUid, data) {
      if (!matches(OWNER_UID, ownerUid) || data?.owner?.clientUid !== ownerUid) {
        throw new Error('此存档仅限原房主身份恢复。');
      }
      const wsUrl = gatewayAddress();
      const { info } = await post(wsUrl, '/restore', { ownerUid, data }, timeoutMs);
      return { ...publicRestoreInfo(info), cloud: {}, wsUrl, fromSave: true };
    }
  };
}

module.exports = { createCloudSaves, cloudSaveScope };
