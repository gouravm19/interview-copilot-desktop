import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { loadProviderKeys } from '../services/keyVault'
import { DeepgramStream } from '../services/deepgramService'
import type { MeetingSessionService } from '../services/meetingSessionService'
import type { SpeechTiming, TranscriptionLanguage } from '../../src/types/ipc'

let active: { id: string; stream: DeepgramStream } | undefined
let generation = 0
let pendingStart: { id: string; generation: number } | undefined

function isLanguage(value: unknown): value is TranscriptionLanguage {
  return value === 'en' || value === 'multi' || value === 'hi-en' || value === 'es' || value === 'de' || value === 'fr'
}

function isTiming(value: unknown): value is SpeechTiming {
  if (!value || typeof value !== 'object' || !('endpointingMs' in value) || !('utteranceEndMs' in value)) return false
  return (
    (value.endpointingMs === 700 || value.endpointingMs === 850 || value.endpointingMs === 1000) &&
    (value.utteranceEndMs === 1500 ||
      value.utteranceEndMs === 2000 ||
      value.utteranceEndMs === 3000 ||
      value.utteranceEndMs === 5000)
  )
}

export async function stopTranscription(): Promise<void> {
  generation++
  pendingStart = undefined
  const previous = active
  active = undefined
  if (previous) await previous.stream.stop()
}

export function registerTranscriptionHandlers(
  requireOverlay: (event: IpcMainInvokeEvent) => BrowserWindow,
  meeting?: MeetingSessionService,
): void {
  ipcMain.handle('stt:start', async (event, sessionId: unknown, language: unknown, timing: unknown) => {
    const window = requireOverlay(event)
    if (typeof sessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(sessionId))
      throw new Error('Invalid transcription session.')
    if (language !== undefined && !isLanguage(language)) throw new Error('Invalid transcription language.')
    if (timing !== undefined && !isTiming(timing)) throw new Error('Invalid transcription timing.')
    const currentGeneration = ++generation
    pendingStart = { id: sessionId, generation: currentGeneration }
    const previous = active
    active = undefined
    try {
      if (previous) await previous.stream.stop()
      if (currentGeneration !== generation) throw new Error('Transcription start was cancelled.')
      const { deepgramKey } = await loadProviderKeys()
      if (currentGeneration !== generation || window.isDestroyed())
        throw new Error('Transcription start was cancelled.')
      if (!deepgramKey) throw new Error('Add a Deepgram API key in Settings before starting transcription.')
      const stream = new DeepgramStream(
        sessionId,
        deepgramKey,
        (message) => {
          if (message.type === 'transcript' && message.isFinal) meeting?.addTranscript(message.text)
          if (!window.isDestroyed()) window.webContents.send('stt:event', message)
        },
        undefined,
        language ?? 'en',
        timing,
      )
      active = { id: sessionId, stream }
      stream.start()
    } finally {
      if (pendingStart?.generation === currentGeneration) pendingStart = undefined
    }
  })
  ipcMain.handle('stt:finalize', (event, sessionId: unknown) => {
    requireOverlay(event)
    if (!active || active.id !== sessionId) throw new Error('Invalid transcription audio session.')
    active.stream.finalize()
  })
  ipcMain.handle('stt:audio', (event, sessionId: unknown, chunk: unknown) => {
    requireOverlay(event)
    if (!active || active.id !== sessionId || !(chunk instanceof ArrayBuffer))
      throw new Error('Invalid transcription audio session.')
    return active.stream.send(chunk)
  })
  ipcMain.handle('stt:stop', async (event, sessionId: unknown) => {
    requireOverlay(event)
    if (pendingStart && pendingStart.id !== sessionId) return
    if (active && active.id !== sessionId) return
    await stopTranscription()
  })
}
