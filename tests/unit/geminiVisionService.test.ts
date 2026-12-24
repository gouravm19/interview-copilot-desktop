import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Groq from 'groq-sdk'

const mocks = vi.hoisted(() => {
  class MockApiError extends Error {
    status: number
    constructor(status: number) {
      super(`HTTP ${status}`)
      this.status = status
    }
  }
  return { generate: vi.fn(), generateOnce: vi.fn(), MockApiError }
})

vi.mock('@google/genai', () => ({
  ApiError: mocks.MockApiError,
  ThinkingLevel: { MINIMAL: 'MINIMAL', LOW: 'LOW' },
  GoogleGenAI: class {
    models = { generateContentStream: mocks.generate, generateContent: mocks.generateOnce }
  },
}))

import {
  GeminiModelTimeoutError,
  streamGemini,
  type GeminiChunk,
  type GeminiRequest,
} from '../../electron/services/geminiVisionService'
import { GeminiFallbackCircuit, GroqSmartCooldown, routeStream } from '../../electron/services/llmRouter'

const request = (): GeminiRequest => ({
  apiKey: 'key',
  system: 'system',
  question: 'solve',
  imageDataUrl: 'data:image/png;base64,YQ==',
  signal: new AbortController().signal,
})

async function collect(stream: AsyncGenerator<GeminiChunk>) {
  const chunks: GeminiChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

describe('Gemini streaming', () => {
  beforeEach(() => vi.resetAllMocks())
  afterEach(() => vi.useRealTimers())

  it('uses the selected output limit and reports a truncated stream', async () => {
    const limited = vi.fn()
    mocks.generate.mockResolvedValueOnce(
      (async function* () {
        yield { text: 'partial', candidates: [{ finishReason: 'MAX_TOKENS' }] }
      })(),
    )
    await expect(
      collect(streamGemini({ ...request(), maxOutputTokens: 512, onOutputLimit: limited })),
    ).resolves.toEqual(['partial'])
    expect(mocks.generate).toHaveBeenCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ maxOutputTokens: 512 }) }),
    )
    expect(limited).toHaveBeenCalledOnce()
  })

  it('uses the fallback model before output when the primary is unavailable', async () => {
    const onModelAttempt = vi.fn()
    mocks.generate.mockRejectedValueOnce(new mocks.MockApiError(404)).mockResolvedValueOnce(
      (async function* () {
        yield { text: 'solution' }
      })(),
    )
    await expect(collect(streamGemini({ ...request(), onModelAttempt }))).resolves.toEqual(['solution'])
    expect(mocks.generate).toHaveBeenNthCalledWith(1, expect.objectContaining({ model: 'gemini-3.5-flash-lite' }))
    expect(mocks.generate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        model: 'gemini-3.6-flash',
        contents: [{ inlineData: { mimeType: 'image/png', data: 'YQ==' } }, { text: 'solve' }],
      }),
    )
    expect(onModelAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'failure', model: 'gemini-3.5-flash-lite', attempt: 1, status: 404 }),
    )
    expect(onModelAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'start',
        model: 'gemini-3.6-flash',
        attempt: 2,
        reason: 'Previous Gemini model HTTP 404',
      }),
    )
  })

  it.each([429, 503])('surfaces HTTP %i immediately when fast overload fallback is enabled', async (status) => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockRejectedValue(new mocks.MockApiError(status))
      await expect(
        collect(streamGemini({ ...request(), imageDataUrl: undefined, fastFailOverload: true })),
      ).rejects.toMatchObject({ status })
      expect(mocks.generate).toHaveBeenCalledOnce()
    } finally {
      warning.mockRestore()
    }
  })

  it('allows 13 seconds for first text in fast-fail fallback mode', async () => {
    vi.useFakeTimers()
    mocks.generate.mockResolvedValue(
      (async function* () {
        await new Promise((resolve) => setTimeout(resolve, 13_000))
        yield { text: 'answer' }
      })(),
    )
    const result = collect(streamGemini({ ...request(), imageDataUrl: undefined, fastFailOverload: true }))
    await vi.advanceTimersByTimeAsync(13_000)
    await expect(result).resolves.toEqual(['answer'])
    expect(mocks.generate).toHaveBeenCalledOnce()
  })

  it('does not retry another Gemini model after a fast-fail timeout', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockImplementation(() => new Promise(() => {}))
      const result = collect(streamGemini({ ...request(), imageDataUrl: undefined, fastFailOverload: true }))
      const assertion = expect(result).rejects.toThrow('Gemini model timed out before producing text.')
      await vi.advanceTimersByTimeAsync(15_000)
      await assertion
      expect(mocks.generate).toHaveBeenCalledOnce()
    } finally {
      warning.mockRestore()
    }
  })

  it('tries the text fallback when the first model stalls before producing text', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let firstSignal: AbortSignal | undefined
    try {
      mocks.generate
        .mockImplementationOnce(({ config }: { config: { abortSignal: AbortSignal } }) => {
          firstSignal = config.abortSignal
          return new Promise(() => {})
        })
        .mockResolvedValueOnce(
          (async function* () {
            yield { text: 'fallback answer' }
          })(),
        )
      const result = collect(streamGemini({ ...request(), imageDataUrl: undefined }))
      const assertion = expect(result).resolves.toEqual(['fallback answer'])
      await vi.advanceTimersByTimeAsync(12_000)
      await assertion
      expect(firstSignal?.aborted).toBe(true)
      expect(mocks.generate).toHaveBeenCalledTimes(2)
    } finally {
      warning.mockRestore()
    }
  })

  it.each(['overload', 'timeout'] as const)(
    'recovers a rate-limited Groq continuation through the next Gemini model after %s',
    async (failure) => {
      vi.useFakeTimers()
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const log = vi.spyOn(console, 'info').mockImplementation(() => {})
      let firstSignal: AbortSignal | undefined
      try {
        mocks.generate.mockImplementationOnce(({ config }: { config: { abortSignal: AbortSignal } }) => {
          firstSignal = config.abortSignal
          return failure === 'overload' ? Promise.reject(new mocks.MockApiError(503)) : new Promise(() => {})
        })
        mocks.generate.mockResolvedValueOnce(
          (async function* () {
            yield { text: 'continued answer' }
          })(),
        )
        const output = vi.fn()
        const result = routeStream(
          {
            groqKey: 'fake',
            geminiKey: 'fake',
            geminiModel: 'test-primary',
            geminiFallbackModel: 'test-secondary',
            system: 'continue the previous answer',
            context: 'previous partial answer',
            question: 'explain caching',
            tier: 'fast',
            ultraFast: true,
            liveQuestion: true,
            signal: new AbortController().signal,
          },
          output,
          {
            groq: async function* () {
              yield await Promise.reject(new Groq.APIError(429, {}, 'limited', new Headers()))
            },
            gemini: streamGemini,
          },
          new GeminiFallbackCircuit(),
          new GroqSmartCooldown(),
        )
        await vi.advanceTimersByTimeAsync(failure === 'timeout' ? 3000 : 0)
        await result
        expect(firstSignal?.aborted).toBe(true)
        expect(mocks.generate.mock.calls.map(([value]) => value.model)).toEqual(['test-primary', 'test-secondary'])
        expect(mocks.generate.mock.calls[1][0].contents).toContain('previous partial answer')
        expect(output).toHaveBeenCalledWith('continued answer', expect.any(Number))
      } finally {
        warning.mockRestore()
        log.mockRestore()
      }
    },
  )

  it('classifies a final first-text timeout after both text models stall', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockImplementation(() => new Promise(() => {}))
      const result = collect(streamGemini({ ...request(), imageDataUrl: undefined }))
      const assertion = expect(result).rejects.toBeInstanceOf(GeminiModelTimeoutError)
      await vi.advanceTimersByTimeAsync(27_000)
      await assertion
      expect(mocks.generate).toHaveBeenCalledTimes(2)
    } finally {
      warning.mockRestore()
    }
  })

  it('cancels the second text model without starting another attempt', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const controller = new AbortController()
    let secondSignal: AbortSignal | undefined
    try {
      mocks.generate
        .mockRejectedValueOnce(new mocks.MockApiError(503))
        .mockImplementationOnce(({ config }: { config: { abortSignal: AbortSignal } }) => {
          secondSignal = config.abortSignal
          return new Promise(() => {})
        })
      const result = collect(streamGemini({ ...request(), imageDataUrl: undefined, signal: controller.signal }))
      const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(mocks.generate).toHaveBeenCalledTimes(2))
      controller.abort()
      await assertion
      expect(secondSignal?.aborted).toBe(true)
      expect(mocks.generate).toHaveBeenCalledTimes(2)
    } finally {
      warning.mockRestore()
    }
  })

  it('stops immediately on a bad request and sets supported vision parameters', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockRejectedValue(new mocks.MockApiError(400))
      await expect(
        collect(streamGemini({ ...request(), imageDataUrl: 'data:image/jpeg;base64,YQ==' })),
      ).rejects.toThrow('HTTP 400')
      expect(mocks.generate).toHaveBeenCalledOnce()
      const call = mocks.generate.mock.calls[0][0]
      expect(call.model).toBe('gemini-3.5-flash-lite')
      expect(call.contents[0].inlineData.mimeType).toBe('image/jpeg')
      expect(call.config).toMatchObject({ thinkingConfig: { thinkingLevel: 'MINIMAL' }, maxOutputTokens: 2500 })
      expect(call.config).not.toHaveProperty('temperature')
      expect(call.config).not.toHaveProperty('thinkingBudget')
    } finally {
      warning.mockRestore()
    }
  })

  it('tries each vision model only once in the requested order after retryable failures', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockRejectedValue(new mocks.MockApiError(404))
      await expect(collect(streamGemini(request()))).rejects.toThrow('HTTP 404')
      expect(mocks.generate.mock.calls.map(([value]) => value.model)).toEqual([
        'gemini-3.5-flash-lite',
        'gemini-3.6-flash',
        'gemini-3.8-flash',
      ])
    } finally {
      warning.mockRestore()
    }
  })

  it('starts Deep screenshot analysis with the deeper model', async () => {
    mocks.generate.mockResolvedValueOnce(
      (async function* () {
        yield { text: 'analysis' }
      })(),
    )
    await expect(collect(streamGemini({ ...request(), deep: true }))).resolves.toEqual(['analysis'])
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gemini-3.6-flash' }))
  })

  it('switches to the screenshot fallback when the primary request stalls and rejects on abort', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let primarySignal: AbortSignal | undefined
    try {
      mocks.generate
        .mockImplementationOnce(({ config }: { config: { abortSignal: AbortSignal } }) => {
          primarySignal = config.abortSignal
          return new Promise((_resolve, reject) => {
            config.abortSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
              once: true,
            })
          })
        })
        .mockResolvedValueOnce(
          (async function* () {
            yield { text: 'fallback answer' }
          })(),
        )
      const result = collect(streamGemini(request()))
      const assertion = expect(result).resolves.toEqual(['fallback answer'])
      await vi.advanceTimersByTimeAsync(11999)
      expect(mocks.generate).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      await assertion
      expect(primarySignal?.aborted).toBe(true)
      expect(mocks.generate).toHaveBeenNthCalledWith(2, expect.objectContaining({ model: 'gemini-3.6-flash' }))
      expect(warning).toHaveBeenCalledWith(
        'Gemini model request failed:',
        expect.objectContaining({ errorCode: 'TIMEOUT' }),
      )
    } finally {
      warning.mockRestore()
    }
  })

  it('switches to the screenshot fallback when a stream opens but produces no text', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate
        .mockResolvedValueOnce(
          (async function* () {
            await new Promise(() => {})
            yield { text: 'late' }
          })(),
        )
        .mockResolvedValueOnce(
          (async function* () {
            yield { text: 'fallback answer' }
          })(),
        )
      const result = collect(streamGemini(request()))
      const assertion = expect(result).resolves.toEqual(['fallback answer'])
      await vi.advanceTimersByTimeAsync(12000)
      await assertion
      expect(mocks.generate).toHaveBeenCalledTimes(2)
    } finally {
      warning.mockRestore()
    }
  })

  it('does not use a fallback when a waiting screenshot is cancelled', async () => {
    vi.useFakeTimers()
    mocks.generate.mockImplementation(
      ({ config }: { config: { abortSignal: AbortSignal } }) =>
        new Promise((_resolve, reject) => {
          config.abortSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          })
        }),
    )
    const controller = new AbortController()
    const result = collect(streamGemini({ ...request(), signal: controller.signal }))
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await assertion
    await vi.advanceTimersByTimeAsync(12000)
    expect(mocks.generate).toHaveBeenCalledOnce()
  })

  it('does not retry after emitting partial output', async () => {
    mocks.generate.mockResolvedValue(
      (async function* () {
        yield { text: 'partial' }
        throw new mocks.MockApiError(503)
      })(),
    )
    await expect(collect(streamGemini(request()))).rejects.toThrow('HTTP 503')
    expect(mocks.generate).toHaveBeenCalledTimes(1)
  })

  it('replaces partial screenshot text only after a non-streaming retry succeeds', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockResolvedValue({ text: 'complete answer', candidates: [{ finishReason: 'STOP' }] })
      const onModelAttempt = vi.fn()
      await expect(collect(streamGemini({ ...request(), onModelAttempt }))).resolves.toEqual([
        'partial',
        { replacement: 'complete answer' },
      ])
      expect(onModelAttempt).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'start',
          attempt: 2,
          reason: 'Incomplete screenshot stream; retrying without streaming',
        }),
      )
      expect(mocks.generateOnce).toHaveBeenCalledOnce()
      expect(mocks.generateOnce).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gemini-3.5-flash-lite',
          contents: expect.arrayContaining([expect.objectContaining({ inlineData: expect.any(Object) })]),
        }),
      )
    } finally {
      warning.mockRestore()
    }
  })

  it.each([404, 429, 503])(
    'tries the next screenshot model when non-streaming recovery returns HTTP %i',
    async (status) => {
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        mocks.generate.mockResolvedValue(
          (async function* () {
            yield { text: 'partial' }
            throw new Error('Incomplete JSON segment at the end')
          })(),
        )
        mocks.generateOnce.mockRejectedValueOnce(new mocks.MockApiError(status)).mockResolvedValueOnce({
          text: 'recovered answer',
          candidates: [{ finishReason: 'STOP' }],
        })
        const onModelAttempt = vi.fn()
        const iterator = streamGemini({ ...request(), maxOutputTokens: 4096, onModelAttempt })
        await expect(iterator.next()).resolves.toMatchObject({ value: 'partial' })
        await expect(iterator.next()).resolves.toMatchObject({ value: { replacement: 'recovered answer' } })
        expect(mocks.generateOnce.mock.calls.map(([options]) => options.model)).toEqual([
          'gemini-3.5-flash-lite',
          'gemini-3.6-flash',
        ])
        expect(mocks.generate.mock.calls[0][0].config.maxOutputTokens).toBe(4096)
        expect(mocks.generateOnce.mock.calls[1][0].config.maxOutputTokens).toBe(4096)
        expect(onModelAttempt).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'failure',
            model: 'gemini-3.5-flash-lite',
            status,
            reason: `HTTP ${status}`,
          }),
        )
        expect(onModelAttempt).toHaveBeenCalledWith(
          expect.objectContaining({ event: 'start', model: 'gemini-3.6-flash', attempt: 3 }),
        )
      } finally {
        warning.mockRestore()
      }
    },
  )

  it('stops after the configured screenshot models are exhausted', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockRejectedValue(new mocks.MockApiError(503))
      const iterator = streamGemini(request())
      await expect(iterator.next()).resolves.toMatchObject({ value: 'partial' })
      await expect(iterator.next()).rejects.toMatchObject({ status: 503 })
      expect(mocks.generateOnce.mock.calls.map(([options]) => options.model)).toEqual([
        'gemini-3.5-flash-lite',
        'gemini-3.6-flash',
        'gemini-3.8-flash',
      ])
    } finally {
      warning.mockRestore()
    }
  })

  it('does not switch screenshot models on authentication failures', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockRejectedValue(new mocks.MockApiError(401))
      const iterator = streamGemini(request())
      await iterator.next()
      await expect(iterator.next()).rejects.toMatchObject({ status: 401 })
      expect(mocks.generateOnce).toHaveBeenCalledOnce()
    } finally {
      warning.mockRestore()
    }
  })

  it('cancels a fallback screenshot model without starting another attempt', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce
        .mockRejectedValueOnce(new mocks.MockApiError(503))
        .mockImplementationOnce(() => new Promise(() => {}))
      const controller = new AbortController()
      const iterator = streamGemini({ ...request(), signal: controller.signal })
      await iterator.next()
      const next = iterator.next()
      const assertion = expect(next).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(mocks.generateOnce).toHaveBeenCalledTimes(2))
      controller.abort()
      await assertion
      expect(mocks.generateOnce).toHaveBeenCalledTimes(2)
    } finally {
      warning.mockRestore()
    }
  })

  it('keeps partial text and reports a failed non-streaming retry', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockRejectedValue(new Error('retry failed'))
      const iterator = streamGemini(request())
      await expect(iterator.next()).resolves.toMatchObject({ value: 'partial', done: false })
      await expect(iterator.next()).rejects.toThrow('retry failed')
    } finally {
      warning.mockRestore()
    }
  })

  it('does not replace the partial answer with a truncated retry', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const limited = vi.fn()
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockResolvedValue({ text: 'another partial', candidates: [{ finishReason: 'MAX_TOKENS' }] })
      const iterator = streamGemini({ ...request(), onOutputLimit: limited })
      await expect(iterator.next()).resolves.toMatchObject({ value: 'partial' })
      await expect(iterator.next()).resolves.toMatchObject({ done: true })
      expect(limited).toHaveBeenCalledOnce()
    } finally {
      warning.mockRestore()
    }
  })

  it('does not retry this parser error for text-only requests', async () => {
    mocks.generate.mockResolvedValue(
      (async function* () {
        yield { text: 'partial' }
        throw new Error('Incomplete JSON segment at the end')
      })(),
    )
    await expect(collect(streamGemini({ ...request(), imageDataUrl: undefined }))).rejects.toThrow(
      'Incomplete JSON segment at the end',
    )
    expect(mocks.generateOnce).not.toHaveBeenCalled()
  })

  it('cancels a pending screenshot retry without replacing the partial answer', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockImplementation(() => new Promise(() => {}))
      const controller = new AbortController()
      const iterator = streamGemini({ ...request(), signal: controller.signal })
      await expect(iterator.next()).resolves.toMatchObject({ value: 'partial' })
      const next = iterator.next()
      const assertion = expect(next).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(mocks.generateOnce).toHaveBeenCalledOnce())
      controller.abort()
      await assertion
    } finally {
      warning.mockRestore()
    }
  })

  it('times out a stalled screenshot retry and keeps the partial answer', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let retrySignal: AbortSignal | undefined
    try {
      mocks.generate.mockResolvedValue(
        (async function* () {
          yield { text: 'partial' }
          throw new Error('Incomplete JSON segment at the end')
        })(),
      )
      mocks.generateOnce.mockImplementation(({ config }: { config: { abortSignal: AbortSignal } }) => {
        retrySignal = config.abortSignal
        return new Promise(() => {})
      })
      const iterator = streamGemini(request())
      await expect(iterator.next()).resolves.toMatchObject({ value: 'partial' })
      const assertion = expect(iterator.next()).rejects.toThrow(
        'Gemini screenshot retry did not finish within 30 seconds.',
      )
      await vi.advanceTimersByTimeAsync(30_000)
      await assertion
      expect(retrySignal?.aborted).toBe(true)
    } finally {
      warning.mockRestore()
    }
  })

  it('retries the fallback model once after a 503 before output', async () => {
    vi.useFakeTimers()
    mocks.generate
      .mockRejectedValueOnce(new mocks.MockApiError(503))
      .mockRejectedValueOnce(new mocks.MockApiError(503))
      .mockResolvedValueOnce(
        (async function* () {
          yield { text: 'solution' }
        })(),
      )
    const result = collect(streamGemini({ ...request(), imageDataUrl: undefined }))
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.generate).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(999)
    expect(mocks.generate).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toEqual(['solution'])
    expect(mocks.generate).toHaveBeenCalledTimes(3)
    expect(mocks.generate.mock.calls[2][0].model).toBe('gemini-3.5-flash-lite')
  })

  it('reports the final 503 without retrying indefinitely', async () => {
    vi.useFakeTimers()
    mocks.generate.mockRejectedValue(new mocks.MockApiError(503))
    const result = expect(collect(streamGemini({ ...request(), imageDataUrl: undefined }))).rejects.toThrow('HTTP 503')
    await vi.advanceTimersByTimeAsync(1000)
    await result
    expect(mocks.generate).toHaveBeenCalledTimes(3)
  })

  it('cancels the pending overload retry', async () => {
    vi.useFakeTimers()
    mocks.generate.mockRejectedValue(new mocks.MockApiError(503))
    const controller = new AbortController()
    const result = expect(
      collect(streamGemini({ ...request(), imageDataUrl: undefined, signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await result
    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.generate).toHaveBeenCalledTimes(2)
  })

  it('does not retry the last model for a rate limit', async () => {
    mocks.generate.mockRejectedValue(new mocks.MockApiError(429))
    await expect(collect(streamGemini(request()))).rejects.toThrow('HTTP 429')
    expect(mocks.generate).toHaveBeenCalledTimes(3)
  })

  it('rejects invalid screenshot input before contacting the provider', async () => {
    await expect(collect(streamGemini({ ...request(), imageDataUrl: 'not-an-image' }))).rejects.toThrow(
      'PNG or JPEG data URL',
    )
    expect(mocks.generate).not.toHaveBeenCalled()
  })
})
