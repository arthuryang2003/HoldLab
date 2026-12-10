'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('holdlab', {
  createRoom: (opts) => ipcRenderer.invoke('holdlab:create-room', opts),
  stopRoom: () => ipcRenderer.invoke('holdlab:stop-room'),
  copyText: (text) => ipcRenderer.invoke('holdlab:copy-text', text),
  solvePostflopGto: (input) => ipcRenderer.invoke('holdlab:solve-postflop-gto', input),
  getAiConfig: () => ipcRenderer.invoke('holdlab:ai-get-config'),
  saveAiConfig: (patch) => ipcRenderer.invoke('holdlab:ai-save-config', patch),
  analyzeWithAi: (spotPayload, overrides) => ipcRenderer.invoke('holdlab:ai-analyze', spotPayload, overrides),
  testAiConnection: (overrides) => ipcRenderer.invoke('holdlab:ai-test-connection', overrides)
});
