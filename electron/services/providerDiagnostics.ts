import { performance } from 'node:perf_hooks'
import { GoogleGenAI, ThinkingLevel } from '@google/genai'
import type { ProviderDiagnostic } from '../../src/types/ipc'
import { loadProviderKeys } from './keyVault'
import { streamGroq } from './groqService'

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l7sAAAAASUVORK5CYII='

async function check(
  provider: ProviderDiagnostic['provider'],
  key: string | undefined,
  run: (key: string, signal: AbortSignal) => Promise<void>,
): Promise<ProviderDiagnostic> {
  if (!key) return { provider, ok: false, message: 'No API key configured.' }
  const started = performance.now()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      run(key, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Connection timed out after 15 seconds.'))
          controller.abort()
        }, 15_000)
      }),
    ])
    return { provider, ok: true, latencyMs: Math.round(performance.now() - started), message: 'Connected.' }
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
        ? error.status
        : undefined
    const message = status
      ? `Provider returned HTTP ${status}.`
      : error instanceof Error && error.message === 'Connection timed out after 15 seconds.'
        ? error.message
        : 'Connection failed; check the key, model access, and network.'
    return { provider, ok: false, status, message }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

export async function testProviders(): Promise<ProviderDiagnostic[]> {
  const keys = await loadProviderKeys()
  return Promise.all([
    check('Groq', keys.groqKey, async (key, signal) => {
      for await (const text of streamGroq({
        apiKey: key,
        system: 'Answer briefly.',
        question: 'Say hello.',
        ultraFast: true,
        signal,
      })) {
        if (text) return
      }
      throw new Error('Empty response')
    }),
    check('Gemini', keys.geminiKey, async (key, signal) => {
      const client = new GoogleGenAI({ apiKey: key })
      const stream = await client.models.generateContentStream({
        model: 'gemini-3.5-flash-lite',
        contents: [{ inlineData: { mimeType: 'image/png', data: image } }, { text: 'Describe this image briefly.' }],
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          maxOutputTokens: 2500,
          abortSignal: signal,
        },
      })
      for await (const chunk of stream) if (chunk.text) return
      throw new Error('Empty response')
    }),
    check(
      'Deepgram',
      keys.deepgramKey,
      (key, signal) =>
        new Promise<void>((resolve, reject) => {
          const socket = new WebSocket('wss://api.deepgram.com/v1/listen?model=nova-3', ['token', key])
          const abort = () => {
            socket.close()
            reject(new DOMException('Cancelled', 'AbortError'))
          }
          signal.addEventListener('abort', abort, { once: true })
          socket.onopen = () => {
            signal.removeEventListener('abort', abort)
            socket.close()
            resolve()
          }
          socket.onerror = () => {
            signal.removeEventListener('abort', abort)
            socket.close()
            reject(new Error('WebSocket connection failed'))
          }
          socket.onclose = () => {
            signal.removeEventListener('abort', abort)
            reject(new Error('WebSocket closed before connecting'))
          }
        }),
    ),
  ])
}
