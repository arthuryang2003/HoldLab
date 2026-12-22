'use strict';

const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { publicSaveSummary } = require('./roomSave');
const MAX = 16 * 1024 * 1024;
const invalid = '存档内容无效或不支持云端恢复';
const denied = '仅当前在线房主可保存云端房间';
const unverified = '云端存档无法验证，请使用原服务器和密钥';
const uid = value => typeof value === 'string' && /^HL-[A-Z0-9]{6}$/.test(value);
const code = value => typeof value === 'string' && /^[0-9A-Z]{6}$/.test(value);

// The gateway retains a deployment key, never a directory of player saves.
function header(data) {
  return { version: 1, cloud: true, owner: { clientUid: data.owner.clientUid },
    savedAt: data.savedAt, summary: publicSaveSummary(data.summary) };
}
function seal(key, data, source) {
  const meta = header(data);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(meta)));
  const plain = Buffer.from(JSON.stringify({ data, source }));
  if (plain.length > MAX) throw Error(invalid);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { ...meta, sealed: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64') };
}
function open(key, envelope) {
  if (envelope.version !== 1 || typeof envelope.sealed !== 'string') throw Error(invalid);
  const bytes = Buffer.from(envelope.sealed, 'base64');
  if (bytes.length <= 28 || bytes.length > MAX + 28 || bytes.toString('base64') !== envelope.sealed) throw Error(invalid);
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  decipher.setAAD(Buffer.from(JSON.stringify(header(envelope))));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}

function archiveHandler({ key, rooms, restore, authorized }) {
  if (key && (!Buffer.isBuffer(key) || key.length !== 32)) throw Error('Invalid HOLDLAB_SAVE_KEY');
  let transfers = 0;
  return async (req, res) => {
    const saving = req.url === '/save';
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const fail = (status, message) => { res.writeHead(status, { Connection: 'close' }); res.end(JSON.stringify({ ok: false, message })); };
    if (!key) return fail(503, '服务器尚未配置存档密钥');
    const limit = saving ? 4096 : 24 * 1024 * 1024 + 65536;
    const length = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(length) || length < 2 || length > limit || req.headers.origin ||
        req.headers['content-type']?.split(';')[0] !== 'application/json') return fail(400, invalid);
    if (transfers >= 4) return fail(503, '服务器房间已满');
    transfers++;
    const timeout = setTimeout(() => req.destroy(), 20000);
    try {
      const chunks = [];
      let received = 0;
      for await (const chunk of req) {
        received += chunk.length;
        if (received > limit) return fail(413, invalid);
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || !authorized(body) || !uid(body.ownerUid)) return fail(403, denied);
      if (saving) {
        const room = rooms.get(body.roomCode);
        if (!room || room.roomId !== body.roomId || room.roomClosing || !body.playerToken ||
            room._currentHost()?.playerToken !== body.playerToken || room._currentHost()?.clientUid !== body.ownerUid) return fail(403, denied);
        let data;
        try { data = room.exportCloudCheckpoint(body.ownerUid, body.playerToken); }
        catch { return fail(409, '请等电梯到站、桌球停稳后再保存'); }
        const source = { resumeFrom: [room.roomId, ...(room.archiveSource?.resumeFrom || [])].slice(0, 32),
          localSourceCode: room.archiveSource?.localSourceCode };
        return res.end(JSON.stringify({ ok: true, data: seal(key, data, source) }));
      }
      let data = body.data, source;
      if (data?.owner?.clientUid !== body.ownerUid) return fail(403, invalid);
      if (data.cloud === true) {
        try { ({ data, source } = open(key, data)); }
        catch { return fail(400, unverified); }
      } else {
        if (length > MAX + 1024 || data.cloud !== undefined || !code(data.snapshot?.roomCode)) return fail(400, invalid);
        // An uploaded local checkpoint cannot nominate cloud instances as token sources.
        source = { localSourceCode: data.snapshot.roomCode };
      }
      if (data.owner.clientUid !== body.ownerUid) return fail(403, invalid);
      const info = await restore(data, source);
      if (!info) return fail(409, '服务器房间已满');
      res.end(JSON.stringify({ ok: true, info }));
    } catch { if (!res.destroyed && !res.headersSent) fail(400, invalid); }
    finally { clearTimeout(timeout); transfers--; }
  };
}
module.exports = { archiveHandler };
