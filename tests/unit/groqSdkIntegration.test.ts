import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamGroq } from '../../electron/services/groqService'
import { GeminiFallbackCircuit, GroqSmartCooldown, routeStream } from '../../electron/services/llmRouter'

describe('Groq SDK HTTP errors', () => {
  let server: Server | undefined

  afterEach(async () => {
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())))
      server = undefined
    }
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([
    [429, '7', 7000],
    [429, undefined, 60_000],
    [413, '38', 38_000],
  ])('handles a real SDK %i and retry-after %s for Smart cooldown', async (status, retryAfter, cooldownMs) => {
    const models: string[] = []
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString()))
      request.on('end', () => {
        const model = JSON.parse(body).model as string
        models.push(model)
        if (models.length === 1) {
          response.writeHead(status, {
            'content-type': 'application/json',
            'x-ratelimit-remaining-tokens': '1285',
            ...(retryAfter ? { 'retry-after': retryAfter } : {}),
          })
          response.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'limited' } }))
          return
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end('data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('GROQ_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const cooldown = new GroqSmartCooldown()
    const options = {
      groqKey: 'secret-test-key',
      system: 'full profile and instructions',
      question: 'question',
      ultraFast: false,
      tier: 'smart' as const,
      liveQuestion: true,
      fastFallbackSystem: 'compact',
      signal: new AbortController().signal,
    }
    const providers = {
      groq: streamGroq,
      gemini: async function* () {
        yield 'unexpected'
      },
    }
    await routeStream(options, vi.fn(), providers, new GeminiFallbackCircuit(), cooldown)
    expect(cooldown.remainingMs(options.groqKey)).toBeGreaterThan(cooldownMs - 2000)
    await routeStream(options, vi.fn(), providers, new GeminiFallbackCircuit(), cooldown)
    expect(models).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'openai/gpt-oss-20b'])
    expect(log).toHaveBeenCalledWith(
      'Groq rate limits:',
      expect.objectContaining({ status, 'retry-after': retryAfter, 'x-ratelimit-remaining-tokens': '1285' }),
    )
    expect(JSON.stringify(log.mock.calls)).not.toContain(options.groqKey)
  })

  it('preserves a real SDK 413 error rather than masking it with a header exception', async () => {
    server = createServer((_request, response) => {
      response.writeHead(413, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'too large' } }))
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('GROQ_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const stream = streamGroq({
      apiKey: 'test-key',
      system: 'system',
      question: 'question',
      ultraFast: false,
      signal: new AbortController().signal,
    })
    await expect(stream.next()).rejects.toMatchObject({ status: 413 })
  })

  it('streams text and reports final usage with the installed SDK', async () => {
    let payload: unknown
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString()))
      request.on('end', () => {
        payload = JSON.parse(body)
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('data: {"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n')
        response.write('data: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}]}\n\n')
        response.end(
          'data: {"choices":[],"x_groq":{"usage":{"prompt_tokens":12,"completion_tokens":4}}}\n\ndata: [DONE]\n\n',
        )
      })
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('GROQ_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const chunks: string[] = []
    for await (const chunk of streamGroq({
      apiKey: 'test-key',
      system: 'system',
      question: 'question',
      ultraFast: true,
      signal: new AbortController().signal,
    }))
      chunks.push(chunk)
    expect(chunks).toEqual(['Hello', ' there'])
    expect(payload).toMatchObject({
      model: 'openai/gpt-oss-20b',
      reasoning_effort: 'low',
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'question' },
      ],
    })
    expect(log).toHaveBeenCalledWith(
      'Groq completion usage:',
      expect.objectContaining({ finish_reason: 'stop', prompt_tokens: 12, completion_tokens: 4 }),
    )
  })
})
