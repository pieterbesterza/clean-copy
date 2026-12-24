const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('cleanCopy', {
  pick: () => ipcRenderer.invoke('pick'),
  pathOf: (file) => webUtils.getPathForFile(file),
  read: (path) => ipcRenderer.invoke('read', path),
  save: (id, name, data) => ipcRenderer.invoke('save', id, name, data),
  show: (id) => ipcRenderer.invoke('show', id),
  forget: (id) => ipcRenderer.invoke('forget', id),
  link: (name) => ipcRenderer.invoke('link', name),
  started: () => ipcRenderer.invoke('started'),
  onAdd: (fn) => ipcRenderer.on('add', (_event, paths) => fn(paths)),
});
