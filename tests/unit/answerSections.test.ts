import { describe, expect, it } from 'vitest'
import { answerSections } from '../../src/components/answerSections'

describe('streaming answer sections', () => {
  it('withholds split markers and shows sections as text arrives', () => {
    expect(answerSections('[[SHORT_')).toEqual({ short: '', detailed: '' })
    expect(answerSections('[[SHORT_ANSWER]]Hello[[DETAIL')).toEqual({ short: 'Hello', detailed: '' })
    expect(answerSections('[[SHORT_ANSWER]]Hello[[DETAILED_ANSWER]]World')).toEqual({
      short: 'Hello',
      detailed: 'World',
    })
  })

  it('shows unstructured provider output instead of dropping it', () => {
    expect(answerSections('Plain answer')).toEqual({ short: '', detailed: 'Plain answer' })
  })
})
