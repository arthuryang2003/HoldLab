'use strict';
// Explicit NSIS friend builds only. A packaged game client is public by design;
// never supply a TrustedServer or administrative credential to this hook.
const fs = require('node:fs');
const path = require('node:path');
const { loadEos } = require('../src/main/eosTunnel');

module.exports = async function packFriendEos({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'win32' || !process.env.APPDATA) throw Error('Windows friend build required');
  const dir = path.join(appOutDir, 'resources', 'eos');
  const target = path.join(dir, 'game-client.json');
  if (fs.existsSync(target)) throw Error('Use a clean output directory for this build');
  const setup = loadEos(dir, path.join(process.env.APPDATA,'HoldLab'));
  if (!setup) throw Error('Missing EOS runtime or local game client configuration');
  // loadEos projects the five SDK fields; never copy the profile directory.
  fs.writeFileSync(target, JSON.stringify(setup.config), {flag:'wx'});
};
