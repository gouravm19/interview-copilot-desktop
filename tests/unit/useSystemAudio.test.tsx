// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSystemAudio } from '../../src/hooks/useSystemAudio'

class FakeTrack {
  readyState = 'live'
  stop = vi.fn(() => { this.readyState = 'ended' })
  addEventListener = vi.fn()
}

class FakeMediaStream {
  constructor(private tracks: FakeTrack[]) {}
  getAudioTracks() { return this.tracks.filter((track) => track === audioTrack) }
  getVideoTracks() { return this.tracks.filter((track) => track === videoTrack) }
  getTracks() { return this.tracks }
}

class FakeRecorder {
  static instances: FakeRecorder[] = []
  static isTypeSupported = vi.fn(() => true)
  state = 'inactive'
  ondataavailable: ((event: { data: { size: number; arrayBuffer(): Promise<ArrayBuffer> } }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Array<() => void> = []
  start = vi.fn((_timeslice: number) => { this.state = 'recording' })
  stop = vi.fn(() => {
    this.state = 'inactive'
    this.onstop?.()
    this.listeners.splice(0).forEach((listener) => listener())
  })
  addEventListener(type: string, callback: () => void) {
    if (type === 'stop') this.listeners.push(callback)
  }
  emit(bytes: number[]) {
    const data = new Uint8Array(bytes).buffer
    this.ondataavailable?.({ data: { size: data.byteLength, arrayBuffer: async () => data } })
  }
  constructor() { FakeRecorder.instances.push(this) }
}

let audioTrack: FakeTrack
let videoTrack: FakeTrack

describe('system audio hook', () => {
  beforeEach(() => {
    audioTrack = new FakeTrack()
    videoTrack = new FakeTrack()
    FakeRecorder.instances = []
    vi.stubGlobal('MediaStream', FakeMediaStream)
    vi.stubGlobal('MediaRecorder', FakeRecorder)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(async () => new FakeMediaStream([audioTrack, videoTrack])),
        getUserMedia: vi.fn(async () => new FakeMediaStream([audioTrack])),
      },
    })
    Object.defineProperty(window, 'copilotAPI', { configurable: true, value: {} })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    delete window.copilotAPI
  })

  it('stops video, sends audio in order, and restarts the recorder on reconnect', async () => {
    const startTranscription = vi.fn(async () => {})
    const sendAudio = vi.fn(async () => true)
    const stopTranscription = vi.fn(async () => {})
    const onNotice = vi.fn()
    const { result, rerender } = renderHook(
      ({ sttStatus }) => useSystemAudio({ sttStatus, startTranscription, sendAudio, stopTranscription, onNotice }),
      { initialProps: { sttStatus: 'idle' } },
    )
    await act(async () => { result.current.start('system') })
    await waitFor(() => expect(startTranscription).toHaveBeenCalledOnce())
    expect(videoTrack.stop).toHaveBeenCalledOnce()
    rerender({ sttStatus: 'connected' })
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(1))
    expect(FakeRecorder.instances[0].start).toHaveBeenCalledWith(250)
    act(() => FakeRecorder.instances[0].emit([1, 2]))
    await waitFor(() => expect(sendAudio).toHaveBeenCalledOnce())
    rerender({ sttStatus: 'reconnecting' })
    await waitFor(() => expect(FakeRecorder.instances[0].stop).toHaveBeenCalledOnce())
    rerender({ sttStatus: 'connected' })
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(2))
    act(() => {
      FakeRecorder.instances[0].emit([9])
      FakeRecorder.instances[1].emit([3])
    })
    await waitFor(() => expect(sendAudio).toHaveBeenCalledTimes(2))
    expect(new Uint8Array(sendAudio.mock.calls[1][0])).toEqual(new Uint8Array([3]))
    await act(async () => { await result.current.stop() })
    expect(stopTranscription).toHaveBeenCalledOnce()
    expect(audioTrack.stop).toHaveBeenCalledOnce()
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('reports an audio track that ended when video was stopped', async () => {
    videoTrack.stop.mockImplementation(() => { audioTrack.readyState = 'ended' })
    const startTranscription = vi.fn(async () => {})
    const onNotice = vi.fn()
    const { result } = renderHook(() => useSystemAudio({
      sttStatus: 'idle',
      startTranscription,
      sendAudio: vi.fn(async () => true),
      stopTranscription: vi.fn(async () => {}),
      onNotice,
    }))
    await act(async () => { result.current.start('system') })
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('Unable to start system audio: System audio was not available.'))
    expect(startTranscription).not.toHaveBeenCalled()
  })

  it('releases audio when the transcription session stops unexpectedly', async () => {
    const stopTranscription = vi.fn(async () => {})
    const { result, rerender } = renderHook(
      ({ sttStatus }) => useSystemAudio({
        sttStatus,
        startTranscription: vi.fn(async () => {}),
        sendAudio: vi.fn(async () => true),
        stopTranscription,
        onNotice: vi.fn(),
      }),
      { initialProps: { sttStatus: 'idle' } },
    )
    await act(async () => { result.current.start('system') })
    rerender({ sttStatus: 'connected' })
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(1))
    rerender({ sttStatus: 'stopped' })
    await waitFor(() => expect(audioTrack.stop).toHaveBeenCalledOnce())
    expect(stopTranscription).toHaveBeenCalledOnce()
  })

  it('starts microphone capture only when selected and releases it on stop', async () => {
    const startTranscription = vi.fn(async () => {})
    const stopTranscription = vi.fn(async () => {})
    const sendAudio = vi.fn(async () => true)
    const { result, rerender } = renderHook(({ sttStatus }) => useSystemAudio({
      sttStatus, startTranscription, sendAudio, stopTranscription, onNotice: vi.fn(),
    }), { initialProps: { sttStatus: 'idle' } })
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    await act(async () => { result.current.start('microphone') })
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(navigator.mediaDevices.getDisplayMedia).not.toHaveBeenCalled()
    expect(startTranscription).toHaveBeenCalledOnce()
    rerender({ sttStatus: 'connected' })
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(1))
    act(() => FakeRecorder.instances[0].emit([1, 2]))
    await waitFor(() => expect(sendAudio).toHaveBeenCalledOnce())
    await act(async () => { await result.current.stop() })
    expect(audioTrack.stop).toHaveBeenCalledOnce()
    expect(stopTranscription).toHaveBeenCalledOnce()
  })

  it('reports microphone permission denial without starting transcription', async () => {
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    const startTranscription = vi.fn(async () => {})
    const onNotice = vi.fn()
    const { result } = renderHook(() => useSystemAudio({
      sttStatus: 'idle',
      startTranscription,
      sendAudio: vi.fn(async () => true),
      stopTranscription: vi.fn(async () => {}),
      onNotice,
    }))
    await act(async () => { result.current.start('microphone') })
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('Access to microphone was denied. Check Windows privacy settings and try again.'))
    expect(startTranscription).not.toHaveBeenCalled()
  })
})
