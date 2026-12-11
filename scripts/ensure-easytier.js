'use strict';

const { existsSync } = require('fs');
const path = require('path');

const componentDirectory = path.join(__dirname, '..', 'vendor', 'easytier');
const requiredFiles = ['easytier-core.exe', 'Packet.dll'];
const missingFiles = requiredFiles.filter((file) => !existsSync(path.join(componentDirectory, file)));

if (missingFiles.length === 0) {
  console.log(`EasyTier components found in ${componentDirectory}: ${requiredFiles.join(', ')}`);
} else {
  console.error(`Missing EasyTier components: ${missingFiles.join(', ')}`);
  console.error('Download easytier-windows-x86_64-v2.6.4.zip from the EasyTier v2.6.4 GitHub release:');
  console.error('https://github.com/EasyTier/EasyTier/releases/tag/v2.6.4');
  console.error(`Extract easytier-core.exe and Packet.dll alongside each other in ${componentDirectory}, then rerun npm run fetch:easytier.`);
  process.exitCode = 1;
}
