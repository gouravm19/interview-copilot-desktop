// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptEvent } from '../../src/types/ipc'
import { useDeepgramStream } from '../../src/hooks/useDeepgramStream'
import { useCopilotStore } from '../../src/store/useCopilotStore'

describe('Deepgram transcript hook', () => {
  let listener: (event: TranscriptEvent) => void
  const startTranscription = vi.fn(async (_id: string) => {})
  const stopTranscription = vi.fn(async (_id: string) => {})
  const sendAudioChunk = vi.fn(async (_id: string, _chunk: ArrayBuffer) => true)
  beforeEach(() => {
    vi.useFakeTimers()
    startTranscription.mockClear()
    stopTranscription.mockClear()
    sendAudioChunk.mockClear()
    useCopilotStore.setState({
      segments: [],
      interim: null,
      sttStatus: 'idle',
      autoAnswer: false,
      fastAutoAnswer: false,
      audioPaused: false,
    })
    Object.defineProperty(window, 'copilotAPI', {
      configurable: true,
      value: {
        startTranscription,
        stopTranscription,
        sendAudioChunk,
        onTranscription: (callback: (event: TranscriptEvent) => void) => {
          listener = callback
          return () => {}
        },
      },
    })
  })
  afterEach(() => {
    cleanup()
    delete window.copilotAPI
    vi.useRealTimers()
  })

  it('auto-submits a detected question after 1.3 seconds when enabled', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    await act(async () => {
      await result.current.send(new ArrayBuffer(4))
    })
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'explain caching', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1299)
    })
    expect(auto).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(auto).toHaveBeenCalledWith('explain caching')
    await act(async () => {
      await result.current.stop()
    })
  })

  it('auto-submits short topic phrases but ignores filler and conversational statements', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'Java 17 features.', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).toHaveBeenCalledExactlyOnceWith('Java 17 features.')
    act(() => listener({ sessionId: id, type: 'transcript', text: 'Okay, great, thanks.', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    act(() => listener({ sessionId: id, type: 'transcript', text: 'I am ready.', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).toHaveBeenCalledOnce()
  })

  it('ignores stale sessions and clears pending auto-answers on disconnect', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: 'stale', type: 'transcript', text: 'ignore', isFinal: true })
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'pending', isFinal: true })
      listener({ sessionId: id, type: 'status', status: 'reconnecting' })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(auto).not.toHaveBeenCalled()
    expect(useCopilotStore.getState().segments.map((item) => item.text)).toEqual(['pending'])
    await act(async () => {
      await result.current.stop()
    })
  })

  it('clears live text and pending auto-answer without stopping new transcription', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'old question', isFinal: true })
      listener({ sessionId: id, type: 'transcript', text: 'interim words', isFinal: false })
      result.current.clearTranscript()
    })

    expect(useCopilotStore.getState().segments).toEqual([])
    expect(useCopilotStore.getState().interim).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(auto).not.toHaveBeenCalled()
    act(() => listener({ sessionId: id, type: 'transcript', text: 'What is caching?', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(auto).toHaveBeenCalledOnce()
    expect(auto).toHaveBeenCalledWith('What is caching?')
    expect(stopTranscription).not.toHaveBeenCalled()
  })

  it('automatically submits delayed-final speech only once when auto-answer is enabled', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'explain transactions', isFinal: false, segmentStart: 2 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(auto).toHaveBeenCalledExactlyOnceWith('explain transactions')
    act(() =>
      listener({ sessionId: id, type: 'transcript', text: 'explain transactions.', isFinal: true, segmentStart: 2 }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(auto).toHaveBeenCalledOnce()
  })

  it('submits after 700ms in faster mode, and ignores a late final', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      useCopilotStore.getState().setFastAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'How does caching work', isFinal: false, segmentStart: 2 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(699)
    })
    expect(auto).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(auto).toHaveBeenCalledExactlyOnceWith('How does caching work')
    act(() =>
      listener({ sessionId: id, type: 'transcript', text: 'How does caching work?', isFinal: true, segmentStart: 2 }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).toHaveBeenCalledOnce()
  })

  it('cancels the timer when auto-answer is turned off', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'pending', isFinal: false, segmentStart: 1 })
    })

    act(() => useCopilotStore.getState().setAutoAnswer(false))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(auto).not.toHaveBeenCalled()
  })

  it('discards transcripts and pending auto-answers while paused', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'What is caching?', isFinal: true })
      useCopilotStore.getState().setAudioPaused(true)
      listener({ sessionId: id, type: 'transcript', text: 'What is Redis?', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(auto).not.toHaveBeenCalled()
    expect(useCopilotStore.getState().segments.map((segment) => segment.text)).toEqual(['What is caching?'])
  })

  it('ignores filler and duplicate questions but accepts different follow-ups immediately', async () => {
    const auto = vi.fn()
    const { result } = renderHook(() => useDeepgramStream(auto, vi.fn()))
    await act(async () => {
      await result.current.start()
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      useCopilotStore.getState().setAutoAnswer(true)
      listener({ sessionId: id, type: 'status', status: 'connected' })
      listener({ sessionId: id, type: 'transcript', text: 'Okay, great, thanks.', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).not.toHaveBeenCalled()
    act(() => listener({ sessionId: id, type: 'transcript', text: 'How does caching work?', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).toHaveBeenCalledOnce()
    act(() => listener({ sessionId: id, type: 'transcript', text: 'How does caching work?', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).toHaveBeenCalledOnce()
    act(() =>
      listener({ sessionId: id, type: 'transcript', text: 'Is Redis persistent', isFinal: false, segmentStart: 5 }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(auto).toHaveBeenCalledTimes(2)
    expect(auto).toHaveBeenLastCalledWith('Is Redis persistent')
  })
})
