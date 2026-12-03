const { contextBridge, ipcRenderer } = require('electron/renderer');
contextBridge.exposeInMainWorld('tm', {
  status: () => ipcRenderer.invoke('tm:status'),
  projects: () => ipcRenderer.invoke('tm:projects'),
  widgets: (pid) => ipcRenderer.invoke('tm:widgets', pid),
  product: () => ipcRenderer.invoke('tm:product'),
  render: (args) => ipcRenderer.invoke('tm:render', args),
  edit: () => ipcRenderer.invoke('tm:edit'),
});
