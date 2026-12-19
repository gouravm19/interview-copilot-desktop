import { performance } from 'node:perf_hooks'
import Groq from 'groq-sdk'
import type { LatencyTelemetry, ModelTier } from '../../src/types/ipc'
import { streamGroq, type GroqRequest } from './groqService'
import { streamGemini, type GeminiChunk, type GeminiRequest } from './geminiVisionService'

export interface RouterRequest {
  groqKey?: string
  geminiKey?: string
  geminiModel?: string
  geminiFallbackModel?: string
  system: string
  question: string
  ultraFast: boolean
  tier?: ModelTier
  provider?: 'gemini'
  imageDataUrl?: string
  signal: AbortSignal
}

type Providers = {
  groq: (request: GroqRequest) => AsyncGenerator<string>
  gemini: (request: GeminiRequest) => AsyncGenerator<GeminiChunk>
}

const defaultProviders: Providers = { groq: streamGroq, gemini: streamGemini }
class FirstTokenTimeout extends Error {}
class EmptyGroqResponse extends Error {}

function firstToken<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs: number, timeoutError: Error): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(new DOMException('Request cancelled.', 'AbortError'))
    }
    timer = setTimeout(() => {
      cleanup()
      reject(timeoutError)
    }, timeoutMs)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    promise.then(
      (value) => {
        cleanup()
        resolve(value)
      },
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

export async function routeStream(
  request: RouterRequest,
  onChunk: (text: string, ttftMs: number | null, replace?: boolean) => void,
  providers: Providers = defaultProviders,
): Promise<LatencyTelemetry> {
  const started = performance.now()
  let ttftMs: number | null = null
  const emit = (text: string, replace = false) => {
    if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
    if (!text) return
    const first = ttftMs === null
    if (first) ttftMs = performance.now() - started
    if (replace) onChunk(text, first ? ttftMs : null, true)
    else onChunk(text, first ? ttftMs : null)
  }
  const gemini = async (deep = false) => {
    if (!request.geminiKey) throw new Error('Gemini API key is required for this request or fallback.')
    const controller = new AbortController()
    const abortGemini = () => controller.abort()
    request.signal.addEventListener('abort', abortGemini, { once: true })
    if (request.signal.aborted) controller.abort()
    const iterator = providers.gemini({
      apiKey: request.geminiKey,
      system: request.system,
      question: request.question,
      imageDataUrl: request.imageDataUrl,
      deep: Boolean(request.imageDataUrl && deep),
      model: deep && !request.imageDataUrl ? 'gemini-3.6-flash' : request.geminiModel,
      fallbackModel: deep && !request.imageDataUrl ? 'gemini-4-hydrogen' : request.geminiFallbackModel,
      signal: controller.signal,
    })
    try {
      const first = await firstToken(
        iterator.next(),
        request.signal,
        request.imageDataUrl ? 40_000 : 30_000,
        new Error(
          request.imageDataUrl
            ? 'Gemini did not return a screenshot answer within 40 seconds. Please retry.'
            : 'Gemini did not return an answer within 30 seconds. Please retry or select Fast or Smart for text questions.',
        ),
      )
      const emitGemini = (chunk: GeminiChunk) => {
        if (typeof chunk === 'string') emit(chunk)
        else emit(chunk.replacement, true)
      }
      if (!first.done) emitGemini(first.value)
      for await (const chunk of iterator) emitGemini(chunk)
    } finally {
      controller.abort()
      request.signal.removeEventListener('abort', abortGemini)
    }
  }

  if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
  if (request.imageDataUrl || request.provider === 'gemini') {
    await gemini(Boolean(request.imageDataUrl && request.tier === 'deep'))
  } else if (request.tier === 'deep') {
    await gemini(true)
  } else {
    if (!request.groqKey) throw new Error('Groq API key is required for text requests.')
    const controller = new AbortController()
    const abortGroq = () => controller.abort()
    request.signal.addEventListener('abort', abortGroq, { once: true })
    const iterator = providers.groq({
      apiKey: request.groqKey,
      system: request.system,
      question: request.question,
      ultraFast: request.tier ? request.tier === 'fast' : request.ultraFast,
      signal: controller.signal,
    })
    try {
      const first = await firstToken(
        iterator.next(),
        request.signal,
        2500,
        new FirstTokenTimeout('Groq did not respond within 2.5 seconds.'),
      )
      if (!first.done) emit(first.value)
      if (first.done) throw new EmptyGroqResponse('Groq returned no text.')
      for await (const text of iterator) emit(text)
    } catch (error) {
      if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
      if (
        ttftMs !== null ||
        !(
          error instanceof EmptyGroqResponse ||
          error instanceof FirstTokenTimeout ||
          error instanceof Groq.RateLimitError ||
          error instanceof Groq.APIConnectionTimeoutError
        )
      ) {
        throw error
      }
      if (error instanceof EmptyGroqResponse) {
        if (!request.geminiKey)
          throw new Error('Groq returned no text. Add a Gemini API key to enable fallback, or try again.')
        console.warn('Groq returned no text; trying Gemini fallback.')
      }
      controller.abort()
      await gemini()
    } finally {
      controller.abort()
      request.signal.removeEventListener('abort', abortGroq)
    }
  }
  if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
  if (ttftMs === null) throw new Error('The provider returned no text.')
  return { ttftMs, totalMs: performance.now() - started }
}
