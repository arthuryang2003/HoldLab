'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { normalizeAddress } = require('../client/cloudRoom');

const MAX_ENTRIES = 32;
const MAX_FILE_BYTES = 64 * 1024;
const FILE_NAME = 'cloud-resume.bin';

function normalizeGatewayAddress(address) {
  return typeof address === 'string' && address.length <= 512 ? normalizeAddress(address) || null : null;
}

function scopeOf(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return null;
  const { roomId, clientUid } = request;
  const address = normalizeGatewayAddress(request.address);
  // The gateway's room instance ID is not the six-character invitation code.
  if (!address || typeof roomId !== 'string' || roomId.length !== 17 || !/^room-[0-9a-f]{12}$/.test(roomId) ||
      typeof clientUid !== 'string' || clientUid.length !== 9 || !/^HL-[0-9A-Z]{6}$/.test(clientUid)) return null;
  return { address, roomId, clientUid };
}

function isPlayerToken(value) {
  return typeof value === 'string' && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function sameScope(a, b) {
  return a.address === b.address && a.roomId === b.roomId && a.clientUid === b.clientUid;
}

function createCloudResumeStore(userDataDir, safeStorage) {
  const file = path.join(userDataDir, FILE_NAME);
  let pending = Promise.resolve();
  const asyncCrypto = typeof safeStorage?.isAsyncEncryptionAvailable === 'function' &&
    typeof safeStorage.encryptStringAsync === 'function' && typeof safeStorage.decryptStringAsync === 'function';

  function insecureBackend() {
    try { return safeStorage?.getSelectedStorageBackend?.() === 'basic_text'; }
    catch { return process.platform === 'linux'; } // This API is Linux-specific.
  }

  async function encryptionReady() {
    if (insecureBackend()) return false;
    // Use legacy methods only when the async API is absent, never when it denies access.
    const available = asyncCrypto ? await safeStorage.isAsyncEncryptionAvailable() :
      typeof safeStorage?.encryptString === 'function' && typeof safeStorage.decryptString === 'function' &&
      safeStorage.isEncryptionAvailable?.();
    return available && !insecureBackend();
  }

  async function readEntries() {
    let handle;
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_FILE_BYTES) return [];
      handle = await fs.open(file, 'r');
      if (!(await handle.stat()).isFile()) return [];
      const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (!offset || offset > MAX_FILE_BYTES) return [];
      try {
        const encrypted = bytes.subarray(0, offset);
        const plain = asyncCrypto ? (await safeStorage.decryptStringAsync(encrypted))?.result : safeStorage.decryptString(encrypted);
        if (typeof plain !== 'string' || Buffer.byteLength(plain) > MAX_FILE_BYTES) return [];
        const data = JSON.parse(plain);
        if (data?.version !== 1 || !Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES) return [];
        return data.entries.flatMap(entry => {
          const scope = scopeOf(entry);
          return scope && isPlayerToken(entry.playerToken) ? [{ ...scope, playerToken: entry.playerToken }] : [];
        });
      } catch { return []; }
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    } finally {
      await handle?.close();
    }
  }

  function run(action, fallback) {
    const result = pending.then(async () => (await encryptionReady()) ? action() : fallback).catch(() => fallback);
    pending = result.then(() => {});
    return result;
  }

  function remember(request) {
    const scope = scopeOf(request);
    const token = request?.playerToken;
    if (!scope || !isPlayerToken(token)) return Promise.resolve(false);
    return run(async () => {
      const previous = await readEntries();
      if (previous[0]?.playerToken === token && sameScope(previous[0], scope)) return true;
      const entries = [{ ...scope, playerToken: token }, ...previous.filter(entry => !sameScope(entry, scope))].slice(0, MAX_ENTRIES);
      const plain = JSON.stringify({ version: 1, entries });
      const bytes = asyncCrypto ? await safeStorage.encryptStringAsync(plain) : safeStorage.encryptString(plain);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_FILE_BYTES || bytes.equals(Buffer.from(plain))) return false;
      await fs.mkdir(userDataDir, { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, file);
      } finally {
        await fs.rm(temp, { force: true });
      }
      return true;
    }, false);
  }

  function recall(request) {
    const scope = scopeOf(request);
    if (!scope) return Promise.resolve(null);
    return run(async () => (await readEntries()).find(entry => sameScope(entry, scope))?.playerToken ?? null, null);
  }

  return { remember, recall };
}

module.exports = { createCloudResumeStore, normalizeGatewayAddress };
