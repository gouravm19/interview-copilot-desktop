import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ loadKeys: vi.fn(), groq: vi.fn(), gemini: vi.fn() }))
vi.mock('../../electron/services/keyVault', () => ({ loadProviderKeys: mocks.loadKeys }))
vi.mock('../../electron/services/groqService', () => ({ streamGroq: mocks.groq }))
vi.mock('@google/genai', () => ({
  ThinkingLevel: { MINIMAL: 'MINIMAL' },
  GoogleGenAI: class {
    models = { generateContentStream: mocks.gemini }
  },
}))

import { testProviders } from '../../electron/services/providerDiagnostics'

describe('provider diagnostics', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('uses only generic test input and reports provider connectivity', async () => {
    class Socket {
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      onclose: (() => void) | null = null
      constructor() {
        queueMicrotask(() => this.onopen?.())
      }
      close() {}
    }
    vi.stubGlobal('WebSocket', Socket)
    mocks.loadKeys.mockResolvedValue({ groqKey: 'key', geminiKey: 'key', deepgramKey: 'key' })
    mocks.groq.mockImplementation(async function* () {
      yield 'hello'
    })
    mocks.gemini.mockResolvedValue(
      (async function* () {
        yield { text: 'image' }
      })(),
    )
    const results = await testProviders()
    expect(results).toEqual([
      expect.objectContaining({ provider: 'Groq', ok: true, latencyMs: expect.any(Number) }),
      expect.objectContaining({ provider: 'Gemini', ok: true, latencyMs: expect.any(Number) }),
      expect.objectContaining({ provider: 'Deepgram', ok: true, latencyMs: expect.any(Number) }),
    ])
    expect(mocks.groq).toHaveBeenCalledWith(expect.objectContaining({ question: 'Say hello.' }))
    expect(mocks.gemini).toHaveBeenCalledWith(expect.objectContaining({ model: 'gemini-3.5-flash-lite' }))
  })

  it('reports missing keys and HTTP failures without exposing provider messages', async () => {
    mocks.loadKeys.mockResolvedValue({ groqKey: 'key' })
    mocks.groq.mockImplementation(async function* () {
      yield await Promise.reject(Object.assign(new Error('private data'), { status: 401 }))
    })
    const results = await testProviders()
    expect(results).toEqual([
      { provider: 'Groq', ok: false, status: 401, message: 'Provider returned HTTP 401.' },
      { provider: 'Gemini', ok: false, message: 'No API key configured.' },
      { provider: 'Deepgram', ok: false, message: 'No API key configured.' },
    ])
  })
})
