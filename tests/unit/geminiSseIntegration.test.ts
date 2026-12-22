import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamGemini } from '../../electron/services/geminiVisionService'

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
