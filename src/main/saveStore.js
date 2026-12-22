'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { publicSaveSummary } = require('../server/roomSave');

const slots = Object.freeze([1, 2, 3]);
const MAX_PLAIN = 16 * 1024 * 1024;
const MAX_CLOUD_PLAIN = 24 * 1024 * 1024;
const STORAGE_OVERHEAD = 256 * 1024;
const MAX_ENCRYPTED = MAX_CLOUD_PLAIN + STORAGE_OVERHEAD;
const mutations = new Map();
const messages = {
  SAVE_SLOT:'请选择存档位 1、2 或 3。',
  SAVE_OWNER:'此存档仅限原房主身份读取、覆盖或删除。',
  SAVE_EXISTS:'此档位已有存档，请确认覆盖后重试。',
  SAVE_BROKEN:'此存档已损坏、不受支持，或无法在本机解密。',
  SAVE_UNAVAILABLE:'系统加密服务不可用，未读取或保存任何明文存档。',
  SAVE_NOT_FOUND:'这个档位还没有存档。',
  SAVE_CHANGED:'存档文件已变化，请刷新后重新确认。',
  SAVE_TOO_LARGE:'房间存档过大，未写入磁盘。',
  SAVE_IO:'无法访问本机存档，请检查存储空间和权限后重试。'
};
function failure(code) { return Object.assign(new Error(messages[code]), { code }); }
function validateSlot(slot) { if (!slots.includes(slot)) throw failure('SAVE_SLOT'); }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function cleanString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}
function validateOwner(uid) { if (!cleanString(uid, 128)) throw failure('SAVE_OWNER'); }
function validSealed(value) {
  // Check canonical base64 without allocating a second copy of the archive.
  if (typeof value !== 'string' || !value.length || value.length > MAX_CLOUD_PLAIN || value.length % 4) return false;
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const body = pad ? value.slice(0, -pad) : value;
  if (/[^A-Za-z0-9+/]/u.test(body)) return false;
  const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(body.at(-1));
  return !pad || (last & (pad === 2 ? 15 : 3)) === 0;
}
function validateData(data) {
  const owner = data?.owner;
  if (!isObject(data) || data.version !== 1 || !Number.isSafeInteger(data.savedAt) || data.savedAt <= 0 ||
    !isObject(owner) || !cleanString(owner.clientUid, 128)) throw failure('SAVE_BROKEN');
  let summary;
  try { summary = publicSaveSummary(data.summary); } catch { throw failure('SAVE_BROKEN'); }
  if (data.cloud === true) {
    if (!validSealed(data.sealed) || Object.hasOwn(data, 'snapshot') || Object.hasOwn(data, 'club')) throw failure('SAVE_BROKEN');
    return { version:1, cloud:true, owner:{clientUid:owner.clientUid}, savedAt:data.savedAt, summary, sealed:data.sealed };
  }
  if (!cleanString(owner.nickname, 16) || !cleanString(owner.avatar, 64) || !cleanString(owner.playerToken, 256) ||
    !isObject(data.snapshot) || !isObject(data.club)) throw failure('SAVE_BROKEN');
  return data;
}
function metadata(slot, data) {
  return { slot, empty:false, savedAt:data.savedAt, summary:publicSaveSummary(data.summary), ...(data.cloud === true ? {cloud:true} : {}) };
}
function plainLimit(data) { return data?.cloud === true ? MAX_CLOUD_PLAIN : MAX_PLAIN; }
function parse(text) {
  if (typeof text !== 'string') throw failure('SAVE_BROKEN');
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_CLOUD_PLAIN) throw failure('SAVE_BROKEN');
  try {
    const data = JSON.parse(text);
    if (bytes > plainLimit(data)) throw failure('SAVE_BROKEN');
    return data;
  } catch { throw failure('SAVE_BROKEN'); }
}
function io(error) { return messages[error?.code] ? error : failure('SAVE_IO'); }

// Serialize writes and deletions even when the main process constructs a new
// store for another window/request. Other processes still publish files atomically.
async function mutate(key, action) {
  const previous = mutations.get(key) ?? Promise.resolve();
  const result = previous.then(action);
  const tail = result.then(() => {}, () => {});
  mutations.set(key, tail);
  try { return await result; }
  finally { if (mutations.get(key) === tail) mutations.delete(key); }
}

function createSaveStore(dir, safeStorage) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw failure('SAVE_IO');
  const root = path.join(dir, 'saves');
  const slotPath = slot => path.join(root, `slot-${slot}.holdlab`);
  const mutationKey = process.platform === 'win32' ? root.toLowerCase() : root;
  const asyncCrypto = typeof safeStorage?.isAsyncEncryptionAvailable === 'function' &&
    typeof safeStorage.encryptStringAsync === 'function' && typeof safeStorage.decryptStringAsync === 'function';
  function insecureBackend(){
    try { return safeStorage?.getSelectedStorageBackend?.() === 'basic_text'; }
    catch { return process.platform === 'linux'; }
  }
  async function encryptionReady() {
    try {
      if (insecureBackend()) throw failure('SAVE_UNAVAILABLE');
      const available=asyncCrypto ? await safeStorage.isAsyncEncryptionAvailable() :
        safeStorage?.isEncryptionAvailable?.() && typeof safeStorage.encryptString === 'function' && typeof safeStorage.decryptString === 'function';
      if (available && !insecureBackend()) return;
    } catch { /* Do not switch to another backend if OS encryption is unavailable. */ }
    throw failure('SAVE_UNAVAILABLE');
  }
  async function ensureDir(create) {
    if (create) await fs.mkdir(root, { recursive:true, mode:0o700 });
    try {
      const stat = await fs.lstat(root);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw failure('SAVE_IO');
      return true;
    } catch (error) {
      if (!create && error?.code === 'ENOENT') return false;
      throw io(error);
    }
  }
  async function encrypt(plain, maxBytes) {
    try {
      const result = asyncCrypto ? await safeStorage.encryptStringAsync(plain) : safeStorage.encryptString(plain);
      if (!Buffer.isBuffer(result) || !result.length || result.length > maxBytes || result.equals(Buffer.from(plain))) {
        throw failure('SAVE_UNAVAILABLE');
      }
      return result;
    } catch { throw failure('SAVE_UNAVAILABLE'); }
  }
  async function encryptedFile(file) {
    const initial = await fs.lstat(file);
    // Never follow symlinks/reparse points or read unbounded files into memory.
    if (!initial.isFile() || initial.isSymbolicLink() || initial.size===0 || initial.size>MAX_ENCRYPTED) throw failure('SAVE_BROKEN');
    const fd = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat=await fd.stat();
      if (!stat.isFile() || stat.dev!==initial.dev || stat.ino!==initial.ino || !stat.size || stat.size>MAX_ENCRYPTED) throw failure('SAVE_BROKEN');
      const bytes=Buffer.alloc(stat.size);
      let offset=0;
      while(offset<bytes.length){
        const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
        if(!bytesRead)throw failure('SAVE_BROKEN');
        offset+=bytesRead;
      }
      return bytes;
    } finally { await fd.close(); }
  }
  async function inspect(slot, ownerUid) {
    let bytes;
    try {
      bytes=await encryptedFile(slotPath(slot));
    } catch (error) {
      if (error?.code === 'ENOENT') return { empty:true };
      if (error?.code === 'SAVE_BROKEN' || error?.code === 'ELOOP') return { broken:true };
      throw io(error);
    }
    try {
      let plain;
      if (asyncCrypto) {
        const decoded=await safeStorage.decryptStringAsync(bytes);
        plain=decoded?.result;
      } else plain=safeStorage.decryptString(bytes);
      const data=parse(plain);
      // Even an unsupported version of a readable file must not be replaced
      // by a different room identity.
      if (cleanString(data?.owner?.clientUid,128) && data.owner.clientUid !== ownerUid) return { foreign:true };
      if (bytes.length > plainLimit(data) + STORAGE_OVERHEAD) return { broken:true };
      return { data:validateData(data) };
    } catch { return { broken:true }; }
  }
  async function entries(ownerUid, ownedOnly) {
    if (!(await ensureDir(false))) return slots.map(slot=>({ slot, empty:true }));
    return Promise.all(slots.map(async slot=>{
      const found=await inspect(slot,ownerUid);
      if(found.data)return metadata(slot,found.data);
      if(found.empty || ownedOnly)return {slot,empty:true};
      return {slot,empty:false,broken:true};
    }));
  }
  async function list(ownerUid, { ownedOnly=false } = {}) {
    validateOwner(ownerUid);
    await encryptionReady();
    return entries(ownerUid, ownedOnly);
  }
  async function read(slot, ownerUid) {
    validateSlot(slot);validateOwner(ownerUid);
    await encryptionReady();
    if (!(await ensureDir(false))) throw failure('SAVE_NOT_FOUND');
    const found=await inspect(slot,ownerUid);
    if(found.data)return found.data;
    throw failure(found.empty?'SAVE_NOT_FOUND':found.foreign?'SAVE_OWNER':'SAVE_BROKEN');
  }
  async function write(slot, data, options) {
    validateSlot(slot);
    return mutate(mutationKey, () => writeUnlocked(slot, data, options));
  }
  async function writeUnlocked(slot, data, { overwrite=false, ownedOnly=false } = {}) {
    validateSlot(slot);
    const validated=validateData(data);
    let plain;
    try { plain=JSON.stringify(validated); } catch { throw failure('SAVE_BROKEN'); }
    if (typeof plain!=='string')throw failure('SAVE_BROKEN');
    if (Buffer.byteLength(plain) > plainLimit(validated)) throw failure('SAVE_TOO_LARGE');
    const snapshot=validateData(parse(plain));
    if(snapshot.owner.clientUid!==validated.owner.clientUid)throw failure('SAVE_OWNER');
    await encryptionReady();
    try { await ensureDir(true); } catch(error){throw io(error);}
    const found=await inspect(slot,snapshot.owner.clientUid);
    if(found.foreign || ownedOnly && found.broken)throw failure('SAVE_OWNER');
    if(!found.empty&&overwrite!==true)throw failure('SAVE_EXISTS');
    const bytes=await encrypt(plain, plainLimit(snapshot) + STORAGE_OVERHEAD);
    const target=slotPath(slot);
    const temp=path.join(root,`.slot-${slot}-${randomUUID()}.tmp`);
    let staged=false;
    try {
      const fd=await fs.open(temp,'wx',0o600);staged=true;
      try { await fd.writeFile(bytes);await fd.sync(); } finally { await fd.close(); }
      if(found.empty){
        // Atomically publish a new file without clobbering another process's
        // new save. Confirmed replacements use a sibling atomic rename.
        try { await fs.link(temp,target); } catch(error){
          if(error?.code==='EEXIST')throw failure('SAVE_EXISTS');
          throw error;
        }
      }else{
        const current=await inspect(slot,snapshot.owner.clientUid);
        if(current.foreign || ownedOnly && current.broken)throw failure('SAVE_OWNER');
        await fs.rename(temp,target);staged=false;
      }
      return metadata(slot,snapshot);
    } catch(error){ throw io(error); }
    finally { if(staged)await fs.rm(temp,{force:true}).catch(()=>{}); }
  }
  async function remove(slot, ownerUid, { ownedOnly=false } = {}) {
    validateSlot(slot);validateOwner(ownerUid);
    return mutate(mutationKey, async () => {
      await encryptionReady();
      if (!(await ensureDir(false))) return slots.map(slot => ({slot,empty:true}));
      const file = slotPath(slot);
      try {
        const initial = await fs.lstat(file);
        // A regular unreadable checkpoint may be removed. A redirected slot
        // or directory is never interpreted as a disposable checkpoint.
        if (!initial.isFile() || initial.isSymbolicLink()) throw failure('SAVE_IO');
        const found = await inspect(slot, ownerUid);
        if (found.foreign || ownedOnly && found.broken) throw failure('SAVE_OWNER');
        if (found.empty) return entries(ownerUid, ownedOnly);
        const current = await fs.lstat(file);
        if (!current.isFile() || current.isSymbolicLink()) throw failure('SAVE_IO');
        const same = ['dev','ino','size','mtimeMs','ctimeMs'].every(key => initial[key] === current[key]);
        if (!same) throw failure('SAVE_CHANGED');
        await fs.unlink(file);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw io(error);
      }
      return entries(ownerUid, ownedOnly);
    });
  }
  return { list,write,read,remove };
}
module.exports={ createSaveStore, MAX_CLOUD_PLAIN };
