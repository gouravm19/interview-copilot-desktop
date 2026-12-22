import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  loadKeys: vi.fn(),
  instances: [] as Array<{
    start: ReturnType<typeof vi.fn>
    send: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    finalize: ReturnType<typeof vi.fn>
  }>,
}))
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }))
vi.mock('../../electron/services/keyVault', () => ({ loadProviderKeys: mocks.loadKeys }))
vi.mock('../../electron/services/deepgramService', () => ({
  DeepgramStream: class {
    start = vi.fn()
    send = vi.fn()
    stop = vi.fn(async () => {})
    finalize = vi.fn()
    constructor() {
      mocks.instances.push(this)
    }
  },
}))

describe('transcription IPC', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.instances.length = 0
    mocks.loadKeys.mockResolvedValue({ deepgramKey: 'key' })
  })

  it('only accepts audio for the active session', async () => {
    const { registerTranscriptionHandlers } = await import('../../electron/ipc/transcriptionHandlers')
    const window = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
    registerTranscriptionHandlers(() => window)
    const handler = (name: string) => mocks.handle.mock.calls.find(([channel]) => channel === name)?.[1]
    const id = '11111111-1111-4111-8111-111111111111'
    await handler('stt:start')({}, id)
    const chunk = new Uint8Array([1]).buffer
    handler('stt:audio')({}, id, chunk)
    expect(mocks.instances[0].send).toHaveBeenCalledWith(chunk)
    handler('stt:finalize')({}, id)
    expect(mocks.instances[0].finalize).toHaveBeenCalledOnce()
    expect(() => handler('stt:finalize')({}, 'other')).toThrow('Invalid transcription audio session')
    expect(() => handler('stt:audio')({}, 'other', chunk)).toThrow('Invalid transcription audio session')
    await handler('stt:stop')({}, id)
    expect(mocks.instances[0].stop).toHaveBeenCalledOnce()
  })

  it('does not open a connection if stop occurs while the key loads', async () => {
    let resolveKey: (value: { deepgramKey: string }) => void = () => {}
    mocks.loadKeys.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveKey = resolve
        }),
    )
    const { registerTranscriptionHandlers } = await import('../../electron/ipc/transcriptionHandlers')
    const window = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
    registerTranscriptionHandlers(() => window)
    const handler = (name: string) => mocks.handle.mock.calls.find(([channel]) => channel === name)?.[1]
    const id = '22222222-2222-4222-8222-222222222222'
    const pending = handler('stt:start')({}, id)
    const rejection = expect(pending).rejects.toThrow('start was cancelled')
    await handler('stt:stop')({}, id)
    resolveKey({ deepgramKey: 'key' })
    await rejection
    expect(mocks.instances).toHaveLength(0)
  })
})
