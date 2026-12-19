import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamGemini } from '../../electron/services/geminiVisionService'

describe('Gemini SDK stream recovery', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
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
})
