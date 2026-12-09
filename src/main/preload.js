'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('holdlab', {
  createRoom: (opts) => ipcRenderer.invoke('holdlab:create-room', opts),
  stopRoom: () => ipcRenderer.invoke('holdlab:stop-room'),
  copyText: (text) => ipcRenderer.invoke('holdlab:copy-text', text)
});
