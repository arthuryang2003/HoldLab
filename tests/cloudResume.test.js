'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createCipheriv, createDecipheriv } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createCloudResumeStore } = require('../src/main/cloudResume');

const scope = { address: 'wss://gateway.example/', roomId: 'room-12345678abcd', clientUid: 'HL-PLAYER' };
const roomId = number => `room-${number.toString(16).padStart(12, '0')}`;

function testSafeStorage() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(encrypted) {
      const cipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
      cipher.setAuthTag(encrypted.subarray(12, 28));
      return Buffer.concat([cipher.update(encrypted.subarray(28)), cipher.final()]).toString('utf8');
    }
  };
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'holdlab-cloud-resume-test-'));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const safeStorage = testSafeStorage();
  return { dir, safeStorage, file: path.join(dir, 'cloud-resume.bin'), store: createCloudResumeStore(dir, safeStorage) };
}

test('keeps only the cloud player token and scope encrypted across store instances', async t => {
  const { dir, file, store, safeStorage } = await fixture(t);
  const playerToken = randomUUID();
  const hostKey = randomBytes(24).toString('hex');
  assert.equal(await store.recall(scope), null);
  assert.equal(await store.remember({ ...scope, playerToken, hostKey, roomCode: 'ABC123', privateCards: ['As', 'Kh'] }), true);
  const encrypted = await fs.readFile(file);
  assert.equal(encrypted.includes(playerToken), false);
  assert.deepEqual(JSON.parse(safeStorage.decryptString(encrypted)), {
    version: 1,
    entries: [{ ...scope, address: 'wss://gateway.example', playerToken }]
  });
  assert.deepEqual(await fs.readdir(dir), ['cloud-resume.bin']);
  const restarted = createCloudResumeStore(dir, safeStorage);
  assert.equal(await restarted.recall({ ...scope, address: 'wss://GATEWAY.example:443' }), playerToken);
  assert.equal(await createCloudResumeStore(dir, testSafeStorage()).recall(scope), null);
});

test('never crosses gateways, room instances, or client identities, even for a reused invitation code', async t => {
  const { store } = await fixture(t);
  const scopes = [scope, { ...scope, address: 'wss://other.example/' }, { ...scope, roomId: roomId(2) }, { ...scope, clientUid: 'HL-OTHER1' }];
  const tokens = scopes.map(() => randomUUID());
  await Promise.all(scopes.map(async (key, i) => assert.equal(await store.remember({ ...key, playerToken: tokens[i], roomCode: 'ABC123' }), true)));
  for (const [i, key] of scopes.entries()) assert.equal(await store.recall(key), tokens[i]);
  assert.equal(await store.recall({ ...scope, roomId: roomId(999), roomCode: 'ABC123' }), null);
});

test('rejects malformed scope, raw room codes, ports and host keys before writing', async t => {
  const { dir, store } = await fixture(t);
  const playerToken = randomUUID();
  const invalid = [null, [], {}, { ...scope, roomId: 'ABC123' }, { ...scope, roomId: scope.roomId + '\n' },
    { ...scope, clientUid: 'guest' }, { ...scope, clientUid: scope.clientUid + '\n' },
    { ...scope, address: 'wss://user:pass@gateway.example' }, { ...scope, address: 'wss://gateway.example/path' },
    { ...scope, address: 'ws://gateway.example' }, { ...scope, address: 'wss://gateway.example:0' }];
  for (const request of invalid) {
    assert.equal(await store.remember({ ...request, playerToken }), false);
    assert.equal(await store.recall(request), null);
  }
  assert.equal(await store.remember({ ...scope, playerToken: randomBytes(24).toString('hex') }), false);
  assert.equal(await store.remember({ ...scope, playerToken: playerToken + '\n' }), false);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('serializes writes, replaces a token, and retains only the 32 most recently saved scopes', async t => {
  const { store, safeStorage, file } = await fixture(t);
  const requests = Array.from({ length: 32 }, (_, i) => ({ ...scope, roomId: roomId(i), playerToken: randomUUID() }));
  assert.deepEqual(await Promise.all(requests.map(request => store.remember(request))), Array(32).fill(true));
  const refreshed = { ...requests[0], playerToken: randomUUID() };
  const extra = { ...scope, roomId: roomId(32), playerToken: randomUUID() };
  assert.equal(await store.remember(refreshed), true);
  assert.equal(await store.remember(extra), true);
  assert.equal(await store.recall(refreshed), refreshed.playerToken);
  assert.equal(await store.recall(requests[1]), null);
  for (const request of [...requests.slice(2), extra]) assert.equal(await store.recall(request), request.playerToken);
  const data = JSON.parse(safeStorage.decryptString(await fs.readFile(file)));
  assert.equal(data.entries.length, 32);
  assert.equal(data.entries.some(entry => entry.playerToken === requests[0].playerToken), false);
});

test('unavailable, insecure, failing, or identity encryption never writes a fallback', async t => {
  const { dir, safeStorage } = await fixture(t);
  const request = { ...scope, playerToken: randomUUID() };
  let forbiddenCalls = 0;
  const unexpectedCall = () => { forbiddenCalls++; throw Error('insecure backend used'); };
  const cases = [
    undefined,
    { ...safeStorage, isEncryptionAvailable: () => false, encryptString: unexpectedCall, decryptString: unexpectedCall },
    { ...safeStorage, getSelectedStorageBackend: () => 'basic_text', encryptString: unexpectedCall, decryptString: unexpectedCall },
    { ...safeStorage, encryptString: () => { throw Error('encryption failed'); } },
    { ...safeStorage, encryptString: plain => Buffer.from(plain) }
  ];
  for (const backend of cases) {
    const store = createCloudResumeStore(dir, backend);
    assert.equal(await store.remember(request), false);
    assert.equal(await store.recall(request), null);
    assert.deepEqual(await fs.readdir(dir), []);
  }
  assert.equal(forbiddenCalls, 0);
});

test('prefers async safeStorage, uses its decrypt result, and never falls back after async denial', async t => {
  const { dir, file, safeStorage, store } = await fixture(t);
  const request = { ...scope, playerToken: randomUUID() };
  let legacyCalls = 0;
  let asyncEncryptions = 0;
  let asyncDecryptions = 0;
  const legacy = () => { legacyCalls++; throw Error('legacy backend used'); };
  const asyncStorage = {
    isEncryptionAvailable: legacy,
    encryptString: legacy,
    decryptString: legacy,
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async plain => { asyncEncryptions++; return safeStorage.encryptString(plain); },
    decryptStringAsync: async bytes => { asyncDecryptions++; return { result: safeStorage.decryptString(bytes), shouldReEncrypt: false }; }
  };
  // A file written by the pre-async store remains readable by the new store.
  assert.equal(await store.remember(request), true);
  const preferAsync = createCloudResumeStore(dir, asyncStorage);
  assert.equal(await preferAsync.recall(request), request.playerToken);
  const next = { ...request, playerToken: randomUUID() };
  assert.equal(await preferAsync.remember(next), true);
  assert.equal(await preferAsync.recall(next), next.playerToken);
  assert.equal(asyncEncryptions, 1);
  assert.equal(asyncDecryptions, 3);
  const current = await fs.readFile(file);
  for (const unavailable of [async () => false, async () => { throw Error('unsupported'); }]) {
    const denied = createCloudResumeStore(dir, { ...asyncStorage, isAsyncEncryptionAvailable: unavailable });
    assert.equal(await denied.recall(request), null);
    assert.equal(await denied.remember(request), false);
    assert.deepEqual(await fs.readFile(file), current);
  }
  const failing = createCloudResumeStore(dir, { ...asyncStorage,
    encryptStringAsync: async () => { throw Error('encryption denied'); },
    decryptStringAsync: async () => { throw Error('decryption denied'); }
  });
  assert.equal(await failing.recall(request), null);
  assert.equal(await failing.remember(request), false);
  assert.deepEqual(await fs.readFile(file), current);
  assert.equal(legacyCalls, 0);
});

test('corrupt, oversized, or inaccessible local storage is a silent miss and failed writes leave no temporary files', async t => {
  const { dir, file, store } = await fixture(t);
  const request = { ...scope, playerToken: randomUUID() };
  await fs.writeFile(file, Buffer.from('not an encrypted file'));
  assert.equal(await store.recall(request), null);
  await fs.writeFile(file, Buffer.alloc(64 * 1024 + 1));
  assert.equal(await store.recall(request), null);
  assert.equal(await store.remember(request), true);
  assert.equal(await store.recall(request), request.playerToken);
  await fs.rm(file);
  await fs.mkdir(file);
  assert.equal(await store.remember(request), false);
  assert.equal(await store.recall(request), null);
  assert.deepEqual(await fs.readdir(dir), ['cloud-resume.bin']);
});
