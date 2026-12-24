import { performance } from 'node:perf_hooks'
import { ApiError } from '@google/genai'
import Groq from 'groq-sdk'
import type { LatencyTelemetry, ModelTier, StreamFallback } from '../../src/types/ipc'
import { rateLimitHeaders, streamGroq, type GroqRequest } from './groqService'
import { GeminiModelTimeoutError, streamGemini, type GeminiChunk, type GeminiRequest } from './geminiVisionService'

export interface RouterRequest {
  groqKey?: string
  geminiKey?: string
  geminiModel?: string
  geminiFallbackModel?: string
  system: string
  context?: string
  question: string
  ultraFast: boolean
  tier?: ModelTier
  provider?: 'gemini'
  imageDataUrl?: string
  requestId?: string
  liveQuestion?: boolean
  retryAfter413?: boolean
  fastFallbackSystem?: string
  fastFallbackContext?: string
  maxOutputTokens?: number
  onOutputLimit?: () => void
  onFastFallback?: (reason: string) => void
  onRecovery?: (kind: StreamFallback, reason: string, compacted: boolean, warning?: 'groq-auth') => void
  signal: AbortSignal
}

type Providers = {
  groq: (request: GroqRequest) => AsyncGenerator<string>
  gemini: (request: GeminiRequest) => AsyncGenerator<GeminiChunk>
}

const defaultProviders: Providers = { groq: streamGroq, gemini: streamGemini }
class FirstTokenTimeout extends Error {}
class GeminiFirstTextTimeout extends Error {}
class GeminiDeepTimeout extends GeminiFirstTextTimeout {}
class GeminiFallbackTimeout extends GeminiFirstTextTimeout {}
class EmptyGroqResponse extends Error {}
class MissingGroqKey extends Error {}
class GeminiAlreadyStarted extends Error {}

export class GeminiFallbackCircuit {
  private failures = 0
  private openUntil = 0
  private lastFailureAt = 0

  remainingMs(): number {
    const remaining = this.openUntil - Date.now()
    if (this.openUntil && remaining <= 0) this.reset()
    return Math.max(0, remaining)
  }

  recordFailure(): void {
    if (this.failures && Date.now() - this.lastFailureAt > 60_000) this.reset()
    this.lastFailureAt = Date.now()
    this.failures++
    if (this.failures >= 2) this.openUntil = Date.now() + 45_000
  }

  reset(): void {
    this.failures = 0
    this.openUntil = 0
    this.lastFailureAt = 0
  }
}

const geminiFallbackCircuit = new GeminiFallbackCircuit()

function retryAfterSeconds(value: string | null | undefined): number | undefined {
  if (!value || !/^\d+(?:\.\d+)?$/.test(value.trim())) return undefined
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds <= Number.MAX_SAFE_INTEGER / 1000 ? seconds : undefined
}

export class GroqSmartCooldown {
  private readonly until = new Map<string, number>()

  remainingMs(key: string): number {
    const remaining = (this.until.get(key) ?? 0) - Date.now()
    if (remaining <= 0) this.until.delete(key)
    return Math.max(0, remaining)
  }

  record(key: string, retryAfter: string | null | undefined): void {
    const seconds = retryAfterSeconds(retryAfter) ?? 60
    for (const [savedKey, until] of this.until) {
      if (until <= Date.now()) this.until.delete(savedKey)
    }
    this.until.set(key, Date.now() + seconds * 1000)
  }
}

const groqSmartCooldown = new GroqSmartCooldown()

function providerCode(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  if ('code' in value && typeof value.code === 'string' && /^[a-z0-9_-]{1,60}$/i.test(value.code)) return value.code
  if ('error' in value && value.error && typeof value.error === 'object' && 'code' in value.error) {
    const code = value.error.code
    if (typeof code === 'string' && /^[a-z0-9_-]{1,60}$/i.test(code)) return code
  }
  return undefined
}

function failureDetails(error: unknown): { reason: string; status?: number; errorCode: string } {
  if (error instanceof FirstTokenTimeout)
    return { reason: 'first-text timeout after 2.5 seconds', errorCode: 'TIMEOUT' }
  if (error instanceof GeminiFirstTextTimeout || error instanceof GeminiModelTimeoutError)
    return { reason: error.message, errorCode: 'TIMEOUT' }
  if (error instanceof EmptyGroqResponse) return { reason: 'returned no text', errorCode: 'EMPTY_RESPONSE' }
  if (error instanceof Groq.APIConnectionTimeoutError) return { reason: 'connection timeout', errorCode: 'TIMEOUT' }
  if (error instanceof Groq.APIError || error instanceof ApiError) {
    const status = error.status
    const code = error instanceof Groq.APIError ? providerCode(error.error) : undefined
    return {
      reason: status === undefined ? 'Provider connection error' : `HTTP ${status}${code ? ` (${code})` : ''}`,
      status,
      errorCode: code ?? (status === undefined ? 'PROVIDER_ERROR' : `HTTP_${status}`),
    }
  }
  if (error instanceof Error && error.name === 'AbortError')
    return { reason: 'Request cancelled', errorCode: 'ABORTED' }
  return { reason: 'Provider request failed', errorCode: 'PROVIDER_ERROR' }
}

function canTryGemini(error: unknown): boolean {
  return (
    error instanceof MissingGroqKey ||
    error instanceof EmptyGroqResponse ||
    error instanceof FirstTokenTimeout ||
    error instanceof Groq.APIConnectionTimeoutError ||
    (error instanceof Groq.APIError &&
      (error.status === 401 ||
        error.status === 413 ||
        error.status === 429 ||
        (error.status >= 500 && error.status <= 599)))
  )
}

function canTryFast(error: unknown): boolean {
  return (
    error instanceof FirstTokenTimeout ||
    error instanceof Groq.APIConnectionTimeoutError ||
    (error instanceof Groq.APIError &&
      (error.status === 413 || error.status === 429 || (error.status >= 500 && error.status <= 599)))
  )
}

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
  circuit: GeminiFallbackCircuit = geminiFallbackCircuit,
  cooldown: GroqSmartCooldown = groqSmartCooldown,
): Promise<LatencyTelemetry> {
  if (request.liveQuestion && !request.imageDataUrl && request.provider !== 'gemini' && request.tier !== 'deep')
    return raceLiveText(request, onChunk, providers, circuit, cooldown)
  return routeSequential(request, onChunk, providers, circuit, cooldown)
}

function raceLiveText(
  request: RouterRequest,
  onChunk: (text: string, ttftMs: number | null, replace?: boolean) => void,
  providers: Providers,
  circuit: GeminiFallbackCircuit,
  cooldown: GroqSmartCooldown,
): Promise<LatencyTelemetry> {
  const started = performance.now()
  const primaryController = new AbortController()
  const hedgeController = new AbortController()
  let geminiStarted = false
  let geminiActive = false
  let winner: 'primary' | 'hedge' | undefined
  let firstTextMs: number | null = null
  let finished = false
  let primaryDone = false
  let hedgeStarted = false
  let hedgeDone = false
  let primaryError: unknown
  let hedgeError: unknown

  const coordinatedProviders: Providers = {
    ...providers,
    gemini: (options) => {
      if (geminiStarted)
        return (async function* (): AsyncGenerator<GeminiChunk> {
          throw new GeminiAlreadyStarted('Gemini is already handling this request.')
        })()
      geminiStarted = true
      return (async function* (): AsyncGenerator<GeminiChunk> {
        geminiActive = true
        try {
          yield* providers.gemini(options)
        } finally {
          geminiActive = false
        }
      })()
    },
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(hedgeTimer)
      clearTimeout(deadlineTimer)
      request.signal.removeEventListener('abort', onAbort)
    }
    const fail = (error: unknown) => {
      if (finished) return
      finished = true
      cleanup()
      primaryController.abort()
      hedgeController.abort()
      reject(error)
    }
    const onAbort = () => fail(new DOMException('Request cancelled.', 'AbortError'))
    const emitFrom = (source: 'primary' | 'hedge') => (text: string, _ttft: number | null, replace?: boolean) => {
      if (finished || request.signal.aborted || (winner && winner !== source) || !text) return
      if (!winner) {
        winner = source
        firstTextMs = performance.now() - started
        clearTimeout(hedgeTimer)
        clearTimeout(deadlineTimer)
        if (source === 'primary') hedgeController.abort()
        else {
          primaryController.abort()
          request.onRecovery?.('gemini-fallback', 'Parallel Gemini response', false)
        }
        if (replace) onChunk(text, firstTextMs, true)
        else onChunk(text, firstTextMs)
      } else {
        if (replace) onChunk(text, null, true)
        else onChunk(text, null)
      }
    }
    const settled = (source: 'primary' | 'hedge', error?: unknown) => {
      if (finished) return
      if (source === 'primary') {
        primaryDone = true
        primaryError = error
      } else {
        hedgeDone = true
        hedgeError = error
      }
      if (winner === source) {
        if (error !== undefined) fail(error)
        else if (firstTextMs === null) fail(new Error('The provider returned no text.'))
        else {
          finished = true
          cleanup()
          resolve({ ttftMs: firstTextMs, totalMs: performance.now() - started })
        }
      } else if (!winner && primaryDone && (!hedgeStarted || hedgeDone)) {
        fail(primaryError instanceof GeminiAlreadyStarted ? hedgeError : (primaryError ?? hedgeError))
      }
    }
    const guardedRecovery: RouterRequest['onRecovery'] = (kind, reason, compacted, warning) => {
      if (finished || (winner && winner !== 'primary')) return
      if (kind === 'gemini-fallback' && hedgeStarted) {
        if (warning) request.onRecovery?.(kind, reason, false, warning)
        return
      }
      if (warning) request.onRecovery?.(kind, reason, compacted, warning)
      else request.onRecovery?.(kind, reason, compacted)
    }
    const guardedOutputLimit = (source: 'primary' | 'hedge') => () => {
      if (!finished && winner === source) request.onOutputLimit?.()
    }
    const hedgeTimer = setTimeout(() => {
      if (finished || winner || geminiStarted || !request.geminiKey || circuit.remainingMs() > 0) return
      hedgeStarted = true
      void routeSequential(
        {
          ...request,
          provider: 'gemini',
          signal: hedgeController.signal,
          onRecovery: undefined,
          onOutputLimit: guardedOutputLimit('hedge'),
        },
        emitFrom('hedge'),
        coordinatedProviders,
        circuit,
        cooldown,
        true,
      ).then(
        () => settled('hedge'),
        (error: unknown) => settled('hedge', error),
      )
    }, 1000)
    const deadlineTimer = setTimeout(() => {
      if (geminiActive) circuit.recordFailure()
      fail(new Error('No AI provider returned text within 8 seconds. Please retry.'))
    }, 8000)
    request.signal.addEventListener('abort', onAbort, { once: true })
    if (request.signal.aborted) {
      onAbort()
      return
    }
    void routeSequential(
      {
        ...request,
        signal: primaryController.signal,
        onRecovery: guardedRecovery,
        onOutputLimit: guardedOutputLimit('primary'),
      },
      emitFrom('primary'),
      coordinatedProviders,
      circuit,
      cooldown,
    ).then(
      () => settled('primary'),
      (error: unknown) => settled('primary', error),
    )
  })
}

async function routeSequential(
  request: RouterRequest,
  onChunk: (text: string, ttftMs: number | null, replace?: boolean) => void,
  providers: Providers,
  circuit: GeminiFallbackCircuit,
  cooldown: GroqSmartCooldown,
  hedgedFallback = false,
): Promise<LatencyTelemetry> {
  const started = performance.now()
  let ttftMs: number | null = null
  let hop = request.retryAfter413 ? 1 : 0
  const mode = request.tier ?? (request.ultraFast ? 'fast' : 'smart')
  const log = (details: Record<string, unknown>) =>
    console.info('AI route:', { requestId: request.requestId, mode, ...details })
  const emit = (text: string, replace = false) => {
    if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
    if (!text) return
    const first = ttftMs === null
    if (first) ttftMs = performance.now() - started
    if (replace) onChunk(text, first ? ttftMs : null, true)
    else onChunk(text, first ? ttftMs : null)
  }
  const gemini = async (
    deep = false,
    timeoutMs = request.imageDataUrl ? 40_000 : 30_000,
    fallback = false,
    reason = 'Selected provider',
    system = request.system,
    context = request.context,
  ) => {
    if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
    if (!request.geminiKey) throw new Error('Gemini API key is required for this request or fallback.')
    const currentHop = ++hop
    let currentModel = deep && !request.imageDataUrl ? 'gemini-3.6-flash' : (request.geminiModel ?? 'gemini-3.8-flash')
    let currentAttempt = 1
    if (request.imageDataUrl) currentModel = deep ? 'gemini-3.6-flash' : 'gemini-3.5-flash-lite'
    const attemptStarted = performance.now()
    const controller = new AbortController()
    const abortGemini = () => controller.abort()
    request.signal.addEventListener('abort', abortGemini, { once: true })
    if (request.signal.aborted) controller.abort()
    const iterator = providers.gemini({
      apiKey: request.geminiKey,
      system,
      question: context ? `${context}\n\nCurrent question:\n${request.question}` : request.question,
      imageDataUrl: request.imageDataUrl,
      deep: Boolean(request.imageDataUrl && deep),
      model: deep && !request.imageDataUrl ? 'gemini-3.6-flash' : request.geminiModel,
      fallbackModel: deep && !request.imageDataUrl ? 'gemini-4-hydrogen' : request.geminiFallbackModel,
      fastFailOverload:
        deep && !request.imageDataUrl && Boolean(request.groqKey && request.fastFallbackSystem !== undefined),
      firstTextTimeoutMs: fallback && request.liveQuestion ? 3000 : undefined,
      maxOutputTokens: request.maxOutputTokens,
      onOutputLimit: request.onOutputLimit,
      onModelAttempt: (event) => {
        currentModel = event.model
        currentAttempt = event.attempt
        log({
          provider: 'Gemini',
          role: fallback || event.attempt > 1 ? 'fallback' : 'primary',
          hop: currentHop,
          ...event,
          reason: event.reason ?? reason,
        })
      },
      signal: controller.signal,
    })
    try {
      const first = await firstToken(
        iterator.next(),
        request.signal,
        timeoutMs,
        fallback && request.liveQuestion
          ? new GeminiFallbackTimeout('Gemini fallback did not return text within 30 seconds.')
          : timeoutMs === 6500
            ? new GeminiDeepTimeout('Gemini Deep did not return text within 6.5 seconds.')
            : new GeminiFirstTextTimeout(
                request.imageDataUrl
                  ? 'Gemini did not return a screenshot answer within 40 seconds. Please retry.'
                  : 'Gemini did not return an answer within 30 seconds. Please retry; for text, try Fast or Smart if not already selected.',
              ),
      )
      const emitGemini = (chunk: GeminiChunk) => {
        if (typeof chunk === 'string') emit(chunk)
        else emit(chunk.replacement, true)
      }
      if (first.done) throw new Error('Gemini returned no text.')
      emitGemini(first.value)
      if (fallback && request.liveQuestion) circuit.reset()
      for await (const chunk of iterator) emitGemini(chunk)
    } catch (error) {
      log({
        event: 'hop-failure',
        provider: 'Gemini',
        role: fallback || currentAttempt > 1 ? 'fallback' : 'primary',
        model: currentModel,
        hop: currentHop,
        attempt: currentAttempt,
        elapsedMs: Math.round(performance.now() - attemptStarted),
        ...failureDetails(error),
      })
      if (
        fallback &&
        request.liveQuestion &&
        !request.signal.aborted &&
        ttftMs === null &&
        (error instanceof GeminiFallbackTimeout ||
          error instanceof GeminiModelTimeoutError ||
          (error instanceof ApiError && error.status === 503))
      )
        circuit.recordFailure()
      throw error
    } finally {
      controller.abort()
      request.signal.removeEventListener('abort', abortGemini)
    }
  }

  const groq = async (
    system: string,
    ultraFast: boolean,
    fallback = false,
    reason = 'Manual model setting',
    context = request.context,
  ) => {
    if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
    if (!request.groqKey) throw new MissingGroqKey('Groq API key is required for text requests.')
    const currentHop = ++hop
    const model = ultraFast ? 'openai/gpt-oss-20b' : 'openai/gpt-oss-120b'
    const attemptStarted = performance.now()
    const details = { provider: 'Groq', role: fallback ? 'fallback' : 'primary', model, hop: currentHop, attempt: 1 }
    log({ event: 'start', ...details, elapsedMs: 0, reason })
    const controller = new AbortController()
    const abortGroq = () => controller.abort()
    request.signal.addEventListener('abort', abortGroq, { once: true })
    if (request.signal.aborted) controller.abort()
    const iterator = providers.groq({
      apiKey: request.groqKey,
      system,
      question: request.question,
      context,
      ultraFast,
      maxOutputTokens: request.maxOutputTokens,
      onOutputLimit: request.onOutputLimit,
      signal: controller.signal,
    })
    try {
      const first = await firstToken(
        iterator.next(),
        request.signal,
        2500,
        new FirstTokenTimeout('Groq did not respond within 2.5 seconds.'),
      )
      if (first.done) throw new EmptyGroqResponse('Groq returned no text.')
      log({ event: 'first-text', ...details, elapsedMs: Math.round(performance.now() - attemptStarted), reason })
      emit(first.value)
      for await (const text of iterator) emit(text)
    } catch (error) {
      log({
        event: 'failure',
        ...details,
        elapsedMs: Math.round(performance.now() - attemptStarted),
        ...failureDetails(error),
      })
      throw error
    } finally {
      controller.abort()
      request.signal.removeEventListener('abort', abortGroq)
    }
  }

  if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
  if (request.imageDataUrl || request.provider === 'gemini') {
    await gemini(
      Boolean(request.imageDataUrl && request.tier === 'deep'),
      undefined,
      hedgedFallback,
      request.imageDataUrl ? 'Screenshot analysis' : hedgedFallback ? 'Parallel Gemini response' : 'Manual Gemini selection',
    )
  } else if (request.tier === 'deep') {
    if (!request.groqKey || request.fastFallbackSystem === undefined) {
      await gemini(true, undefined, false, 'Manual Deep setting')
    } else {
      try {
        await gemini(true, 6500, false, 'Manual Deep setting')
      } catch (error) {
        if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
        if (
          ttftMs !== null ||
          !(
            error instanceof GeminiDeepTimeout ||
            (error instanceof ApiError && (error.status === 429 || (error.status >= 500 && error.status <= 599)))
          )
        )
          throw error
        const reason =
          error instanceof GeminiDeepTimeout ? error.message : `Gemini Deep ${failureDetails(error).reason}`
        request.onFastFallback?.(reason)
        await groq(request.fastFallbackSystem, true, true, reason, request.fastFallbackContext)
      }
    }
  } else {
    let fallbackSystem = request.system
    let fallbackContext = request.context
    const cooling = Boolean(
      request.liveQuestion && mode === 'smart' && request.groqKey && cooldown.remainingMs(request.groqKey) > 0,
    )
    if (cooling) {
      fallbackSystem = request.fastFallbackSystem ?? request.system
      fallbackContext = request.fastFallbackContext ?? request.context
      request.onRecovery?.(
        'groq-fast-recovery',
        'Groq Smart cooldown',
        fallbackSystem !== request.system || fallbackContext !== request.context,
      )
    }
    try {
      await groq(
        fallbackSystem,
        cooling || (request.tier ? request.tier === 'fast' : request.ultraFast),
        Boolean(request.retryAfter413),
        cooling
          ? 'Groq Smart cooldown'
          : request.retryAfter413
            ? 'Groq HTTP 413; retrying with shortened previous answers'
            : 'Manual model setting',
        fallbackContext,
      )
    } catch (error) {
      if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
      if (ttftMs !== null) throw error
      if (
        !cooling &&
        mode === 'smart' &&
        request.groqKey &&
        error instanceof Groq.APIError &&
        (error.status === 429 || error.status === 413)
      ) {
        const retryAfter = rateLimitHeaders(error.headers)['retry-after']
        const retrySeconds = retryAfterSeconds(retryAfter)
        if (
          error.status === 429 ||
          (error.status === 413 &&
            providerCode(error.error) === 'rate_limit_exceeded' &&
            retrySeconds !== undefined &&
            retrySeconds > 0)
        )
          cooldown.record(request.groqKey, retryAfter)
      }
      let lastError = error
      const recoverySystem = request.fastFallbackSystem
      const recoveryContext = request.fastFallbackContext ?? request.context
      const canShorten =
        recoverySystem !== undefined &&
        recoverySystem.length + (recoveryContext?.length ?? 0) < fallbackSystem.length + (fallbackContext?.length ?? 0)
      const smartRecovery = Boolean(
        !cooling &&
        request.liveQuestion &&
        mode === 'smart' &&
        recoverySystem !== undefined &&
        canTryFast(error) &&
        (!(error instanceof Groq.APIError && error.status === 413) || canShorten),
      )
      if (
        request.liveQuestion &&
        mode === 'fast' &&
        error instanceof Groq.APIError &&
        error.status === 413 &&
        recoverySystem !== undefined &&
        canShorten
      ) {
        fallbackSystem = recoverySystem
        fallbackContext = recoveryContext
        const reason = `Groq Fast ${failureDetails(error).reason}`
        request.onRecovery?.('groq-fast-recovery', reason, true)
        try {
          await groq(fallbackSystem, true, true, reason, fallbackContext)
          if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
          if (ttftMs === null) throw new Error('The provider returned no text.')
          return { ttftMs, totalMs: performance.now() - started }
        } catch (fastError) {
          if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
          if (ttftMs !== null) throw fastError
          lastError = fastError
        }
      }
      if (
        !smartRecovery &&
        error instanceof Groq.APIError &&
        (error.status === 413 || error.status === 429) &&
        recoverySystem !== undefined &&
        canShorten
      ) {
        fallbackSystem = recoverySystem
        fallbackContext = recoveryContext
      }
      if (smartRecovery && recoverySystem !== undefined) {
        const compacted = error instanceof Groq.APIError && (error.status === 413 || error.status === 429)
        if (compacted) {
          fallbackSystem = recoverySystem
          fallbackContext = request.fastFallbackContext ?? request.context
        }
        const reason = `Groq Smart ${failureDetails(error).reason}`
        request.onRecovery?.('groq-fast-recovery', reason, compacted)
        try {
          await groq(fallbackSystem, true, true, reason, fallbackContext)
          if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
          if (ttftMs === null) throw new Error('The provider returned no text.')
          return { ttftMs, totalMs: performance.now() - started }
        } catch (fastError) {
          if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
          if (ttftMs !== null) throw fastError
          if (fastError instanceof Groq.APIError && fastError.status === 413) {
            fallbackSystem = recoverySystem
            fallbackContext = request.fastFallbackContext
          }
          lastError = fastError
        }
      }
      if (
        !canTryGemini(lastError) &&
        !((smartRecovery || cooling) && lastError instanceof Groq.APIError && lastError.status === 413)
      )
        throw lastError
      if (lastError instanceof EmptyGroqResponse) {
        if (!request.geminiKey)
          throw new Error('Groq returned no text. Add a Gemini API key to enable fallback, or try again.')
        console.warn('Groq returned no text; trying Gemini fallback.')
      }
      const isGroqAuth = (failure: unknown) =>
        failure instanceof MissingGroqKey || (failure instanceof Groq.APIError && failure.status === 401)
      const authFailure = isGroqAuth(lastError)
      if (!request.geminiKey) {
        if (authFailure)
          throw new Error('Groq API key is missing or rejected, and a Gemini API key is required for fallback.')
        throw lastError
      }
      const isGroqLimit = (failure: unknown) =>
        failure instanceof Groq.APIError && (failure.status === 413 || failure.status === 429)
      if (request.liveQuestion && !authFailure && !isGroqLimit(error) && !isGroqLimit(lastError)) {
        const remaining = circuit.remainingMs()
        if (remaining > 0) {
          const reason = `Gemini fallback cooldown (${Math.ceil(remaining / 1000)} seconds remaining)`
          log({
            event: 'skipped',
            provider: 'Gemini',
            role: 'fallback',
            model: request.geminiModel ?? 'gemini-3.8-flash',
            hop: hop + 1,
            attempt: 0,
            elapsedMs: 0,
            errorCode: 'CIRCUIT_OPEN',
            reason,
          })
          throw new Error(`${reason}. Try again later or select a different mode.`)
        }
      }
      const reason = authFailure
        ? lastError instanceof MissingGroqKey
          ? 'Groq API key is missing'
          : 'Groq API key was rejected (HTTP 401)'
        : `Groq ${smartRecovery ? 'Fast recovery' : mode === 'fast' ? 'Fast' : 'Smart'} ${failureDetails(lastError).reason}`
      const isRateLimit = (failure: unknown) =>
        failure instanceof Groq.APIError &&
        (failure.status === 429 || (failure.status === 413 && providerCode(failure.error) === 'rate_limit_exceeded'))
      if (authFailure || isRateLimit(error) || isRateLimit(lastError))
        log({
          event: 'fallback-transition',
          transition: authFailure ? 'groq_auth_error -> gemini_fallback' : 'groq_rate_limit -> gemini_fallback',
          reason,
        })
      const compacted = fallbackSystem !== request.system || fallbackContext !== request.context
      if (authFailure) request.onRecovery?.('gemini-fallback', reason, compacted, 'groq-auth')
      else request.onRecovery?.('gemini-fallback', reason, compacted)
      await gemini(false, 30_000, true, reason, fallbackSystem, fallbackContext)
    }
  }
  if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
  if (ttftMs === null) throw new Error('The provider returned no text.')
  return { ttftMs, totalMs: performance.now() - started }
}
