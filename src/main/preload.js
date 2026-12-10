'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('holdlab', {
  createRoom: (opts) => ipcRenderer.invoke('holdlab:create-room', opts),
  stopRoom: () => ipcRenderer.invoke('holdlab:stop-room'),
  p2pConnectRoom: (opts) => ipcRenderer.invoke('holdlab:p2p-connect-room', opts),
  p2pStop: () => ipcRenderer.invoke('holdlab:p2p-stop'),
  getP2pStatus: () => ipcRenderer.invoke('holdlab:p2p-status'),
  onP2pStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('holdlab:p2p-status', listener);
    return () => ipcRenderer.removeListener('holdlab:p2p-status', listener);
  },
  copyText: (text) => ipcRenderer.invoke('holdlab:copy-text', text),
  solvePostflopGto: (input) => ipcRenderer.invoke('holdlab:solve-postflop-gto', input),
  getAiConfig: () => ipcRenderer.invoke('holdlab:ai-get-config'),
  saveAiConfig: (patch) => ipcRenderer.invoke('holdlab:ai-save-config', patch),
  analyzeWithAi: (spotPayload, overrides) => ipcRenderer.invoke('holdlab:ai-analyze', spotPayload, overrides),
  testAiConnection: (overrides) => ipcRenderer.invoke('holdlab:ai-test-connection', overrides)
});
