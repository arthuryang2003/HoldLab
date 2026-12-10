'use strict';

const { existsSync } = require('fs');
const path = require('path');

const binaryPath = path.join(__dirname, '..', 'vendor', 'easytier', 'easytier-core.exe');
if (existsSync(binaryPath)) {
  console.log(`EasyTier component found at ${binaryPath}`);
} else {
  console.error('Download easytier-windows-x86_64-v2.6.4.zip from the EasyTier v2.6.4 GitHub release:');
  console.error('https://github.com/EasyTier/EasyTier/releases/tag/v2.6.4');
  console.error(`Extract easytier-core.exe to ${binaryPath}, then rerun npm run fetch:easytier.`);
  process.exitCode = 1;
}
