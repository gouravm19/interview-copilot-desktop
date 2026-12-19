import { app, BrowserWindow, globalShortcut, ipcMain, screen, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import type { AppInfo, HotkeyEvent } from '../src/types/ipc'
import { registerAudioHandler } from './ipc/audioHandlers'
import { abortActiveStream, registerAiHandlers } from './ipc/aiHandlers'
import { registerTranscriptionHandlers, stopTranscription } from './ipc/transcriptionHandlers'
import { registerProfileHandlers } from './ipc/profileHandlers'
import { ProfileStore } from './services/profileStore'
import { MeetingSessionService } from './services/meetingSessionService'
import { ShortcutManager } from './services/shortcutManager'
import { captureActiveDisplay, listCaptureWindows } from './utils/screenCapture'
import {
  configureOverlay,
  HUD_SIZES,
  moveOverlay,
  setClickThrough,
  setHudState,
  setOverlayOpacity,
} from './utils/windowStealth'

let overlay: BrowserWindow | null = null
let clickThrough = false
const shortcutErrors: string[] = []
let shortcutManager: ShortcutManager
let shortcutQueue = Promise.resolve()

function requireOverlay(event: IpcMainInvokeEvent): BrowserWindow {
  if (
    !overlay ||
    overlay.isDestroyed() ||
    event.sender !== overlay.webContents ||
    event.senderFrame !== overlay.webContents.mainFrame
  ) {
    throw new Error('Untrusted IPC sender.')
  }
  return overlay
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-info', (event): AppInfo => {
    requireOverlay(event)
    return { version: app.getVersion(), platform: process.platform }
  })
  ipcMain.handle('app:shortcut-errors', (event): string[] => {
    requireOverlay(event)
    return [...shortcutErrors]
  })
  ipcMain.handle('app:get-hotkeys', (event) => {
    requireOverlay(event)
    return shortcutManager.getBindings()
  })
  ipcMain.handle('app:save-hotkeys', async (event, bindings: unknown) => {
    const window = requireOverlay(event)
    const saving = shortcutQueue.then(async () => {
      try {
        await shortcutManager.update(bindings)
      } finally {
        if (!window.isDestroyed()) window.setSkipTaskbar(shortcutManager.isRegistered('visibility'))
      }
    })
    shortcutQueue = saving.catch(() => {})
    await saving
  })
  ipcMain.handle('overlay:set-opacity', (event, opacity: unknown) => {
    const window = requireOverlay(event)
    if (typeof opacity !== 'number') throw new TypeError('Opacity must be a number.')
    setOverlayOpacity(window, opacity)
  })
  ipcMain.handle('window:set-hud-state', (event, state: unknown) => {
    const window = requireOverlay(event)
    if (state !== 'pill' && state !== 'expanded' && state !== 'drawer') throw new TypeError('Invalid HUD state.')
    setHudState(window, state, screen.getDisplayMatching(window.getBounds()).workArea)
  })
  ipcMain.handle('capture:screen', (event) => {
    requireOverlay(event)
    return captureActiveDisplay()
  })
  ipcMain.handle('capture:list-windows', (event) => {
    requireOverlay(event)
    return listCaptureWindows()
  })
  ipcMain.handle('overlay:hide', (event) => {
    const window = requireOverlay(event)
    if (!shortcutManager.isRegistered('visibility')) throw new Error('Cannot hide: the show shortcut is unavailable.')
    window.hide()
  })
  ipcMain.handle('overlay:toggle-click-through', (event) => {
    const window = requireOverlay(event)
    if (!clickThrough && !shortcutManager.isRegistered('click-through'))
      throw new Error('Cannot enable click-through: its recovery shortcut is unavailable.')
    clickThrough = !clickThrough
    setClickThrough(window, clickThrough)
    sendHotkey({ action: 'click-through', enabled: clickThrough })
    return clickThrough
  })
  ipcMain.handle('app:close', (event) => requireOverlay(event).close())

  const profiles = new ProfileStore(join(app.getPath('userData'), 'copilot-profiles.json'))
  const meeting = new MeetingSessionService()
  registerProfileHandlers(requireOverlay, profiles)
  registerAiHandlers(requireOverlay, profiles, meeting)
  registerTranscriptionHandlers(requireOverlay, meeting)
}

function sendHotkey(event: HotkeyEvent): void {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('app:hotkey', event)
}

async function registerShortcuts(): Promise<void> {
  shortcutManager = new ShortcutManager({
    answer: () => sendHotkey({ action: 'answer' }),
    screenshot: () => sendHotkey({ action: 'screenshot' }),
    condense: () => sendHotkey({ action: 'condense' }),
    abort: () => {
      abortActiveStream()
      sendHotkey({ action: 'abort' })
    },
    visibility: () => {
      if (!overlay || overlay.isDestroyed()) return
      if (overlay.isVisible()) {
        overlay.hide()
      } else {
        overlay.showInactive()
      }
      sendHotkey({ action: 'visibility', enabled: overlay.isVisible() })
    },
    'click-through': () => {
      if (!overlay || overlay.isDestroyed()) return
      clickThrough = !clickThrough
      setClickThrough(overlay, clickThrough)
      sendHotkey({ action: 'click-through', enabled: clickThrough })
    },
  })
  await shortcutManager.initialize()
  shortcutErrors.push(...shortcutManager.errors)
  const shortcuts: [string, () => void][] = (
    [
      ['Up', 0, -20],
      ['Down', 0, 20],
      ['Left', -20, 0],
      ['Right', 20, 0],
    ] as const
  ).map(([key, dx, dy]): [string, () => void] => [
    `CommandOrControl+Shift+${key}`,
    () => {
      if (overlay && !overlay.isDestroyed()) moveOverlay(overlay, dx, dy)
    },
  ])
  shortcuts.push(['CommandOrControl+Shift+C', () => sendHotkey({ action: 'collapse' })])
  shortcuts.push(['CommandOrControl+Shift+P', () => sendHotkey({ action: 'pause-audio' })])
  shortcuts.push(['CommandOrControl+Shift+Space', () => sendHotkey({ action: 'pause-audio' })])
  shortcuts.push(['CommandOrControl+Shift+L', () => sendHotkey({ action: 'lock-answer' })])

  for (const [accelerator, action] of shortcuts) {
    try {
      if (!globalShortcut.register(accelerator, action)) {
        shortcutErrors.push(accelerator)
        console.error(`Unable to register shortcut: ${accelerator}`)
      }
    } catch (error) {
      shortcutErrors.push(accelerator)
      console.error(`Unable to register shortcut: ${accelerator}`, error)
    }
  }
}

function createWindow(): void {
  clickThrough = false
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.min(HUD_SIZES.pill.width, area.width)
  const height = Math.min(HUD_SIZES.pill.height, area.height)
  const window = new BrowserWindow({
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.min(14, area.height - height),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    title: 'WiseEngage — Interview Copilot',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  overlay = window
  configureOverlay(window, shortcutManager.isRegistered('visibility'))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.once('ready-to-show', () => window.showInactive())
  window.on('closed', () => {
    abortActiveStream()
    void stopTranscription().catch((error: unknown) => console.error('Unable to stop transcription.', error))
    if (overlay === window) overlay = null
  })

  const rendererUrl = process.env.ELECTRON_RENDERER_URL
  const loading = rendererUrl ? window.loadURL(rendererUrl) : window.loadFile(join(__dirname, '../renderer/index.html'))
  void loading.catch((error: unknown) => {
    console.error('Unable to load the renderer.', error)
  })
}

app
  .whenReady()
  .then(async () => {
    await registerShortcuts()
    registerIpcHandlers()
    registerAudioHandler(() => overlay)
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  .catch((error: unknown) => {
    console.error('Unable to initialize the application.', error)
    app.quit()
  })

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
