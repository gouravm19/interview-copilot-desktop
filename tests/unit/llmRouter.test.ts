import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Groq from 'groq-sdk'
import { ApiError } from '@google/genai'
import {
  GeminiFallbackCircuit,
  GroqSmartCooldown,
  routeStream,
  type RouterRequest,
} from '../../electron/services/llmRouter'
import { GeminiModelTimeoutError } from '../../electron/services/geminiVisionService'
import type { GeminiRequest } from '../../electron/services/geminiVisionService'
import type { GroqRequest } from '../../electron/services/groqService'

let keyNumber = 0
beforeEach(() => {
  keyNumber++
})
const request = (signal: AbortSignal): RouterRequest & { groqKey: string; geminiKey: string } => ({
  groqKey: `groq-test-${keyNumber}`,
  geminiKey: 'gemini-test',
  system: 'system',
  question: 'question',
  ultraFast: false,
  signal,
})

describe('streaming router', () => {
  afterEach(() => vi.useRealTimers())

  it('does not start Gemini when Groq produces text within one second', async () => {
    vi.useFakeTimers()
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true },
      vi.fn(),
      {
        groq: async function* () {
          yield 'quick'
          await new Promise<void>((resolve) => setTimeout(resolve, 9000))
          yield ' complete'
        },
        gemini,
      },
    )
    await vi.advanceTimersByTimeAsync(9000)
    await result
    expect(gemini).not.toHaveBeenCalled()
  })

  it('starts Gemini after one second and cancels Groq when Gemini answers first', async () => {
    vi.useFakeTimers()
    let groqSignal: AbortSignal | undefined
    const onChunk = vi.fn()
    const onRecovery = vi.fn()
    const gemini = vi.fn(async function* (options: GeminiRequest) {
      expect(options.question).toContain('previous partial answer')
      yield 'Gemini answer'
    })
    const result = routeStream(
      {
        ...request(new AbortController().signal),
        tier: 'fast',
        liveQuestion: true,
        context: 'previous partial answer',
        onRecovery,
      },
      onChunk,
      {
        groq: async function* (options) {
          groqSignal = options.signal
          await new Promise<void>((resolve) => setTimeout(resolve, 1500))
          yield 'late Groq answer'
        },
        gemini,
      },
    )
    await vi.advanceTimersByTimeAsync(999)
    expect(gemini).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await result
    expect(groqSignal?.aborted).toBe(true)
    expect(onRecovery).toHaveBeenCalledWith('gemini-fallback', 'Parallel Gemini response', false)
    expect(onChunk).toHaveBeenCalledOnce()
    expect(onChunk).toHaveBeenCalledWith('Gemini answer', expect.any(Number))
    await vi.advanceTimersByTimeAsync(500)
    expect(onChunk).toHaveBeenCalledOnce()
  })

  it('cancels the parallel Gemini request when Groq answers first', async () => {
    vi.useFakeTimers()
    let geminiSignal: AbortSignal | undefined
    const onChunk = vi.fn()
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true },
      onChunk,
      {
        groq: async function* () {
          await new Promise<void>((resolve) => setTimeout(resolve, 1500))
          yield 'Groq answer'
        },
        gemini: async function* (options) {
          geminiSignal = options.signal
          await new Promise<void>((resolve) => setTimeout(resolve, 1000))
          yield 'late Gemini answer'
        },
      },
    )
    await vi.advanceTimersByTimeAsync(1500)
    await result
    expect(geminiSignal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(onChunk).toHaveBeenCalledOnce()
    expect(onChunk).toHaveBeenCalledWith('Groq answer', expect.any(Number))
  })

  it('aborts both providers and reports the eight-second first-text deadline', async () => {
    vi.useFakeTimers()
    let groqSignal: AbortSignal | undefined
    let geminiSignal: AbortSignal | undefined
    const circuit = new GeminiFallbackCircuit()
    const gemini = vi.fn(async function* (options: GeminiRequest) {
      geminiSignal = options.signal
      await new Promise(() => {})
      yield 'late'
    })
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true },
      vi.fn(),
      {
        groq: async function* (options) {
          groqSignal = options.signal
          await new Promise(() => {})
          yield 'late'
        },
        gemini,
      },
      circuit,
    )
    const assertion = expect(result).rejects.toThrow('No AI provider returned text within 8 seconds.')
    await vi.advanceTimersByTimeAsync(7999)
    expect(gemini).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    await assertion
    expect(groqSignal?.aborted).toBe(true)
    expect(geminiSignal?.aborted).toBe(true)
    circuit.recordFailure()
    expect(circuit.remainingMs()).toBe(45_000)
  })

  it.each([500, 1500])('cancels the live race after %i ms without starting extra requests', async (cancelAt) => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const gemini = vi.fn(async function* () {
      await new Promise(() => {})
      yield 'late'
    })
    const result = routeStream({ ...request(controller.signal), tier: 'fast', liveQuestion: true }, vi.fn(), {
      groq: async function* () {
        await new Promise(() => {})
        yield 'late'
      },
      gemini,
    })
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(cancelAt)
    controller.abort()
    await assertion
    await vi.advanceTimersByTimeAsync(8000)
    expect(gemini).toHaveBeenCalledTimes(cancelAt < 1000 ? 0 : 1)
  })

  it('keeps waiting for Groq if the parallel Gemini request fails', async () => {
    vi.useFakeTimers()
    const onChunk = vi.fn()
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true },
      onChunk,
      {
        groq: async function* () {
          await new Promise<void>((resolve) => setTimeout(resolve, 1500))
          yield 'Groq answer'
        },
        gemini: async function* () {
          yield await Promise.reject(new ApiError({ status: 503, message: 'unavailable' }))
        },
      },
    )
    await vi.advanceTimersByTimeAsync(1500)
    await result
    expect(onChunk).toHaveBeenCalledWith('Groq answer', expect.any(Number))
  })

  it('keeps the winning partial answer and does not switch after a stream failure', async () => {
    vi.useFakeTimers()
    const onChunk = vi.fn()
    let geminiSignal: AbortSignal | undefined
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true },
      onChunk,
      {
        groq: async function* () {
          await new Promise<void>((resolve) => setTimeout(resolve, 1500))
          yield 'partial'
          throw new Error('stream interrupted')
        },
        gemini: async function* (options) {
          geminiSignal = options.signal
          await new Promise<void>((resolve) => setTimeout(resolve, 1000))
          yield 'late'
        },
      },
    )
    const assertion = expect(result).rejects.toThrow('stream interrupted')
    await vi.advanceTimersByTimeAsync(1500)
    await assertion
    expect(geminiSignal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(onChunk).toHaveBeenCalledOnce()
    expect(onChunk).toHaveBeenCalledWith('partial', expect.any(Number))
  })

  it('retains the Groq auth warning and avoids duplicate Gemini calls during a race', async () => {
    vi.useFakeTimers()
    const recovery = vi.fn()
    const gemini = vi.fn(async function* () {
      await new Promise<void>((resolve) => setTimeout(resolve, 1000))
      yield 'Gemini answer'
    })
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true, onRecovery: recovery },
      vi.fn(),
      {
        groq: async function* () {
          await new Promise<void>((resolve) => setTimeout(resolve, 1500))
          yield await Promise.reject(new Groq.APIError(401, {}, 'invalid key', new Headers()))
        },
        gemini,
      },
    )
    await vi.advanceTimersByTimeAsync(2000)
    await result
    expect(gemini).toHaveBeenCalledOnce()
    expect(recovery).toHaveBeenCalledWith('gemini-fallback', 'Groq API key was rejected (HTTP 401)', false, 'groq-auth')
  })

  it('skips Smart during its retry-after cooldown and retries it after expiry', async () => {
    vi.useFakeTimers()
    const cooldown = new GroqSmartCooldown()
    const circuit = new GeminiFallbackCircuit()
    const groq = vi.fn(async function* (options: GroqRequest) {
      if (!options.ultraFast && groq.mock.calls.length === 1)
        throw new Groq.RateLimitError(429, {}, 'limited', new Headers({ 'retry-after': '7' }))
      yield 'answer'
    })
    const providers = {
      groq,
      gemini: async function* () {
        yield 'unused'
      },
    }
    const options = {
      ...request(new AbortController().signal),
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
    }
    await routeStream(options, vi.fn(), providers, circuit, cooldown)
    await routeStream(options, vi.fn(), providers, circuit, cooldown)
    expect(groq.mock.calls.map(([value]) => value.ultraFast)).toEqual([false, true, true])
    await vi.advanceTimersByTimeAsync(7000)
    await routeStream(options, vi.fn(), providers, circuit, cooldown)
    expect(groq.mock.calls.at(-1)?.[0].ultraFast).toBe(false)
  })

  it('uses a 60-second cooldown for missing or invalid retry-after values per key', async () => {
    vi.useFakeTimers()
    const cooldown = new GroqSmartCooldown()
    cooldown.record('one', undefined)
    cooldown.record('two', 'not-a-number')
    expect(cooldown.remainingMs('one')).toBe(60_000)
    expect(cooldown.remainingMs('two')).toBe(60_000)
    expect(cooldown.remainingMs('three')).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(cooldown.remainingMs('one')).toBe(0)
  })

  it('uses the provider retry-after on a Smart 413 rate limit for subsequent live questions', async () => {
    vi.useFakeTimers()
    const cooldown = new GroqSmartCooldown()
    const groq = vi.fn(async function* (options: GroqRequest) {
      if (!options.ultraFast && groq.mock.calls.length === 1)
        throw new Groq.APIError(
          413,
          { error: { code: 'rate_limit_exceeded' } },
          'limited',
          new Headers({ 'retry-after': '38' }),
        )
      yield 'answer'
    })
    const providers = {
      groq,
      gemini: async function* () {
        yield 'unused'
      },
    }
    const options = {
      ...request(new AbortController().signal),
      system: 'full profile and instructions',
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
    }
    const onRecovery = vi.fn()
    await routeStream({ ...options, onRecovery }, vi.fn(), providers, new GeminiFallbackCircuit(), cooldown)
    expect(cooldown.remainingMs(options.groqKey)).toBe(38_000)
    await routeStream({ ...options, onRecovery }, vi.fn(), providers, new GeminiFallbackCircuit(), cooldown)
    expect(groq.mock.calls.map(([value]) => value.ultraFast)).toEqual([false, true, true])
    expect(onRecovery).toHaveBeenLastCalledWith('groq-fast-recovery', 'Groq Smart cooldown', true)
    await vi.advanceTimersByTimeAsync(38_000)
    await routeStream(options, vi.fn(), providers, new GeminiFallbackCircuit(), cooldown)
    expect(groq.mock.calls.at(-1)?.[0].ultraFast).toBe(false)
  })

  it.each([
    [undefined, 'rate_limit_exceeded'],
    ['invalid', 'rate_limit_exceeded'],
    ['0', 'rate_limit_exceeded'],
    ['38', 'request_too_large'],
  ])('does not cool down Smart on 413 without a usable quota retry (header: %s, code: %s)', async (header, code) => {
    const cooldown = new GroqSmartCooldown()
    const groq = vi.fn(async function* (options: GroqRequest) {
      if (!options.ultraFast)
        throw new Groq.APIError(413, { code }, 'too large', new Headers(header ? { 'retry-after': header } : {}))
      yield 'answer'
    })
    const options = {
      ...request(new AbortController().signal),
      system: 'full profile and instructions',
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
    }
    await routeStream(
      options,
      vi.fn(),
      {
        groq,
        gemini: async function* () {
          yield 'unused'
        },
      },
      new GeminiFallbackCircuit(),
      cooldown,
    )
    expect(cooldown.remainingMs(options.groqKey)).toBe(0)
    expect(groq.mock.calls.map(([value]) => value.ultraFast)).toEqual([false, true])
  })

  it('still falls back and uses the default cooldown when reading error headers throws', async () => {
    const cooldown = new GroqSmartCooldown()
    const headers = new Headers()
    vi.spyOn(headers, 'get').mockImplementation(() => {
      throw new Error('bad headers')
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const groq = vi.fn(async function* (options: GroqRequest) {
      if (!options.ultraFast) throw new Groq.RateLimitError(429, {}, 'limited', headers)
      yield 'fast answer'
    })
    const options = {
      ...request(new AbortController().signal),
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
    }
    try {
      await routeStream(
        options,
        vi.fn(),
        {
          groq,
          gemini: async function* () {
            yield 'unused'
          },
        },
        new GeminiFallbackCircuit(),
        cooldown,
      )
      expect(groq.mock.calls.map(([value]) => value.ultraFast)).toEqual([false, true])
      expect(cooldown.remainingMs(options.groqKey)).toBeGreaterThan(58_000)
      expect(warning).toHaveBeenCalledWith('Unable to read Groq rate-limit headers.')
    } finally {
      warning.mockRestore()
    }
  })

  it('streams chunks and reports latency once on the first token', async () => {
    const onChunk = vi.fn()
    const gemini = vi.fn(async function* () {
      yield 'fallback'
    })
    const metrics = await routeStream(request(new AbortController().signal), onChunk, {
      groq: async function* () {
        yield 'hello'
        yield ' world'
      },
      gemini,
    })
    expect(onChunk).toHaveBeenNthCalledWith(1, 'hello', expect.any(Number))
    expect(onChunk).toHaveBeenNthCalledWith(2, ' world', null)
    expect(metrics.totalMs).toBeGreaterThanOrEqual(metrics.ttftMs)
    expect(gemini).not.toHaveBeenCalled()
  })

  it('falls back on rate limits before any text', async () => {
    const onChunk = vi.fn()
    await routeStream(request(new AbortController().signal), onChunk, {
      groq: async function* () {
        yield await Promise.reject(new Groq.RateLimitError(429, {}, 'rate limited', new Headers()))
      },
      gemini: async function* () {
        yield 'fallback'
      },
    })
    expect(onChunk).toHaveBeenCalledWith('fallback', expect.any(Number))
  })

  it.each(['missing', '401'] as const)(
    'uses Gemini and warns on Groq %s without a rate-limit cooldown',
    async (failure) => {
      const cooldown = new GroqSmartCooldown()
      const circuit = new GeminiFallbackCircuit()
      circuit.recordFailure()
      circuit.recordFailure()
      const recovery = vi.fn()
      const onChunk = vi.fn()
      const groq = vi.fn(async function* () {
        yield await Promise.reject(new Groq.APIError(401, {}, 'invalid key', new Headers()))
      })
      const gemini = vi.fn(async function* () {
        yield 'Gemini answer'
      })
      const log = vi.spyOn(console, 'info').mockImplementation(() => {})
      const options = {
        ...request(new AbortController().signal),
        groqKey: failure === 'missing' ? undefined : 'test-key',
        tier: 'smart' as const,
        liveQuestion: true,
        onRecovery: recovery,
      }
      try {
        await routeStream(options, onChunk, { groq, gemini }, circuit, cooldown)
        expect(groq).toHaveBeenCalledTimes(failure === 'missing' ? 0 : 1)
        expect(gemini).toHaveBeenCalledOnce()
        expect(onChunk).toHaveBeenCalledWith('Gemini answer', expect.any(Number))
        expect(recovery).toHaveBeenCalledWith(
          'gemini-fallback',
          expect.stringContaining('Groq API key'),
          false,
          'groq-auth',
        )
        expect(cooldown.remainingMs('test-key')).toBe(0)
        expect(log).toHaveBeenCalledWith(
          'AI route:',
          expect.objectContaining({ transition: 'groq_auth_error -> gemini_fallback' }),
        )
      } finally {
        log.mockRestore()
      }
    },
  )

  it('reports both missing credentials instead of attempting Gemini', async () => {
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    await expect(
      routeStream({ ...request(new AbortController().signal), groqKey: undefined, geminiKey: undefined }, vi.fn(), {
        groq: async function* () {
          yield 'unexpected'
        },
        gemini,
      }),
    ).rejects.toThrow('Groq API key is missing or rejected, and a Gemini API key is required for fallback.')
    expect(gemini).not.toHaveBeenCalled()
  })

  it('does not switch providers after Groq has already emitted text and then returns 401', async () => {
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    await expect(
      routeStream(request(new AbortController().signal), vi.fn(), {
        groq: async function* () {
          yield 'partial'
          throw new Groq.APIError(401, {}, 'invalid key', new Headers())
        },
        gemini,
      }),
    ).rejects.toMatchObject({ status: 401 })
    expect(gemini).not.toHaveBeenCalled()
  })

  it('tries Smart, Fast, then Gemini after 429s despite the manual-selection log reason', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const groq = vi.fn(async function* (_options: GroqRequest) {
      yield await Promise.reject(new Groq.RateLimitError(429, {}, 'limited', new Headers({ 'retry-after': '5' })))
    })
    const gemini = vi.fn(async function* () {
      yield 'Gemini answer'
    })
    const onChunk = vi.fn()
    try {
      await routeStream(
        {
          ...request(new AbortController().signal),
          tier: 'smart',
          liveQuestion: true,
          fastFallbackSystem: 'compact',
        },
        onChunk,
        { groq, gemini },
        new GeminiFallbackCircuit(),
        new GroqSmartCooldown(),
      )
      expect(groq.mock.calls.map(([value]) => value.ultraFast)).toEqual([false, true])
      expect(gemini).toHaveBeenCalledOnce()
      expect(onChunk).toHaveBeenCalledWith('Gemini answer', expect.any(Number))
      expect(log).toHaveBeenCalledWith(
        'AI route:',
        expect.objectContaining({ event: 'start', role: 'primary', reason: 'Manual model setting' }),
      )
    } finally {
      log.mockRestore()
    }
  })

  it('falls back when Groq completes without text', async () => {
    const onChunk = vi.fn()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await routeStream(request(new AbortController().signal), onChunk, {
        groq: async function* () {
          yield* []
        },
        gemini: async function* () {
          yield 'fallback'
        },
      })
      expect(onChunk).toHaveBeenCalledWith('fallback', expect.any(Number))
      expect(warning).toHaveBeenCalledWith('Groq returned no text; trying Gemini fallback.')
    } finally {
      warning.mockRestore()
    }
  })

  it('reports an empty Groq response when Gemini fallback is not configured', async () => {
    const gemini = vi.fn(async function* () {
      yield 'fallback'
    })
    await expect(
      routeStream({ ...request(new AbortController().signal), geminiKey: undefined }, vi.fn(), {
        groq: async function* () {
          yield* []
        },
        gemini,
      }),
    ).rejects.toThrow('Groq returned no text. Add a Gemini API key to enable fallback, or try again.')
    expect(gemini).not.toHaveBeenCalled()
  })

  it('reports a Gemini fallback failure after an empty Groq response', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(
        routeStream(request(new AbortController().signal), vi.fn(), {
          groq: async function* () {
            yield* []
          },
          gemini: async function* () {
            yield await Promise.reject(new Error('Gemini failed'))
          },
        }),
      ).rejects.toThrow('Gemini failed')
    } finally {
      warning.mockRestore()
    }
  })

  it('aborts Groq and falls back after 2.5 seconds without a token', async () => {
    vi.useFakeTimers()
    let groqSignal: AbortSignal | undefined
    const onChunk = vi.fn()
    const result = routeStream(request(new AbortController().signal), onChunk, {
      groq: async function* (options) {
        groqSignal = options.signal
        await new Promise(() => {})
        yield 'late'
      },
      gemini: async function* () {
        yield 'fallback'
      },
    })
    await vi.advanceTimersByTimeAsync(2500)
    await result
    expect(groqSignal?.aborted).toBe(true)
    expect(onChunk).toHaveBeenCalledWith('fallback', expect.any(Number))
  })

  it('reports a timeout and aborts Gemini if it never returns its first text', async () => {
    vi.useFakeTimers()
    let geminiSignal: AbortSignal | undefined
    const result = routeStream({ ...request(new AbortController().signal), tier: 'deep' }, vi.fn(), {
      groq: async function* () {
        yield 'unused'
      },
      gemini: async function* (options) {
        geminiSignal = options.signal
        await new Promise(() => {})
        yield 'late'
      },
    })
    const assertion = expect(result).rejects.toThrow('Gemini did not return an answer within 30 seconds.')
    await vi.advanceTimersByTimeAsync(30_000)
    await assertion
    expect(geminiSignal?.aborted).toBe(true)
  })

  it('cancels a Gemini request while waiting for its first text', async () => {
    const controller = new AbortController()
    let geminiSignal: AbortSignal | undefined
    const result = routeStream({ ...request(controller.signal), tier: 'deep' }, vi.fn(), {
      groq: async function* () {
        yield 'unused'
      },
      gemini: async function* (options) {
        geminiSignal = options.signal
        await new Promise(() => {})
        yield 'late'
      },
    })
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(geminiSignal?.aborted).toBe(true)
  })

  it('gives screenshot-specific guidance if Gemini does not return text', async () => {
    vi.useFakeTimers()
    const result = routeStream(
      { ...request(new AbortController().signal), imageDataUrl: 'data:image/png;base64,abc' },
      vi.fn(),
      {
        groq: async function* () {
          yield 'unused'
        },
        gemini: async function* () {
          await new Promise(() => {})
          yield 'late'
        },
      },
    )
    const assertion = expect(result).rejects.toThrow(
      'Gemini did not return a screenshot answer within 40 seconds. Please retry.',
    )
    await vi.advanceTimersByTimeAsync(40_000)
    await assertion
  })

  it('does not fallback after partial output or user cancellation', async () => {
    const gemini = vi.fn(async function* () {
      yield 'fallback'
    })
    const limited = new Groq.RateLimitError(429, {}, 'rate limited', new Headers())
    await expect(
      routeStream(request(new AbortController().signal), vi.fn(), {
        groq: async function* () {
          yield 'partial'
          throw limited
        },
        gemini,
      }),
    ).rejects.toBe(limited)
    const controller = new AbortController()
    const result = routeStream(request(controller.signal), vi.fn(), {
      groq: async function* () {
        await new Promise(() => {})
        yield 'late'
      },
      gemini,
    })
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(gemini).not.toHaveBeenCalled()
  })

  it('routes screenshots only to Gemini', async () => {
    const groq = vi.fn(async function* () {
      yield 'wrong'
    })
    const onOutputLimit = vi.fn()
    const gemini = vi.fn(async function* (options: GeminiRequest) {
      yield 'solution'
      options.onOutputLimit?.()
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        imageDataUrl: 'data:image/png;base64,abc',
        maxOutputTokens: 4096,
        onOutputLimit,
      },
      vi.fn(),
      { groq, gemini },
    )
    expect(groq).not.toHaveBeenCalled()
    expect(gemini).toHaveBeenCalledWith(
      expect.objectContaining({ imageDataUrl: 'data:image/png;base64,abc', deep: false, maxOutputTokens: 4096 }),
    )
    expect(onOutputLimit).toHaveBeenCalledOnce()
  })

  it('forwards a recovered screenshot answer as a replacement', async () => {
    const onChunk = vi.fn()
    await routeStream(
      { ...request(new AbortController().signal), imageDataUrl: 'data:image/png;base64,abc' },
      onChunk,
      {
        groq: async function* () {
          yield 'unused'
        },
        gemini: async function* () {
          yield 'partial'
          yield { replacement: 'complete' }
        },
      },
    )
    expect(onChunk).toHaveBeenNthCalledWith(1, 'partial', expect.any(Number))
    expect(onChunk).toHaveBeenNthCalledWith(2, 'complete', null, true)
  })

  it('uses the selected tier and routes deep requests directly to Gemini', async () => {
    const groq = vi.fn(async function* () {
      yield 'groq'
    })
    const gemini = vi.fn(async function* () {
      yield 'gemini'
    })
    await routeStream({ ...request(new AbortController().signal), tier: 'fast' }, vi.fn(), { groq, gemini })
    expect(groq).toHaveBeenCalledWith(expect.objectContaining({ ultraFast: true }))
    await routeStream({ ...request(new AbortController().signal), tier: 'deep', groqKey: undefined }, vi.fn(), {
      groq,
      gemini,
    })
    expect(groq).toHaveBeenCalledOnce()
    expect(gemini).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.6-flash', fallbackModel: 'gemini-4-hydrogen' }),
    )
  })

  it.each([413, 429, 503])('recovers Smart HTTP %i with one Groq Fast attempt', async (status) => {
    const onRecovery = vi.fn()
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const groq = vi.fn(async function* (options: GroqRequest) {
      if (!options.ultraFast) yield await Promise.reject(new Groq.APIError(status, {}, 'failure', new Headers()))
      yield 'fast answer'
    })
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    try {
      await routeStream(
        {
          ...request(new AbortController().signal),
          system: 'long original system',
          requestId: 'test-request',
          tier: 'smart',
          liveQuestion: true,
          fastFallbackSystem: 'compact',
          maxOutputTokens: 1536,
          onRecovery,
        },
        vi.fn(),
        { groq, gemini },
        new GeminiFallbackCircuit(),
      )
      expect(groq).toHaveBeenCalledTimes(2)
      expect(groq).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          ultraFast: true,
          maxOutputTokens: 1536,
          system: status === 413 || status === 429 ? 'compact' : 'long original system',
        }),
      )
      expect(onRecovery).toHaveBeenCalledWith(
        'groq-fast-recovery',
        `Groq Smart HTTP ${status}`,
        status === 413 || status === 429,
      )
      expect(gemini).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(
        'AI route:',
        expect.objectContaining({
          requestId: 'test-request',
          mode: 'smart',
          event: 'failure',
          provider: 'Groq',
          role: 'primary',
          model: 'openai/gpt-oss-120b',
          status,
          errorCode: `HTTP_${status}`,
          elapsedMs: expect.any(Number),
          attempt: 1,
        }),
      )
      expect(JSON.stringify(log.mock.calls)).not.toContain('long original system')
      expect(JSON.stringify(log.mock.calls)).not.toContain('question')
      expect(log).toHaveBeenCalledWith(
        'AI route:',
        expect.objectContaining({
          event: 'start',
          provider: 'Groq',
          role: 'fallback',
          model: 'openai/gpt-oss-20b',
          reason: `Groq Smart HTTP ${status}`,
        }),
      )
    } finally {
      log.mockRestore()
    }
  })

  it('aborts timed-out Smart before trying Groq Fast', async () => {
    vi.useFakeTimers()
    let smartSignal: AbortSignal | undefined
    const onRecovery = vi.fn()
    const groq = vi.fn(async function* (options: GroqRequest) {
      if (!options.ultraFast) {
        smartSignal = options.signal
        await new Promise(() => {})
      }
      yield 'fast'
    })
    const result = routeStream(
      {
        ...request(new AbortController().signal),
        geminiKey: undefined,
        system: 'long original system',
        tier: 'smart',
        liveQuestion: true,
        fastFallbackSystem: 'compact',
        onRecovery,
      },
      vi.fn(),
      {
        groq,
        gemini: async function* () {
          yield 'unexpected'
        },
      },
      new GeminiFallbackCircuit(),
    )
    await vi.advanceTimersByTimeAsync(2500)
    await result
    expect(smartSignal?.aborted).toBe(true)
    expect(onRecovery).toHaveBeenCalledWith(
      'groq-fast-recovery',
      'Groq Smart first-text timeout after 2.5 seconds',
      false,
    )
    expect(groq).toHaveBeenCalledTimes(2)
  })

  it('retries Fast once with shorter prior context after HTTP 413', async () => {
    const oversized = new Groq.APIError(413, { code: 'rate_limit_exceeded' }, 'too large', new Headers())
    const groq = vi.fn(async function* (_options: GroqRequest) {
      if (groq.mock.calls.length === 1) throw oversized
      yield 'answer'
    })
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    const onRecovery = vi.fn()
    const onChunk = vi.fn()
    await routeStream(
      {
        ...request(new AbortController().signal),
        system: 'full profile',
        context: 'long previous answers',
        question: 'Current question',
        tier: 'fast',
        liveQuestion: true,
        fastFallbackSystem: 'brief',
        fastFallbackContext: 'recent',
        onRecovery,
      },
      onChunk,
      { groq, gemini },
      new GeminiFallbackCircuit(),
    )
    expect(groq).toHaveBeenCalledTimes(2)
    expect(groq.mock.calls[1][0]).toMatchObject({
      ultraFast: true,
      system: 'brief',
      context: 'recent',
      question: 'Current question',
    })
    expect(onRecovery).toHaveBeenCalledWith('groq-fast-recovery', 'Groq Fast HTTP 413 (rate_limit_exceeded)', true)
    expect(onChunk).toHaveBeenCalledWith('answer', expect.any(Number))
    expect(gemini).not.toHaveBeenCalled()
  })

  it('tries Gemini if the compact Fast retry also fails before output', async () => {
    const groq = vi.fn(async function* () {
      yield await Promise.reject(new Groq.APIError(413, {}, 'too large', new Headers()))
    })
    const gemini = vi.fn(async function* () {
      yield 'gemini answer'
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        system: 'long profile',
        tier: 'fast',
        liveQuestion: true,
        fastFallbackSystem: 'brief',
      },
      vi.fn(),
      { groq, gemini },
      new GeminiFallbackCircuit(),
    )
    expect(groq).toHaveBeenCalledTimes(2)
    expect(gemini).toHaveBeenCalledWith(expect.objectContaining({ system: 'brief' }))
  })

  it('does not resend a 413 payload when the compact system is not smaller', async () => {
    const oversized = new Groq.APIError(413, {}, 'too large', new Headers())
    const groq = vi.fn(async function* () {
      yield await Promise.reject(oversized)
    })
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        tier: 'smart',
        liveQuestion: true,
        fastFallbackSystem: 'not smaller',
      },
      vi.fn(),
      { groq, gemini },
      new GeminiFallbackCircuit(),
    )
    expect(groq).toHaveBeenCalledOnce()
    expect(gemini).toHaveBeenCalledOnce()
    expect(gemini).toHaveBeenCalledWith(expect.objectContaining({ system: 'system' }))
  })

  it('includes the provider error code in the recovery reason without logging its message', async () => {
    const onRecovery = vi.fn()
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      await routeStream(
        {
          ...request(new AbortController().signal),
          tier: 'smart',
          liveQuestion: true,
          fastFallbackSystem: 'compact',
          onRecovery,
        },
        vi.fn(),
        {
          groq: async function* (options) {
            if (!options.ultraFast)
              yield await Promise.reject(
                new Groq.APIError(429, { error: { code: 'rate_limit_exceeded' } }, 'private details', new Headers()),
              )
            yield 'answer'
          },
          gemini: async function* () {
            yield 'unexpected'
          },
        },
        new GeminiFallbackCircuit(),
      )
      expect(onRecovery).toHaveBeenCalledWith('groq-fast-recovery', 'Groq Smart HTTP 429 (rate_limit_exceeded)', true)
      expect(log).toHaveBeenCalledWith(
        'AI route:',
        expect.objectContaining({ status: 429, errorCode: 'rate_limit_exceeded' }),
      )
      expect(JSON.stringify(log.mock.calls)).not.toContain('private details')
    } finally {
      log.mockRestore()
    }
  })

  it('uses compact context for Gemini if Groq Fast rejects the request as too large', async () => {
    const onRecovery = vi.fn()
    const groq = vi.fn(async function* (options: GroqRequest) {
      const status = options.ultraFast ? 413 : 429
      yield await Promise.reject(new Groq.APIError(status, {}, 'failure', new Headers()))
    })
    const gemini = vi.fn(async function* () {
      yield 'gemini answer'
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        system: 'long original system',
        tier: 'smart',
        liveQuestion: true,
        fastFallbackSystem: 'compact',
        onRecovery,
      },
      vi.fn(),
      { groq, gemini },
      new GeminiFallbackCircuit(),
    )
    expect(gemini).toHaveBeenCalledWith(expect.objectContaining({ system: 'compact', fastFailOverload: false }))
    expect(onRecovery).toHaveBeenLastCalledWith('gemini-fallback', 'Groq Fast recovery HTTP 413', true)
  })

  it('preserves the full active question throughout 429 and 413 recovery', async () => {
    const question = `Start ${'detailed question '.repeat(2000)} end`
    const groq = vi.fn(async function* (options: GroqRequest) {
      yield await Promise.reject(new Groq.APIError(options.ultraFast ? 413 : 429, {}, 'limited', new Headers()))
    })
    const gemini = vi.fn(async function* (_options: GeminiRequest) {
      yield 'answer'
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        question,
        system: 'long profile',
        context: 'long prior context',
        tier: 'smart',
        liveQuestion: true,
        fastFallbackSystem: 'brief',
        fastFallbackContext: 'prior',
      },
      vi.fn(),
      { groq, gemini },
      new GeminiFallbackCircuit(),
      new GroqSmartCooldown(),
    )
    expect(groq).toHaveBeenCalledTimes(2)
    expect(groq.mock.calls.every(([value]) => value.question === question)).toBe(true)
    expect(gemini.mock.calls[0][0].question.endsWith(question)).toBe(true)
  })

  it('opens the Gemini fallback circuit after repeated failures for non-limit Groq errors', async () => {
    vi.useFakeTimers()
    const circuit = new GeminiFallbackCircuit()
    const groq = vi.fn(async function* () {
      yield await Promise.reject(new Groq.APIError(503, {}, 'unavailable', new Headers()))
    })
    const gemini = vi
      .fn()
      .mockImplementationOnce(async function* () {
        yield await Promise.reject(new ApiError({ status: 503, message: 'unavailable' }))
      })
      .mockImplementationOnce(async function* () {
        await new Promise(() => {})
        yield 'late'
      })
      .mockImplementationOnce(async function* () {
        yield 'recovered'
      })
    const options = {
      ...request(new AbortController().signal),
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
    }
    await expect(routeStream(options, vi.fn(), { groq, gemini }, circuit)).rejects.toMatchObject({ status: 503 })
    const timedOut = routeStream(options, vi.fn(), { groq, gemini }, circuit)
    const timeoutAssertion = expect(timedOut).rejects.toThrow('No AI provider returned text within 8 seconds.')
    await vi.advanceTimersByTimeAsync(7_999)
    expect(circuit.remainingMs()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    await timeoutAssertion
    expect(circuit.remainingMs()).toBe(45_000)
    await expect(routeStream(options, vi.fn(), { groq, gemini }, circuit)).rejects.toThrow('Gemini fallback cooldown')
    expect(gemini).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(45_000)
    await routeStream(options, vi.fn(), { groq, gemini }, circuit)
    expect(gemini).toHaveBeenCalledTimes(3)
  })

  it('counts provider-level first-text timeouts toward the fallback circuit', async () => {
    const circuit = new GeminiFallbackCircuit()
    const groq = vi.fn(async function* () {
      yield await Promise.reject(new Groq.APIError(503, {}, 'unavailable', new Headers()))
    })
    const gemini = vi.fn(async function* () {
      yield await Promise.reject(new GeminiModelTimeoutError('Gemini models timed out before returning text.'))
    })
    const options = {
      ...request(new AbortController().signal),
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
    }
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(routeStream(options, vi.fn(), { groq, gemini }, circuit)).rejects.toBeInstanceOf(
        GeminiModelTimeoutError,
      )
    expect(circuit.remainingMs()).toBeGreaterThan(0)
    await expect(routeStream(options, vi.fn(), { groq, gemini }, circuit)).rejects.toThrow('Gemini fallback cooldown')
    expect(gemini).toHaveBeenCalledTimes(2)
  })

  it.each([413, 429])('tries Gemini on a Groq HTTP %i even if its circuit is open', async (status) => {
    const circuit = new GeminiFallbackCircuit()
    circuit.recordFailure()
    circuit.recordFailure()
    const groq = vi.fn(async function* () {
      yield await Promise.reject(new Groq.APIError(status, {}, 'limited', new Headers()))
    })
    const gemini = vi.fn(async function* () {
      yield 'answer'
    })
    const onChunk = vi.fn()
    await routeStream(
      { ...request(new AbortController().signal), tier: 'smart', liveQuestion: true },
      onChunk,
      { groq, gemini },
      circuit,
    )
    expect(gemini).toHaveBeenCalledOnce()
    expect(onChunk).toHaveBeenCalledWith('answer', expect.any(Number))
    expect(circuit.remainingMs()).toBe(0)
  })

  it('tries Gemini when Smart was rate-limited even if Fast fails for another reason', async () => {
    const circuit = new GeminiFallbackCircuit()
    circuit.recordFailure()
    circuit.recordFailure()
    const groq = vi.fn(async function* (options: GroqRequest) {
      yield await Promise.reject(new Groq.APIError(options.ultraFast ? 503 : 429, {}, 'unavailable', new Headers()))
    })
    const gemini = vi.fn(async function* () {
      yield 'answer'
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        system: 'long profile',
        tier: 'smart',
        liveQuestion: true,
        fastFallbackSystem: 'brief',
      },
      vi.fn(),
      { groq, gemini },
      circuit,
    )
    expect(groq).toHaveBeenCalledTimes(2)
    expect(gemini).toHaveBeenCalledOnce()
  })

  it('accepts Gemini fallback text arriving after the previous 5.5-second limit', async () => {
    vi.useFakeTimers()
    const onChunk = vi.fn()
    const result = routeStream(
      { ...request(new AbortController().signal), tier: 'fast', liveQuestion: true },
      onChunk,
      {
        groq: async function* () {
          yield await Promise.reject(new Groq.APIError(413, {}, 'too large', new Headers()))
        },
        gemini: async function* () {
          await new Promise((resolve) => setTimeout(resolve, 6000))
          yield 'answer'
        },
      },
      new GeminiFallbackCircuit(),
    )
    await vi.advanceTimersByTimeAsync(6000)
    await result
    expect(onChunk).toHaveBeenCalledWith('answer', expect.any(Number))
  })

  it('resets the fallback circuit after success or widely separated failures', () => {
    vi.useFakeTimers()
    const circuit = new GeminiFallbackCircuit()
    circuit.recordFailure()
    circuit.reset()
    circuit.recordFailure()
    expect(circuit.remainingMs()).toBe(0)
    vi.advanceTimersByTime(60_001)
    circuit.recordFailure()
    expect(circuit.remainingMs()).toBe(0)
    circuit.recordFailure()
    expect(circuit.remainingMs()).toBe(45_000)
  })

  it('does not apply the live fallback circuit to screenshots', async () => {
    const circuit = new GeminiFallbackCircuit()
    circuit.recordFailure()
    circuit.recordFailure()
    const gemini = vi.fn(async function* () {
      yield 'screenshot answer'
    })
    await routeStream(
      { ...request(new AbortController().signal), imageDataUrl: 'data:image/png;base64,abc', liveQuestion: true },
      vi.fn(),
      {
        groq: async function* () {
          yield 'unexpected'
        },
        gemini,
      },
      circuit,
    )
    expect(gemini).toHaveBeenCalledOnce()
  })

  it('does not count a cancelled Gemini fallback toward the circuit', async () => {
    const circuit = new GeminiFallbackCircuit()
    const controller = new AbortController()
    const onRecovery = vi.fn(() => controller.abort())
    const result = routeStream(
      { ...request(controller.signal), tier: 'fast', liveQuestion: true, onRecovery },
      vi.fn(),
      {
        groq: async function* () {
          yield await Promise.reject(new Groq.RateLimitError(429, {}, 'limited', new Headers()))
        },
        gemini: async function* () {
          await new Promise(() => {})
          yield 'late'
        },
      },
      circuit,
    )
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    circuit.recordFailure()
    expect(circuit.remainingMs()).toBe(0)
  })

  it('does not recover Smart after partial text, a bad request, or cancellation', async () => {
    const gemini = vi.fn(async function* () {
      yield 'unexpected'
    })
    const onRecovery = vi.fn()
    const options = {
      ...request(new AbortController().signal),
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
      onRecovery,
    }
    const invalid = new Groq.APIError(400, {}, 'invalid', new Headers())
    const limited = new Groq.RateLimitError(429, {}, 'limited', new Headers())
    await expect(
      routeStream(
        options,
        vi.fn(),
        {
          groq: async function* () {
            yield await Promise.reject(invalid)
          },
          gemini,
        },
        new GeminiFallbackCircuit(),
      ),
    ).rejects.toBe(invalid)
    await expect(
      routeStream(
        options,
        vi.fn(),
        {
          groq: async function* () {
            yield 'partial'
            throw limited
          },
          gemini,
        },
        new GeminiFallbackCircuit(),
      ),
    ).rejects.toBe(limited)
    const controller = new AbortController()
    const result = routeStream(
      { ...options, signal: controller.signal },
      vi.fn(),
      {
        groq: async function* () {
          await new Promise(() => {})
          yield 'late'
        },
        gemini,
      },
      new GeminiFallbackCircuit(),
    )
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(onRecovery).not.toHaveBeenCalled()
    expect(gemini).not.toHaveBeenCalled()
  })

  it.each([429, 503])('falls back from Deep to compact Groq Fast on Gemini HTTP %i', async (status) => {
    const onFallback = vi.fn()
    const onChunk = vi.fn()
    const groq = vi.fn(async function* () {
      yield 'fast answer'
    })
    const gemini = vi.fn(async function* () {
      yield await Promise.reject(new ApiError({ status, message: 'unavailable' }))
    })
    await routeStream(
      {
        ...request(new AbortController().signal),
        tier: 'deep',
        fastFallbackSystem: 'compact profile',
        onFastFallback: onFallback,
      },
      onChunk,
      { groq, gemini },
    )
    expect(gemini).toHaveBeenCalledWith(expect.objectContaining({ fastFailOverload: true }))
    expect(onFallback).toHaveBeenCalledOnce()
    expect(groq).toHaveBeenCalledWith(
      expect.objectContaining({ system: 'compact profile', question: 'question', ultraFast: true }),
    )
    expect(onChunk).toHaveBeenCalledWith('fast answer', expect.any(Number))
  })

  it('aborts slow Deep Gemini and falls back after 6.5 seconds', async () => {
    vi.useFakeTimers()
    let geminiSignal: AbortSignal | undefined
    const groq = vi.fn(async function* () {
      yield 'fast answer'
    })
    const onFallback = vi.fn()
    const result = routeStream(
      {
        ...request(new AbortController().signal),
        tier: 'deep',
        fastFallbackSystem: 'compact',
        onFastFallback: onFallback,
      },
      vi.fn(),
      {
        groq,
        gemini: async function* (options) {
          geminiSignal = options.signal
          await new Promise(() => {})
          yield 'late'
        },
      },
    )
    await vi.advanceTimersByTimeAsync(6499)
    expect(groq).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await result
    expect(geminiSignal?.aborted).toBe(true)
    expect(onFallback).toHaveBeenCalledOnce()
    expect(groq).toHaveBeenCalledOnce()
  })

  it('does not fall back from Deep after output, on invalid input, or on cancellation', async () => {
    const groq = vi.fn(async function* () {
      yield 'wrong'
    })
    const options = { ...request(new AbortController().signal), tier: 'deep' as const, fastFallbackSystem: 'compact' }
    const invalid = new ApiError({ status: 400, message: 'invalid' })
    await expect(
      routeStream(options, vi.fn(), {
        groq,
        gemini: async function* () {
          yield await Promise.reject(invalid)
        },
      }),
    ).rejects.toBe(invalid)
    const overloaded = new ApiError({ status: 503, message: 'overloaded' })
    await expect(
      routeStream(options, vi.fn(), {
        groq,
        gemini: async function* () {
          yield 'partial'
          throw overloaded
        },
      }),
    ).rejects.toBe(overloaded)
    const controller = new AbortController()
    const cancelled = routeStream({ ...options, signal: controller.signal }, vi.fn(), {
      groq,
      gemini: async function* () {
        await new Promise(() => {})
        yield 'late'
      },
    })
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(groq).not.toHaveBeenCalled()
  })

  it('does not send screenshots or requests without a Groq key to Groq', async () => {
    const groq = vi.fn(async function* () {
      yield 'wrong'
    })
    const overload = new ApiError({ status: 503, message: 'overloaded' })
    const gemini = vi.fn(async function* () {
      yield await Promise.reject(overload)
    })
    const options = { ...request(new AbortController().signal), tier: 'deep' as const, fastFallbackSystem: 'compact' }
    await expect(routeStream({ ...options, groqKey: undefined }, vi.fn(), { groq, gemini })).rejects.toBe(overload)
    await expect(
      routeStream({ ...options, imageDataUrl: 'data:image/png;base64,abc' }, vi.fn(), { groq, gemini }),
    ).rejects.toBe(overload)
    expect(groq).not.toHaveBeenCalled()
    expect(gemini).toHaveBeenCalledWith(expect.objectContaining({ fastFailOverload: false }))
  })

  it('uses the Deep Gemini model for an explicitly deep screenshot request', async () => {
    const gemini = vi.fn(async function* () {
      yield 'analysis'
    })
    await routeStream(
      { ...request(new AbortController().signal), imageDataUrl: 'data:image/png;base64,abc', tier: 'deep' },
      vi.fn(),
      {
        groq: async function* () {
          yield 'wrong'
        },
        gemini,
      },
    )
    expect(gemini).toHaveBeenCalledWith(
      expect.objectContaining({ imageDataUrl: 'data:image/png;base64,abc', deep: true }),
    )
  })
})
