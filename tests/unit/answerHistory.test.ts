import { beforeEach, describe, expect, it } from 'vitest'
import { useCopilotStore } from '../../src/store/useCopilotStore'

describe('answer history', () => {
  beforeEach(() => useCopilotStore.setState({ answerHistory: [] }))

  it('retains the most recent 15 answers', () => {
    for (let i = 0; i < 16; i++) {
      useCopilotStore.getState().addAnswer({
        id: String(i),
        question: `question ${i}`,
        answer: `answer ${i}`,
        shortAnswer: '',
        example: '',
        mode: 'concise',
        tier: 'fast',
        screenshot: false,
        timestamp: '',
      })
    }
    const history = useCopilotStore.getState().answerHistory
    expect(history).toHaveLength(15)
    expect(history[0].id).toBe('1')
    expect(history[14].id).toBe('15')
  })
})
