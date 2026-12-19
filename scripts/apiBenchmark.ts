import { performance } from 'node:perf_hooks'

export const SAMPLE_QUESTION = 'Explain database caching in three short sentences.'

export interface BenchmarkModel {
  label: string
  url: string
  model: string
  key: string
  reasoningEffort?: 'low'
}

export interface BenchmarkResult {
  firstTextMs: number
  totalMs: number
  outputCharacters: number
}

export async function measureStream(
  model: BenchmarkModel,
  fetcher: typeof fetch = fetch,
  now: () => number = () => performance.now(),
): Promise<BenchmarkResult> {
  const started = now()
  const response = await fetcher(model.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${model.key}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: model.model,
      messages: [{ role: 'user', content: SAMPLE_QUESTION }],
      max_tokens: 350,
      temperature: 0.2,
      stream: true,
      ...(model.reasoningEffort ? { reasoning_effort: model.reasoningEffort } : {}),
    }),
    signal: AbortSignal.timeout(45_000),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  if (!response.body) throw new Error('Provider returned an empty response stream.')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let firstTextMs: number | undefined
  let outputCharacters = 0
  let done = false

  function consumeEvent(event: string): void {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n')
    if (!data) return
    if (data === '[DONE]') {
      done = true
      return
    }
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      throw new Error('Provider returned invalid streaming data.')
    }
    if (!payload || typeof payload !== 'object') throw new Error('Provider returned invalid streaming data.')
    if ('error' in payload) throw new Error('Provider reported a streaming error.')
    const choices = 'choices' in payload ? payload.choices : undefined
    if (!Array.isArray(choices)) return
    const content: unknown = choices[0]?.delta?.content
    if (typeof content !== 'string') return
    if (firstTextMs === undefined && content.trim()) firstTextMs = now() - started
    outputCharacters += content.length
  }

  try {
    while (!done) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let boundary: RegExpExecArray | null
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        consumeEvent(buffer.slice(0, boundary.index))
        buffer = buffer.slice(boundary.index + boundary[0].length)
        if (done) break
      }
    }
    if (!done) throw new Error('Provider stream ended without a completion marker.')
    if (firstTextMs === undefined) throw new Error('Provider returned no visible answer text.')
    return { firstTextMs, totalMs: now() - started, outputCharacters }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function median(values: number[]): number {
  if (!values.length) throw new Error('Cannot calculate a median without successful results.')
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
