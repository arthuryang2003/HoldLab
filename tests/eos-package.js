'use strict';
// Use --friend-client only for a Windows directory package with an EOS game client.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const pkg = require('../package.json');
const resources = path.join(__dirname,'..','dist',`v${pkg.version}`,'win-unpacked','resources');
const archive = path.join(resources,'app.asar');
const friendClient = process.argv.slice(2).includes('--friend-client');
const clientConfig = 'game-client.json';
const eosDir = path.join(resources,'eos');
const files = asar.listPackage(archive);
assert.equal(JSON.parse(asar.extractFile(archive,'package.json')).version,pkg.version);
const unexpected = /(^|[\\/])(eos\.json|SDK-Official|EOS-SDK-.*\.zip)($|[\\/])/i;
assert(!files.some(f=>unexpected.test(f)));
const resourceFiles = fs.readdirSync(resources,{recursive:true});
assert(!resourceFiles.some(f=>unexpected.test(f)));
const isClientConfig = f=>/(^|[\\/])game-client\.json$/i.test(f);
assert(!files.some(isClientConfig),'EOS game client configuration must not be in app.asar');
const expectedConfigs = friendClient ? [path.join('eos',clientConfig)] : [];
assert.deepEqual(resourceFiles.filter(isClientConfig),expectedConfigs);
const expected=['EOSSDK-Win64-Shipping.dll','HoldLabEOS.exe'];
assert.deepEqual(fs.readdirSync(eosDir).sort(),[...expected,...(friendClient ? [clientConfig] : [])].sort());
if(friendClient) {
  const configPath = path.join(eosDir,clientConfig);
  assert(fs.lstatSync(configPath).isFile(),'EOS game client configuration must be a regular file');
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath,'utf8'));
  } catch {
    assert.fail('Unable to read EOS game client configuration as JSON');
  }
  const fields = ['productId','sandboxId','deploymentId','clientId','clientSecret'];
  assert(config !== null && typeof config === 'object' && !Array.isArray(config)
    && Object.keys(config).length === fields.length
    && fields.every(key=>Object.hasOwn(config,key) && typeof config[key] === 'string' && config[key].trim().length > 0),
  'EOS game client configuration must contain exactly the five required non-empty string fields');
}
for(const name of expected) {
  const actual = fs.readFileSync(path.join(eosDir,name));
  assert(actual.equals(fs.readFileSync(path.join(__dirname,'../vendor/eos',name))),`Runtime mismatch: ${name}`);
}
for(const name of ['main/main.js','main/eosTunnel.js','main/easytierManager.js','shared/protocol.js',
  'client/app.js','client/index.html','client/scene3d.js','server/roomServer.js','server/socialFloors.js',
  'client/cloudRoom.js','client/styles.css','server/cloud.js','main/cloudSmoke.js','main/cloudResume.js','main/cloudSaves.js','main/saveStore.js',
  'client/roomSaves.js','server/cloudArchive.js','server/roomSave.js',
  'main/preload.js','main/clubSmoke.js','games/poker/client/ledger.js',
  'client/clubTheme.mjs','client/roomArt.js','client/audio.js',
  'client/clubUI.css','games/fogbell/client/index.js','games/fogbell/client/fogbell.css','games/fogbell/client/brewing.css',
  'games/poker/sng.js','games/poker/engine/game.js','games/poker/floorTable.js',
  'games/pool/table.js','games/pool/ai.js','games/pool/client/remoteCue.mjs',
  'games/pool/placement.mjs','games/pool/client/art.js','server/walk.js',
  'games/pool/client/index.js','games/pool/client/pool.css',
  'games/pool/client/pointer.mjs','games/pool/client/shooter.js']) {
  const item=path.join('src',name);
  assert(asar.extractFile(archive,item).equals(fs.readFileSync(path.join(__dirname,'..',item))),`Source mismatch: ${name}`);
}
assert(fs.existsSync(path.join(resources,'easytier','easytier-core.exe')));
console.log('EOS_PACKAGE_OK',pkg.version);
