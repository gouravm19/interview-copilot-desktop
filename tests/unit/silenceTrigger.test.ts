import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSilenceTrigger } from '../../src/hooks/silenceTrigger'

describe('auto-answer silence detection', () => {
  afterEach(() => vi.useRealTimers())

  it('waits 1.3 seconds after speech updates and submits new final text only once', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('First sentence.', true)
    await vi.advanceTimersByTimeAsync(1000)
    trigger.onTranscript('interim', false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(submit).not.toHaveBeenCalled()
    trigger.onTranscript('Second sentence.', true)
    await vi.advanceTimersByTimeAsync(1299)
    expect(submit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(submit).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledWith('First sentence. Second sentence.')
    await vi.advanceTimersByTimeAsync(2000)
    expect(submit).toHaveBeenCalledOnce()
  })

  it('submits interim speech after 1.3 seconds and ignores a late final for the same segment', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('What is caching', false, 0)
    await vi.advanceTimersByTimeAsync(1000)
    trigger.onTranscript('What is caching', false, 0)
    await vi.advanceTimersByTimeAsync(299)
    expect(submit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(submit).toHaveBeenCalledExactlyOnceWith('What is caching')
    trigger.onTranscript('What is caching?', true, 0)
    await vi.advanceTimersByTimeAsync(2000)
    expect(submit).toHaveBeenCalledOnce()
  })

  it('submits the complete updated question when speech continues after a provisional answer', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('What is caching', false, 0)
    await vi.advanceTimersByTimeAsync(1500)
    trigger.onTranscript('What is caching and why use it', false, 0)
    trigger.onTranscript('What is caching and why use it?', true, 0)
    await vi.advanceTimersByTimeAsync(1500)
    expect(submit.mock.calls).toEqual([['What is caching'], ['What is caching and why use it?']])
  })

  it('does not submit cleared speech', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('partial', false)
    trigger.clear()
    await vi.advanceTimersByTimeAsync(2000)
    expect(submit).not.toHaveBeenCalled()
  })
})
