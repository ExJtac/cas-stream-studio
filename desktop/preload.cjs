const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('signalDesktop', {
  openAuth: url => ipcRenderer.invoke('signal:open-auth', url),
  screens: () => ipcRenderer.invoke('signal:screens'),
  selectScreen: id => ipcRenderer.invoke('signal:select-screen', id),
})
