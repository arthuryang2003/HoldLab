'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const manifest = readJson('package.json');
const lock = readJson('package-lock.json');
const { version } = manifest;
if (!/^\d+\.\d+\.\d+$/.test(version) || lock.version !== version || lock.packages?.['']?.version !== version) {
  throw new Error('The root package and lock file must use the same numeric version.');
}

// Reuse the exact registry resolutions and integrity from the desktop lockfile,
// without Electron, client dependencies or install hooks in the server package.
const dependencies = {};
const packages = {};
for (const name of ['@kobalab/majiang-core', 'ws']) {
  const id = `node_modules/${name}`;
  const entry = lock.packages[id];
  const range = manifest.dependencies[name];
  if (!range || lock.packages[''].dependencies[name] !== range || !entry?.integrity ||
      !entry.resolved?.startsWith('https://registry.npmjs.org/') ||
      Object.keys(entry.dependencies ?? {}).length || Object.keys(entry.optionalDependencies ?? {}).length ||
      Object.keys(entry.peerDependencies ?? {}).some((peer) => !entry.peerDependenciesMeta?.[peer]?.optional)) {
    throw new Error(`Review the server lock manifest for ${name} before packaging.`);
  }
  dependencies[name] = range;
  packages[id] = entry;
}

const packageName = 'holdlab-server';
const runtime = { name: packageName, version, private: true, dependencies };
const runtimeLock = {
  name: packageName, version, lockfileVersion: 3, requires: true,
  packages: { '': { name: packageName, version, dependencies }, ...packages },
};

// Explicit runtime allowlist: never copy the workspace, client folders, vendor
// files, local configuration or anything from a prior desktop/server build.
const sources = [
  'src/server/cloud.js', 'src/server/cloudArchive.js', 'src/server/lanDiscovery.js', 'src/server/network.js',
  'src/server/roomSave.js', 'src/server/roomServer.js', 'src/server/socialFloors.js',
  'src/server/socialSave.js', 'src/server/voicePacket.js', 'src/server/walk.js',
  'src/shared/protocol.js', 'src/games/registry.js', 'src/games/server.js',
  'src/games/fogbell/brewing.js', 'src/games/fogbell/manifest.js', 'src/games/fogbell/narration.js',
  'src/games/fogbell/reference.js', 'src/games/fogbell/scripts.js', 'src/games/fogbell/wiki.js',
  'src/games/fogbell/server/botWhisper.js', 'src/games/fogbell/server/brewing.js',
  'src/games/fogbell/server/index.js', 'src/games/fogbell/server/table.js',
  'src/games/mahjong/checkpoint.js', 'src/games/mahjong/manifest.js',
  'src/games/mahjong/server.js', 'src/games/mahjong/table.js',
  'src/games/poker/deskSettings.js', 'src/games/poker/floorTable.js',
  'src/games/poker/manifest.js', 'src/games/poker/server.js', 'src/games/poker/sng.js',
  'src/games/poker/engine/ai.js', 'src/games/poker/engine/coach.js', 'src/games/poker/engine/deck.js',
  'src/games/poker/engine/equity.js', 'src/games/poker/engine/evaluator.js',
  'src/games/poker/engine/game.js', 'src/games/poker/engine/gtoPreflopData.js',
  'src/games/poker/engine/handOdds.js', 'src/games/poker/engine/localBookStrategy.js',
  'src/games/poker/engine/preflopOddsTable.json',
  'src/games/pool/ai.js', 'src/games/pool/placement.mjs', 'src/games/pool/manifest.js', 'src/games/pool/server.js', 'src/games/pool/table.js',
  'src/games/shanghai/manifest.js', 'src/games/shanghai/server.js', 'src/games/shanghai/table.js',
];
const deploy = ['.dockerignore', 'Caddyfile', 'compose.yaml', 'configure.sh', 'Dockerfile', 'README.md'];
const name = `HoldLab-Server-v${version}`;
const out = path.join(root, 'dist', `v${version}`);
fs.mkdirSync(out, { recursive: true });
const stage = fs.mkdtempSync(path.join(out, '.cloud-'));
const payload = path.join(stage, name);
const archive = `${name}.tar.gz`;
try {
  function copy(from, to = from) {
    const source = path.join(root, from);
    if (!fs.lstatSync(source).isFile()) throw new Error(`Not a regular file: ${from}`);
    const target = path.join(payload, to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (to === 'configure.sh') {
      fs.writeFileSync(target, fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n'), { mode: 0o755 });
    } else {
      fs.copyFileSync(source, target);
    }
  }
  for (const file of sources) copy(file);
  for (const file of deploy) copy(`deploy/${file}`, file);
  fs.writeFileSync(path.join(payload, 'package.json'), JSON.stringify(runtime, null, 2) + '\n');
  fs.writeFileSync(path.join(payload, 'package-lock.json'), JSON.stringify(runtimeLock, null, 2) + '\n');
  const tar = spawnSync('tar', ['-czf', archive, name], { cwd: stage, stdio: 'inherit' });
  if (tar.error) throw tar.error;
  if (tar.status !== 0) throw new Error(`tar failed (${tar.status ?? tar.signal})`);
  fs.renameSync(path.join(stage, archive), path.join(out, archive));
  console.log(path.join(out, archive));
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
