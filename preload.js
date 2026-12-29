// Bridge between the app page and the native shell: updates, phone remote and link downloads
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  native: true,
  platform: process.platform,
  menu: (pos) => ipcRenderer.invoke('app:menu', pos),
  version: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  openReleases: () => ipcRenderer.invoke('update:releases'),
  onUpdate: (cb) => { ipcRenderer.on('update:status', (_e, s) => cb(s)); },
  remote: {
    start: () => ipcRenderer.invoke('remote:start'),
    stop: () => ipcRenderer.invoke('remote:stop'),
    info: () => ipcRenderer.invoke('remote:info'),
    newPin: () => ipcRenderer.invoke('remote:newPin'),
    state: (s) => ipcRenderer.send('remote:state', s),
    onCommand: (cb) => { ipcRenderer.on('remote:cmd', (_e, c) => cb(c)); },
    onClients: (cb) => { ipcRenderer.on('remote:clients', (_e, n) => cb(n)); },
    onRelay: (cb) => { ipcRenderer.on('remote:relay', (_e, s) => cb(s)); }
  },
  dl: {
    start: (o) => ipcRenderer.invoke('dl:start', o),
    cancel: (id) => ipcRenderer.invoke('dl:cancel', id),
    read: (f) => ipcRenderer.invoke('dl:read', f),
    reveal: (f) => ipcRenderer.invoke('dl:reveal', f),
    onProgress: (cb) => { ipcRenderer.on('dl:progress', (_e, p) => cb(p)); }
  }
});
