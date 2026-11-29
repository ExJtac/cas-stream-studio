const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('signalDesktop', {
  openCheckout: url => ipcRenderer.invoke('signal:open-checkout', url),
  openAuth: url => ipcRenderer.invoke('signal:open-auth', url),
  screens: windowsOnly => ipcRenderer.invoke('signal:screens', windowsOnly),
  selectScreen: id => ipcRenderer.invoke('signal:select-screen', id),
})
