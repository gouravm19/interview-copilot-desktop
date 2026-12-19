import { afterEach, describe, expect, it, vi } from 'vitest'
import Groq from 'groq-sdk'
import { routeStream, type RouterRequest } from '../../electron/services/llmRouter'

const request = (signal: AbortSignal): RouterRequest => ({
  groqKey: 'groq-test',
  geminiKey: 'gemini-test',
  system: 'system',
  question: 'question',
  ultraFast: false,
  signal,
})

describe('streaming router', () => {
  afterEach(() => vi.useRealTimers())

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
        throw new Groq.RateLimitError(429, {}, 'rate limited', new Headers())
      },
      gemini: async function* () {
        yield 'fallback'
      },
    })
    expect(onChunk).toHaveBeenCalledWith('fallback', expect.any(Number))
  })

  it('falls back when Groq completes without text', async () => {
    const onChunk = vi.fn()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await routeStream(request(new AbortController().signal), onChunk, {
        groq: async function* () {
          return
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
          return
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
            return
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
    const gemini = vi.fn(async function* () {
      yield 'solution'
    })
    await routeStream(
      { ...request(new AbortController().signal), imageDataUrl: 'data:image/png;base64,abc' },
      vi.fn(),
      { groq, gemini },
    )
    expect(groq).not.toHaveBeenCalled()
    expect(gemini).toHaveBeenCalledWith(
      expect.objectContaining({ imageDataUrl: 'data:image/png;base64,abc', deep: false }),
    )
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
