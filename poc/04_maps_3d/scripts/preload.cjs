// Minimal, explicit bridge (contextIsolation + sandbox).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tlmy', {
  getJob: () => ipcRenderer.invoke('job'),
  sendFrame: (meta, buf) => ipcRenderer.invoke('frame', meta, buf),
  log: (msg) => ipcRenderer.invoke('log', String(msg)),
  done: (info) => ipcRenderer.invoke('done', info),
});
