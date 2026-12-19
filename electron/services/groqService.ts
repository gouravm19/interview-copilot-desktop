import Groq from 'groq-sdk'
import type { ChatCompletionCreateParamsStreaming } from 'groq-sdk/resources/chat/completions'

export interface GroqRequest {
  apiKey: string
  system: string
  question: string
  ultraFast: boolean
  signal: AbortSignal
}

export async function* streamGroq(request: GroqRequest): AsyncGenerator<string> {
  const client = new Groq({ apiKey: request.apiKey, maxRetries: 0 })
  const params: ChatCompletionCreateParamsStreaming & { reasoning_effort: 'low' } = {
    model: request.ultraFast ? 'openai/gpt-oss-20b' : 'openai/gpt-oss-120b',
    messages: [
      { role: 'system', content: request.system },
      { role: 'user', content: request.question },
    ],
    temperature: request.ultraFast ? 0.2 : 0.25,
    max_completion_tokens: request.ultraFast ? 1024 : 2048,
    reasoning_effort: 'low',
    stream: true,
  }
  const stream = await client.chat.completions.create(params, { signal: request.signal })
  let emitted = false
  let finishReason: string | null = null
  for await (const chunk of stream) {
    finishReason = chunk.choices[0]?.finish_reason ?? finishReason
    const text = chunk.choices[0]?.delta?.content
    if (text) {
      emitted = true
      yield text
    }
  }
  if (!emitted && finishReason) console.warn(`Groq finished without visible text (reason: ${finishReason}).`)
}
