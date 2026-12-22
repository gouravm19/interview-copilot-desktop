import { contextBridge, ipcRenderer } from 'electron'
import type { CopilotApi, HotkeyEvent, StreamChunk, StreamDone, TranscriptEvent } from '../src/types/ipc'

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const copilotApi: CopilotApi = {
  getAppInfo: () => ipcRenderer.invoke('app:get-info'),
  getShortcutErrors: () => ipcRenderer.invoke('app:shortcut-errors'),
  getHotkeys: () => ipcRenderer.invoke('app:get-hotkeys'),
  saveHotkeys: (bindings) => ipcRenderer.invoke('app:save-hotkeys', bindings),
  setOverlayOpacity: (opacity) => ipcRenderer.invoke('overlay:set-opacity', opacity),
  setHudState: (state) => ipcRenderer.invoke('window:set-hud-state', state),
  hideOverlay: () => ipcRenderer.invoke('overlay:hide'),
  toggleClickThrough: () => ipcRenderer.invoke('overlay:toggle-click-through'),
  captureScreen: () => ipcRenderer.invoke('capture:screen'),
  listCaptureWindows: () => ipcRenderer.invoke('capture:list-windows'),
  closeWindow: () => ipcRenderer.invoke('app:close'),
  startTextStream: (request) => ipcRenderer.invoke('ai:start-text-stream', request),
  analyzeScreenshot: (request) => ipcRenderer.invoke('ai:analyze-screenshot', request),
  condenseAnswerWithExample: (request) => ipcRenderer.invoke('ai:condense-with-example', request),
  generateSessionSummary: (requestId) => ipcRenderer.invoke('session:generate-summary', requestId),
  addSessionNote: (note) => ipcRenderer.invoke('session:add-note', note),
  getMeetingSession: () => ipcRenderer.invoke('session:get'),
  exportMeetingSession: (format) => ipcRenderer.invoke('session:export-meeting', format),
  abortStream: () => ipcRenderer.invoke('ai:abort-stream'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  testProviders: () => ipcRenderer.invoke('settings:test-providers'),
  loadResumeFile: () => ipcRenderer.invoke('context:load', 'resume'),
  loadContext: (kind) => ipcRenderer.invoke('context:load', kind),
  exportSession: () => ipcRenderer.invoke('session:export'),
  manageProfiles: (command) => ipcRenderer.invoke('profiles:manage', command),
  importProfileDocument: () => ipcRenderer.invoke('profiles:import-document'),
  startTranscription: (sessionId, language, timing) => ipcRenderer.invoke('stt:start', sessionId, language, timing),
  finalizeTranscription: (sessionId) => ipcRenderer.invoke('stt:finalize', sessionId),
  sendAudioChunk: (sessionId, chunk) => ipcRenderer.invoke('stt:audio', sessionId, chunk),
  stopTranscription: (sessionId) => ipcRenderer.invoke('stt:stop', sessionId),
  onTranscription: (callback) => subscribe<TranscriptEvent>('stt:event', callback),
  onStreamChunk: (callback) => subscribe<StreamChunk>('ai:stream-chunk', callback),
  onStreamDone: (callback) => subscribe<StreamDone>('ai:stream-done', callback),
  onHotkeyTriggered: (callback) => subscribe<HotkeyEvent>('app:hotkey', callback),
}

contextBridge.exposeInMainWorld('copilotAPI', copilotApi)
