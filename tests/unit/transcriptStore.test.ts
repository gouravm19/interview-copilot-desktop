import { beforeEach, describe, expect, it } from 'vitest'
import { useCopilotStore } from '../../src/store/useCopilotStore'

describe('rolling transcript', () => {
  beforeEach(() => useCopilotStore.setState({ segments: [], interim: null }))

  it('keeps final and interim text separately and expires each after 60 seconds', () => {
    const state = useCopilotStore.getState()
    state.appendTranscript('first', true, 1000)
    state.appendTranscript('second', true, 45_000)
    state.appendTranscript('typing', false, 50_000)
    useCopilotStore.getState().expireTranscript(61_001)
    expect(useCopilotStore.getState().segments.map((item) => item.text)).toEqual(['second'])
    expect(useCopilotStore.getState().interim?.text).toBe('typing')
    useCopilotStore.getState().expireTranscript(110_000)
    expect(useCopilotStore.getState().segments).toEqual([])
    expect(useCopilotStore.getState().interim).toBeNull()
  })

  it('replaces interim text and clears it when a final result arrives', () => {
    useCopilotStore.getState().appendTranscript('interim', false, 10)
    useCopilotStore.getState().appendTranscript('replacement', false, 20)
    expect(useCopilotStore.getState().interim?.text).toBe('replacement')
    useCopilotStore.getState().appendTranscript('final', true, 30)
    expect(useCopilotStore.getState().interim).toBeNull()
    expect(useCopilotStore.getState().segments.map((item) => item.text)).toEqual(['final'])
  })
})
