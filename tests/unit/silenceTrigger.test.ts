import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSilenceTrigger } from '../../src/hooks/silenceTrigger'

describe('auto-answer silence detection', () => {
  afterEach(() => vi.useRealTimers())

  it('coalesces finalized segments and waits after the latest interim or final', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('Explain how caching works', true, 0)
    await vi.advanceTimersByTimeAsync(1500)
    trigger.onTranscript('and when', false, 1)
    await vi.advanceTimersByTimeAsync(4999)
    expect(submit).not.toHaveBeenCalled()
    trigger.onTranscript('and when to use it?', true, 1)
    await vi.advanceTimersByTimeAsync(1999)
    expect(submit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(submit).toHaveBeenCalledExactlyOnceWith('Explain how caching works and when to use it?')
    trigger.onUtteranceEnd()
    await vi.advanceTimersByTimeAsync(3000)
    expect(submit).toHaveBeenCalledOnce()
  })

  it('extends the wait for unfinished speech and setup phrases', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit, { getDelayMs: () => 1200 })
    trigger.onTranscript('In your project', true)
    await vi.advanceTimersByTimeAsync(2199)
    expect(submit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(submit).toHaveBeenCalledOnce()
  })

  it('re-requests a clear late continuation only once', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit, { allowContinuation: () => true })
    trigger.onTranscript('Explain how caching works', true, 0)
    await vi.advanceTimersByTimeAsync(2000)
    trigger.onTranscript('and what are the tradeoffs?', true, 1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(submit).toHaveBeenNthCalledWith(2, 'Explain how caching works and what are the tradeoffs?', {
      continuationOf: 'Explain how caching works',
    })
    trigger.onTranscript('and another detail', true, 2)
    await vi.advanceTimersByTimeAsync(3000)
    expect(submit).toHaveBeenNthCalledWith(3, 'and another detail')
  })

  it('manual flush never submits interim text', () => {
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('Explain caching', false)
    expect(trigger.flush(true)).toBe(false)
    trigger.onTranscript('Explain caching', true)
    expect(trigger.flush(true)).toBe(true)
    expect(submit).toHaveBeenCalledExactlyOnceWith('Explain caching', { manual: true })
  })

  it('keeps earlier final segments when a delayed final corrects submitted interim speech', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit, { getDelayMs: () => 1200 })
    trigger.onTranscript('Explain the cache design', true, 0)
    trigger.onTranscript('and how it scales', false, 1)
    await vi.advanceTimersByTimeAsync(4200)
    expect(submit).toHaveBeenCalledExactlyOnceWith('Explain the cache design and how it scales', { provisional: true })
    trigger.onTranscript('and how it scales under load', true, 1)
    await vi.advanceTimersByTimeAsync(1200)
    expect(submit).toHaveBeenLastCalledWith('Explain the cache design and how it scales under load', {
      continuationOf: 'Explain the cache design and how it scales',
    })
  })

  it('keeps an ignored final question available for manual submission without auto-retrying it', async () => {
    vi.useFakeTimers()
    const submit = vi.fn((_question: string, metadata?: { manual?: boolean }) => Boolean(metadata?.manual))
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('A longer statement about distributed caching strategies', true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(submit).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(trigger.hasPending()).toBe(true)
    expect(trigger.flush(true)).toBe(true)
    expect(submit).toHaveBeenLastCalledWith('A longer statement about distributed caching strategies', { manual: true })
    expect(trigger.hasPending()).toBe(false)
  })

  it('replaces an ignored question with new speech instead of merging them', async () => {
    vi.useFakeTimers()
    const submit = vi.fn(() => false)
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('First ignored phrase here', true)
    await vi.advanceTimersByTimeAsync(2000)
    trigger.onTranscript('New question is here', true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(submit).toHaveBeenLastCalledWith('New question is here')
    trigger.clear()
    expect(trigger.hasPending()).toBe(false)
  })

  it('does not submit cleared speech', async () => {
    vi.useFakeTimers()
    const submit = vi.fn()
    const trigger = createSilenceTrigger(submit)
    trigger.onTranscript('partial', false)
    trigger.clear()
    await vi.advanceTimersByTimeAsync(5000)
    expect(submit).not.toHaveBeenCalled()
  })
})
