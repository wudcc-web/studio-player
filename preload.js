// Bridge between the app page and the native shell: version info and update events only
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  native: true,
  version: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  openReleases: () => ipcRenderer.invoke('update:releases'),
  onUpdate: (cb) => { ipcRenderer.on('update:status', (_e, s) => cb(s)); }
});
