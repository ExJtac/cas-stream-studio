import { app, BrowserWindow, desktopCapturer, ipcMain, session, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startStudio } from '../server/index.mjs'

const preload = fileURLToPath(new URL('./preload.cjs', import.meta.url))
const address = 'http://127.0.0.1:47437'
let studio
let mainWindow
let screenChoices
let selectedScreen

function window() {
  mainWindow = new BrowserWindow({
    width: 1480, height: 960, minWidth: 820, minHeight: 650, backgroundColor: '#111018',
    title: 'Signal Foundry',
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  const contents = mainWindow.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => { if (new URL(url).origin !== address) event.preventDefault() })
  mainWindow.loadURL(address)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (mainWindow?.isMinimized()) mainWindow.restore(); mainWindow?.focus() })
  app.whenReady().then(async () => {
    studio = await startStudio({ host: '127.0.0.1', port: 47437, directory: join(app.getPath('userData'), 'studio'), origin: null, admin: undefined })
    const trusted = event => event.sender === mainWindow?.webContents && event.senderFrame && new URL(event.senderFrame.url).origin === address
    ipcMain.handle('signal:open-auth', (event, raw) => {
      if (!trusted(event)) return
      const url = new URL(raw)
      if (url.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/authorize') return shell.openExternal(url.href)
    })
    ipcMain.handle('signal:screens', async event => {
      if (!trusted(event)) return []
      selectedScreen = null
      screenChoices = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 240, height: 135 } })
      return screenChoices.map(source => ({ id: source.id, name: source.name, image: source.thumbnail.toDataURL() }))
    })
    ipcMain.handle('signal:select-screen', (event, id) => {
      if (!trusted(event)) return false
      const source = screenChoices?.find(entry => entry.id === id)
      if (!source) return false
      selectedScreen = source
      screenChoices = null
      return true
    })
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      if (request.securityOrigin.replace(/\/$/, '') !== address || !selectedScreen) return callback({})
      const video = selectedScreen
      selectedScreen = null
      callback({ video, ...(process.platform === 'win32' && request.audioRequested ? { audio: 'loopback' } : {}) })
    })
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      callback(webContents === mainWindow?.webContents && ['media', 'display-capture', 'clipboard-sanitized-write'].includes(permission) && details.requestingUrl?.startsWith(address + '/'))
    })
    window()
  }).catch(error => { console.error('The desktop studio could not start:', error.message); app.exit(1) })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('activate', () => { if (studio && BrowserWindow.getAllWindows().length === 0) window() })
  app.on('before-quit', () => { studio?.close().catch(() => {}) })
}
