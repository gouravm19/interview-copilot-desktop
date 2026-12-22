import { beforeEach, describe, expect, it, vi } from 'vitest'
import Groq from 'groq-sdk'

const mocks = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('groq-sdk', () => ({
  default: class {
    static APIError = class extends Error {}
    chat = { completions: { create: mocks.create } }
  },
}))

import { rateLimitHeaders, streamGroq } from '../../electron/services/groqService'

describe('Groq streaming', () => {
  beforeEach(() => vi.resetAllMocks())

  it('reads rate-limit values from Headers and case-insensitive SDK header records', () => {
    expect(rateLimitHeaders(new Headers({ 'Retry-After': '7' }))['retry-after']).toBe('7')
    expect(
      rateLimitHeaders({ 'Retry-After': '9', 'X-RateLimit-Remaining-Tokens': '1285', authorization: 'secret' }),
    ).toEqual({
      'retry-after': '9',
      'x-ratelimit-remaining-requests': undefined,
      'x-ratelimit-remaining-tokens': '1285',
      'x-ratelimit-reset-tokens': undefined,
    })
    expect(rateLimitHeaders({ 'retry-after': 'x'.repeat(129) })['retry-after']).toBeUndefined()
    expect(rateLimitHeaders({ 'RETRY-AFTER': ['12'] })['retry-after']).toBe('12')
    expect(rateLimitHeaders()['retry-after']).toBeUndefined()
  })

  it('does not throw when a header accessor fails', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      rateLimitHeaders({
        get: () => {
          throw new Error('broken headers')
        },
      }),
    ).toEqual({})
    expect(warning).toHaveBeenCalledWith('Unable to read Groq rate-limit headers.')
    warning.mockRestore()
  })

  it('preserves the provider error if rate-limit logging fails', async () => {
    const error = Object.assign(new Groq.APIError(429, {}, 'limited', new Headers()), {
      status: 429,
      headers: new Headers(),
    })
    mocks.create.mockReturnValue({ withResponse: async () => Promise.reject(error) })
    const log = vi.spyOn(console, 'info').mockImplementation(() => {
      throw new Error('logging failed')
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(
        streamGroq({
          apiKey: 'key',
          system: 'system',
          question: 'question',
          ultraFast: false,
          signal: new AbortController().signal,
        }).next(),
      ).rejects.toBe(error)
      expect(warning).toHaveBeenCalledWith('Unable to log Groq rate limits.')
    } finally {
      log.mockRestore()
      warning.mockRestore()
    }
  })

  it.each([
    [true, 'openai/gpt-oss-20b', 1024],
    [false, 'openai/gpt-oss-120b', 2048],
  ])('requests a visible answer with a sufficient token budget (fast: %s)', async (ultraFast, model, budget) => {
    mocks.create.mockReturnValue({
      withResponse: async () => ({
        response: { status: 200, headers: new Headers() },
        data: (async function* () {
          yield { choices: [{ delta: { content: 'answer' }, finish_reason: null }] }
          yield { choices: [{ delta: {}, finish_reason: 'stop' }] }
        })(),
      }),
    })
    const signal = new AbortController().signal
    const result = []
    for await (const text of streamGroq({ apiKey: 'key', system: 'system', question: 'question', ultraFast, signal }))
      result.push(text)
    expect(result).toEqual(['answer'])
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        model,
        reasoning_effort: 'low',
        stream_options: { include_usage: true },
        max_completion_tokens: budget,
        stream: true,
      }),
      { signal },
    )
  })

  it('logs provider-reported usage without recording the answer or key', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    mocks.create.mockReturnValue({
      withResponse: async () => ({
        response: { status: 200, headers: new Headers() },
        data: (async function* () {
          yield { choices: [{ delta: { content: 'private answer' }, finish_reason: 'length' }] }
          yield {
            choices: [],
            x_groq: {
              usage: {
                prompt_tokens: 5000,
                completion_tokens: 1715,
                prompt_tokens_details: { cached_tokens: 1200 },
                completion_tokens_details: { reasoning_tokens: 600 },
              },
            },
          }
        })(),
      }),
    })
    try {
      for await (const _text of streamGroq({
        apiKey: 'secret-key',
        system: 'private system',
        question: 'private question',
        ultraFast: false,
        signal: new AbortController().signal,
      })) {
        /* consume stream */
      }
      expect(log).toHaveBeenCalledWith('Groq completion usage:', {
        model: 'openai/gpt-oss-120b',
        finish_reason: 'length',
        prompt_tokens: 5000,
        completion_tokens: 1715,
        cached_tokens: 1200,
        reasoning_tokens: 600,
      })
      expect(log.mock.calls.filter(([message]) => message === 'Groq completion usage:')).toHaveLength(1)
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret-key|private/)
    } finally {
      log.mockRestore()
    }
  })

  it('logs the finish reason when Groq returns no visible text', async () => {
    mocks.create.mockReturnValue({
      withResponse: async () => ({
        response: { status: 200, headers: new Headers() },
        data: (async function* () {
          yield { choices: [{ delta: {}, finish_reason: 'length' }] }
        })(),
      }),
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for await (const _text of streamGroq({
        apiKey: 'key',
        system: 'system',
        question: 'question',
        ultraFast: true,
        signal: new AbortController().signal,
      })) {
        /* consume stream */
      }
      expect(warning).toHaveBeenCalledWith('Groq finished without visible text (reason: length).')
    } finally {
      warning.mockRestore()
    }
  })

  it('keeps the system prefix stable and logs only rate-limit headers', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    mocks.create.mockReturnValue({
      withResponse: async () => ({
        response: { status: 200, headers: new Headers({ 'retry-after': '5', authorization: 'secret' }) },
        data: (async function* () {
          yield { choices: [{ delta: { content: 'answer' }, finish_reason: 'length' }] }
        })(),
      }),
    })
    const limited = vi.fn()
    try {
      for await (const _text of streamGroq({
        apiKey: 'secret',
        system: 'static prefix',
        context: 'recent context',
        question: 'active question',
        ultraFast: false,
        maxOutputTokens: 1536,
        onOutputLimit: limited,
        signal: new AbortController().signal,
      })) {
        /* consume stream */
      }
      expect(mocks.create.mock.calls[0][0]).toMatchObject({
        max_completion_tokens: 1536,
        messages: [
          { role: 'system', content: 'static prefix' },
          { role: 'user', content: expect.stringContaining('active question') },
        ],
      })
      expect(log).toHaveBeenCalledWith('Groq rate limits:', expect.objectContaining({ 'retry-after': '5' }))
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret')
      expect(limited).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })
})
