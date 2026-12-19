import { describe, expect, it, vi } from 'vitest'
import { measureStream, median, SAMPLE_QUESTION, type BenchmarkModel } from '../../scripts/apiBenchmark'

const model: BenchmarkModel = {
  label: 'test',
  url: 'https://example.test/completions',
  model: 'test-model',
  key: 'test-key',
}

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
        controller.close()
      },
    }),
  )
}

describe('API benchmark', () => {
  it('measures first visible text rather than reasoning, including split SSE events', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        streamResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\r\n\r\n',
          'data: {"choices":[{"delta":{"content":"Hel',
          'lo"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":" world"}}]}\r\n\r\ndata: [DONE]\r\n\r\n',
        ]),
      )
    const now = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(300).mockReturnValueOnce(600)
    await expect(measureStream(model, fetcher, now)).resolves.toEqual({
      firstTextMs: 200,
      totalMs: 500,
      outputCharacters: 11,
    })
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect(body.messages).toEqual([{ role: 'user', content: SAMPLE_QUESTION }])
    expect(body.stream).toBe(true)
  })

  it('reports provider errors and incomplete streams instead of success', async () => {
    await expect(
      measureStream(model, vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }))),
    ).rejects.toThrow('HTTP 429')
    await expect(
      measureStream(
        model,
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(streamResponse(['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'])),
      ),
    ).rejects.toThrow('without a completion marker')
    await expect(
      measureStream(model, vi.fn<typeof fetch>().mockResolvedValue(streamResponse(['data: [DONE]\n\n']))),
    ).rejects.toThrow('no visible answer')
  })

  it('computes a median without changing the samples', () => {
    const values = [5, 1, 3, 7]
    expect(median(values)).toBe(4)
    expect(values).toEqual([5, 1, 3, 7])
  })
})
