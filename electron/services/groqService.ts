import Groq from 'groq-sdk'
import type { ChatCompletionCreateParamsStreaming } from 'groq-sdk/resources/chat/completions'

export interface GroqRequest {
  apiKey: string
  system: string
  question: string
  context?: string
  ultraFast: boolean
  maxOutputTokens?: number
  onOutputLimit?: () => void
  signal: AbortSignal
}

type HeadersLike = Pick<Headers, 'get'> | Record<string, string | string[] | undefined>

export function rateLimitHeaders(headers?: HeadersLike): Record<string, string | undefined> {
  try {
    const read = (name: string) => {
      let value: string | null | undefined
      if (headers && 'get' in headers && typeof headers.get === 'function') {
        value = headers.get(name)
      } else if (headers) {
        const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name)
        const raw: unknown = entry?.[1]
        value = Array.isArray(raw) ? raw[0] : typeof raw === 'string' ? raw : undefined
      }
      return typeof value === 'string' && value.length <= 128 && !/[\r\n]/.test(value) ? value || undefined : undefined
    }
    return {
      'retry-after': read('retry-after'),
      'x-ratelimit-remaining-requests': read('x-ratelimit-remaining-requests'),
      'x-ratelimit-remaining-tokens': read('x-ratelimit-remaining-tokens'),
      'x-ratelimit-reset-tokens': read('x-ratelimit-reset-tokens'),
    }
  } catch {
    console.warn('Unable to read Groq rate-limit headers.')
    return {}
  }
}

function logRateLimits(model: string, status: number | undefined, headers?: HeadersLike): void {
  try {
    console.info('Groq rate limits:', { model, status, ...rateLimitHeaders(headers) })
  } catch {
    console.warn('Unable to log Groq rate limits.')
  }
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && key in value ? Reflect.get(value, key) : undefined
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export async function* streamGroq(request: GroqRequest): AsyncGenerator<string> {
  const client = new Groq({ apiKey: request.apiKey, maxRetries: 0 })
  const model = request.ultraFast ? 'openai/gpt-oss-20b' : 'openai/gpt-oss-120b'
  const params: ChatCompletionCreateParamsStreaming & {
    reasoning_effort: 'low'
    stream_options: { include_usage: true }
  } = {
    model,
    messages: [
      { role: 'system', content: request.system },
      {
        role: 'user',
        content: request.context ? `${request.context}\n\nCurrent question:\n${request.question}` : request.question,
      },
    ],
    temperature: request.ultraFast ? 0.2 : 0.25,
    max_completion_tokens: request.maxOutputTokens ?? (request.ultraFast ? 1024 : 2048),
    reasoning_effort: 'low',
    stream_options: { include_usage: true },
    stream: true,
  }
  let stream: AsyncIterable<import('groq-sdk/resources/chat/completions').ChatCompletionChunk>
  try {
    const result = await client.chat.completions.create(params, { signal: request.signal }).withResponse()
    stream = result.data
    logRateLimits(model, result.response.status, result.response.headers)
  } catch (error) {
    if (error instanceof Groq.APIError) logRateLimits(model, error.status, error.headers)
    throw error
  }
  let emitted = false
  let finishReason: string | null = null
  let usage: unknown
  for await (const chunk of stream) {
    finishReason = chunk.choices[0]?.finish_reason ?? finishReason
    try {
      usage = field(chunk, 'usage') ?? chunk.x_groq?.usage ?? usage
    } catch {
      console.warn('Unable to read Groq completion usage.')
    }
    const text = chunk.choices[0]?.delta?.content
    if (text) {
      emitted = true
      yield text
    }
  }
  try {
    console.info('Groq completion usage:', {
      model,
      finish_reason: finishReason,
      prompt_tokens: tokenCount(field(usage, 'prompt_tokens')),
      completion_tokens: tokenCount(field(usage, 'completion_tokens')),
      cached_tokens: tokenCount(field(field(usage, 'prompt_tokens_details'), 'cached_tokens')),
      reasoning_tokens: tokenCount(field(field(usage, 'completion_tokens_details'), 'reasoning_tokens')),
    })
  } catch {
    console.warn('Unable to log Groq completion usage.')
  }
  if (!emitted && finishReason) console.warn(`Groq finished without visible text (reason: ${finishReason}).`)
  if (emitted && finishReason === 'length') request.onOutputLimit?.()
}
