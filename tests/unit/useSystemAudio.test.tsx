// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSystemAudio } from '../../src/hooks/useSystemAudio'
import { useCopilotStore } from '../../src/store/useCopilotStore'

class FakeTrack {
  readyState = 'live'
  enabled = true
  stop = vi.fn(() => {
    this.readyState = 'ended'
  })
  addEventListener = vi.fn()
}

class FakeMediaStream {
  constructor(private tracks: FakeTrack[]) {}
  getAudioTracks() {
    return this.tracks.filter((track) => track !== videoTrack)
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track === videoTrack)
  }
  getTracks() {
    return this.tracks
  }
}

class FakeRecorder {
  static instances: FakeRecorder[] = []
  static isTypeSupported = vi.fn(() => true)
  state = 'inactive'
  ondataavailable: ((event: { data: { size: number; arrayBuffer(): Promise<ArrayBuffer> } }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  listeners: Array<() => void> = []
  start = vi.fn((_timeslice: number) => {
    this.state = 'recording'
  })
  pause = vi.fn(() => {
    this.state = 'paused'
  })
  resume = vi.fn(() => {
    this.state = 'recording'
  })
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
  constructor() {
    FakeRecorder.instances.push(this)
  }
}

let audioTrack: FakeTrack
let videoTrack: FakeTrack

describe('system audio hook', () => {
  beforeEach(() => {
    useCopilotStore.setState({ audioPaused: false })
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

  it('disables video, sends audio in order, and restarts the recorder on reconnect', async () => {
    const startTranscription = vi.fn(async () => {})
    const sendAudio = vi.fn(async () => true)
    const stopTranscription = vi.fn(async () => {})
    const onNotice = vi.fn()
    const { result, rerender } = renderHook(
      ({ sttStatus }) => useSystemAudio({ sttStatus, startTranscription, sendAudio, stopTranscription, onNotice }),
      { initialProps: { sttStatus: 'idle' } },
    )
    await act(async () => {
      result.current.start('system')
    })
    await waitFor(() => expect(startTranscription).toHaveBeenCalledOnce())
    expect(videoTrack.enabled).toBe(false)
    expect(videoTrack.stop).not.toHaveBeenCalled()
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
    await act(async () => {
      await result.current.stop()
    })
    expect(stopTranscription).toHaveBeenCalledOnce()
    expect(audioTrack.stop).toHaveBeenCalledOnce()
    expect(videoTrack.stop).toHaveBeenCalledOnce()
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('pauses and resumes recording without closing the audio session', async () => {
    const stopTranscription = vi.fn(async () => {})
    const { result, rerender } = renderHook(
      ({ sttStatus }) =>
        useSystemAudio({
          sttStatus,
          startTranscription: vi.fn(async () => {}),
          sendAudio: vi.fn(async () => true),
          stopTranscription,
          onNotice: vi.fn(),
        }),
      { initialProps: { sttStatus: 'idle' } },
    )
    await act(async () => {
      result.current.start('system')
    })
    rerender({ sttStatus: 'connected' })
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(1))
    act(() => result.current.setPaused(true))
    expect(FakeRecorder.instances[0].pause).toHaveBeenCalledOnce()
    expect(useCopilotStore.getState().audioPaused).toBe(true)
    act(() => result.current.setPaused(false))
    expect(FakeRecorder.instances[0].resume).toHaveBeenCalledOnce()
    expect(stopTranscription).not.toHaveBeenCalled()
  })

  it('releases audio when the transcription session stops unexpectedly', async () => {
    const stopTranscription = vi.fn(async () => {})
    const { result, rerender } = renderHook(
      ({ sttStatus }) =>
        useSystemAudio({
          sttStatus,
          startTranscription: vi.fn(async () => {}),
          sendAudio: vi.fn(async () => true),
          stopTranscription,
          onNotice: vi.fn(),
        }),
      { initialProps: { sttStatus: 'idle' } },
    )
    await act(async () => {
      result.current.start('system')
    })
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
    const { result, rerender } = renderHook(
      ({ sttStatus }) =>
        useSystemAudio({
          sttStatus,
          startTranscription,
          sendAudio,
          stopTranscription,
          onNotice: vi.fn(),
        }),
      { initialProps: { sttStatus: 'idle' } },
    )
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
    await act(async () => {
      result.current.start('microphone')
    })
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(navigator.mediaDevices.getDisplayMedia).not.toHaveBeenCalled()
    expect(startTranscription).toHaveBeenCalledOnce()
    rerender({ sttStatus: 'connected' })
    await waitFor(() => expect(FakeRecorder.instances).toHaveLength(1))
    act(() => FakeRecorder.instances[0].emit([1, 2]))
    await waitFor(() => expect(sendAudio).toHaveBeenCalledOnce())
    await act(async () => {
      await result.current.stop()
    })
    expect(audioTrack.stop).toHaveBeenCalledOnce()
    expect(stopTranscription).toHaveBeenCalledOnce()
  })

  it.each(['microphone', 'combined'] as const)(
    'uses the explicitly selected headset for %s without opening the microphone when listing devices',
    async (source) => {
      const micTrack = new FakeTrack()
      const mixedTrack = new FakeTrack()
      const enumerateDevices = vi.fn(async () => [
        { kind: 'audioinput', deviceId: 'default', label: 'Default' },
        { kind: 'audioinput', deviceId: 'headset', label: 'Bluetooth headset' },
        { kind: 'audiooutput', deviceId: 'speaker', label: 'Speakers' },
      ])
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: enumerateDevices, configurable: true })
      vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValue(
        new FakeMediaStream([micTrack]) as unknown as MediaStream,
      )
      class FakeAudioContext {
        state = 'running'
        close = vi.fn(async () => {})
        createMediaStreamDestination() {
          return { stream: new FakeMediaStream([mixedTrack]) }
        }
        createMediaStreamSource() {
          return { connect: vi.fn() }
        }
      }
      vi.stubGlobal('AudioContext', FakeAudioContext)
      const { result } = renderHook(() =>
        useSystemAudio({
          sttStatus: 'idle',
          startTranscription: vi.fn(async () => {}),
          sendAudio: vi.fn(async () => true),
          stopTranscription: vi.fn(async () => {}),
          onNotice: vi.fn(),
        }),
      )
      await act(async () => result.current.refreshMicrophones())
      expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled()
      expect(result.current.microphones.map((item) => item.deviceId)).toEqual(['headset'])
      act(() => result.current.setMicrophoneId('headset'))
      await act(async () => result.current.start(source))
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
        audio: { deviceId: { exact: 'headset' } },
        video: false,
      })
      await act(async () => result.current.stop())
    },
  )

  it('mixes explicitly selected system audio and microphone and releases both', async () => {
    const micTrack = new FakeTrack()
    const mixedTrack = new FakeTrack()
    const connect = vi.fn()
    const close = vi.fn(async () => {})
    class FakeAudioContext {
      state = 'running'
      close = close
      createMediaStreamDestination() {
        return { stream: new FakeMediaStream([mixedTrack]) }
      }
      createMediaStreamSource() {
        return { connect }
      }
    }
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce(
      new FakeMediaStream([micTrack]) as unknown as MediaStream,
    )
    const startTranscription = vi.fn(async () => {})
    const { result } = renderHook(() =>
      useSystemAudio({
        sttStatus: 'idle',
        startTranscription,
        sendAudio: vi.fn(async () => true),
        stopTranscription: vi.fn(async () => {}),
        onNotice: vi.fn(),
      }),
    )
    await act(async () => {
      result.current.start('combined')
    })
    await waitFor(() => expect(startTranscription).toHaveBeenCalledOnce())
    expect(connect).toHaveBeenCalledTimes(2)
    await act(async () => {
      await result.current.stop()
    })
    expect(audioTrack.stop).toHaveBeenCalledOnce()
    expect(micTrack.stop).toHaveBeenCalledOnce()
    expect(mixedTrack.stop).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('reports microphone permission denial without starting transcription', async () => {
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    const startTranscription = vi.fn(async () => {})
    const onNotice = vi.fn()
    const { result } = renderHook(() =>
      useSystemAudio({
        sttStatus: 'idle',
        startTranscription,
        sendAudio: vi.fn(async () => true),
        stopTranscription: vi.fn(async () => {}),
        onNotice,
      }),
    )
    await act(async () => {
      result.current.start('microphone')
    })
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith(
        'Access to microphone was denied. Check Windows privacy settings and try again.',
      ),
    )
    expect(startTranscription).not.toHaveBeenCalled()
  })

  it.each(['microphone', 'combined'] as const)(
    'reports an unavailable selected microphone and cleans up %s capture',
    async (source) => {
      vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(
        new DOMException('Device unavailable', 'NotFoundError'),
      )
      const startTranscription = vi.fn(async () => {})
      const onNotice = vi.fn()
      const { result } = renderHook(() =>
        useSystemAudio({
          sttStatus: 'idle',
          startTranscription,
          sendAudio: vi.fn(async () => true),
          stopTranscription: vi.fn(async () => {}),
          onNotice,
        }),
      )
      act(() => result.current.setMicrophoneId('disconnected-headset'))
      await act(async () => result.current.start(source))
      expect(onNotice).toHaveBeenCalledWith(
        'The selected microphone is unavailable. Reconnect it, refresh microphones, and select it again.',
      )
      expect(startTranscription).not.toHaveBeenCalled()
      if (source === 'combined') {
        expect(audioTrack.stop).toHaveBeenCalledOnce()
        expect(videoTrack.stop).toHaveBeenCalledOnce()
      }
    },
  )
})
