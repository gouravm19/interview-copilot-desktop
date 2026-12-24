import { afterEach, describe, expect, it, vi } from 'vitest'
import Groq from 'groq-sdk'
import { streamGemini } from '../../electron/services/geminiVisionService'
import { GeminiFallbackCircuit, GroqSmartCooldown, routeStream } from '../../electron/services/llmRouter'

describe('Gemini SDK stream recovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('does not perform hidden SDK retries on overload in fast-fail mode', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'unavailable' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const iterator = streamGemini({
      apiKey: 'test-key',
      model: 'test-model',
      system: 'test',
      question: 'test',
      fastFailOverload: true,
      signal: new AbortController().signal,
    })
    await expect(iterator.next()).rejects.toMatchObject({ status: 503 })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('switches Gemini models through the SDK after a Groq rate limit and Gemini 503', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'unavailable' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('data: {"candidates":[{"content":{"role":"model","parts":[{"text":"continued"}]}}]}\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
      )
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const output = vi.fn()
    await routeStream(
      {
        groqKey: 'fake',
        geminiKey: 'fake',
        geminiModel: 'test-primary',
        geminiFallbackModel: 'test-secondary',
        system: 'continue',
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
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(String(fetch.mock.calls[0][0])).toContain('test-primary')
    expect(String(fetch.mock.calls[1][0])).toContain('test-secondary')
    expect(output).toHaveBeenCalledWith('continued', expect.any(Number))
  })

  it('recovers from a real SDK parser error using a non-streaming response', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"partial"}]}}]}\n\ndata: {"incomplete":',
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'complete' }] }, finishReason: 'STOP' }],
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const chunks = []
    for await (const chunk of streamGemini({
      apiKey: 'test-key',
      model: 'test-model',
      system: 'test',
      question: 'test',
      imageDataUrl: 'data:image/png;base64,YQ==',
      signal: new AbortController().signal,
    }))
      chunks.push(chunk)
    expect(chunks).toEqual(['partial', { replacement: 'complete' }])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('switches screenshot models after an incomplete stream and an HTTP 503 retry', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"partial"}]}}]}\n\ndata: {"incomplete":',
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'unavailable' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'complete' }] }, finishReason: 'STOP' }],
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events = vi.fn()
    const chunks = []
    for await (const chunk of streamGemini({
      apiKey: 'test-key',
      system: 'test',
      question: 'test',
      imageDataUrl: 'data:image/png;base64,YQ==',
      onModelAttempt: events,
      signal: new AbortController().signal,
    }))
      chunks.push(chunk)
    expect(chunks).toEqual(['partial', { replacement: 'complete' }])
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'start', model: 'gemini-3.6-flash', attempt: 3 }),
    )
  })
})
