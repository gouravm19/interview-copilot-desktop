import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('groq-sdk', () => ({
  default: class {
    chat = { completions: { create: mocks.create } }
  },
}))

import { streamGroq } from '../../electron/services/groqService'

describe('Groq streaming', () => {
  beforeEach(() => vi.resetAllMocks())

  it.each([
    [true, 'openai/gpt-oss-20b', 1024],
    [false, 'openai/gpt-oss-120b', 2048],
  ])('requests a visible answer with a sufficient token budget (fast: %s)', async (ultraFast, model, budget) => {
    mocks.create.mockResolvedValue(
      (async function* () {
        yield { choices: [{ delta: { content: 'answer' }, finish_reason: null }] }
        yield { choices: [{ delta: {}, finish_reason: 'stop' }] }
      })(),
    )
    const signal = new AbortController().signal
    const result = []
    for await (const text of streamGroq({ apiKey: 'key', system: 'system', question: 'question', ultraFast, signal }))
      result.push(text)
    expect(result).toEqual(['answer'])
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        model,
        reasoning_effort: 'low',
        max_completion_tokens: budget,
        stream: true,
      }),
      { signal },
    )
  })

  it('logs the finish reason when Groq returns no visible text', async () => {
    mocks.create.mockResolvedValue(
      (async function* () {
        yield { choices: [{ delta: {}, finish_reason: 'length' }] }
      })(),
    )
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
})
