'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const cloudPrefix = '--holdlab-cloud-url=';
contextBridge.exposeInMainWorld('holdlab', {
  cloudUrl: process.argv.find(arg => arg.startsWith(cloudPrefix))?.slice(cloudPrefix.length) || '',
  rememberCloudPlayer: request => ipcRenderer.invoke('holdlab:remember-cloud-player', request),
  recallCloudPlayer: request => ipcRenderer.invoke('holdlab:recall-cloud-player', request),
  setFullscreen: (enabled) => ipcRenderer.invoke('holdlab:set-fullscreen', enabled),
  isFullscreen: () => ipcRenderer.invoke('holdlab:is-fullscreen'),
  createRoom: (opts) => ipcRenderer.invoke('holdlab:create-room', opts),
  deleteRoomSave: request => ipcRenderer.invoke('holdlab:room-save-delete', request),
  listRoomSaves: request => ipcRenderer.invoke('holdlab:room-save-list', request),
  saveRoomSlot: request => ipcRenderer.invoke('holdlab:room-save-write', request),
  loadRoomSlot: request => ipcRenderer.invoke('holdlab:room-save-read', request),
  promoteToHost: (opts) => ipcRenderer.invoke('holdlab:promote-to-host', opts),
  startHostP2p: (opts) => ipcRenderer.invoke('holdlab:start-host-p2p', opts),
  stopRoom: () => ipcRenderer.invoke('holdlab:stop-room'),
  p2pConnectRoom: (opts) => ipcRenderer.invoke('holdlab:p2p-connect-room', opts),
  p2pStop: () => ipcRenderer.invoke('holdlab:p2p-stop'),
  eosAvailable: () => ipcRenderer.invoke('holdlab:eos-available'),
  getP2pStatus: () => ipcRenderer.invoke('holdlab:p2p-status'),
  onP2pStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('holdlab:p2p-status', listener);
    return () => ipcRenderer.removeListener('holdlab:p2p-status', listener);
  },
  readModel: fileName => ipcRenderer.invoke('holdlab:read-model', fileName),
  getAppVersion: () => ipcRenderer.invoke('holdlab:get-app-version'),
  checkUpdate: () => ipcRenderer.invoke('holdlab:check-update'),
  downloadUpdate: (opts) => ipcRenderer.invoke('holdlab:download-update', opts),
  installUpdate: (filePath) => ipcRenderer.invoke('holdlab:install-update', filePath),
  onUpdateProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('holdlab:update-progress', listener);
    return () => ipcRenderer.removeListener('holdlab:update-progress', listener);
  },
  openWikiRule: title => ipcRenderer.invoke('holdlab:open-wiki-rule', title),
  openRolePage: id => ipcRenderer.invoke('holdlab:open-role-page', id),
  openExternal: (url) => ipcRenderer.invoke('holdlab:open-external', url),
  copyText: (text) => ipcRenderer.invoke('holdlab:copy-text', text),
  solvePostflopGto: (input) => ipcRenderer.invoke('holdlab:solve-postflop-gto', input),
  getAiConfig: () => ipcRenderer.invoke('holdlab:ai-get-config'),
  saveAiConfig: (patch) => ipcRenderer.invoke('holdlab:ai-save-config', patch),
  analyzeWithAi: (spotPayload, overrides) => ipcRenderer.invoke('holdlab:ai-analyze', spotPayload, overrides),
  testAiConnection: (overrides) => ipcRenderer.invoke('holdlab:ai-test-connection', overrides)
});
