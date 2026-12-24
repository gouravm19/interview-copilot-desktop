import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useCopilotStore } from '../store/useCopilotStore'

interface AudioOptions {
  sttStatus: string
  startTranscription(): Promise<void>
  sendAudio(chunk: ArrayBuffer): Promise<boolean>
  stopTranscription(): Promise<void>
  onNotice(message: string): void
}

export type AudioSource = 'system' | 'microphone' | 'combined'

export function useSystemAudio(options: AudioOptions) {
  const [active, setActive] = useState(false)
  const [pending, setPending] = useState(false)
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([])
  const [microphoneId, setMicrophoneId] = useState('')
  const media = useRef<MediaStream | null>(null)
  const inputStreams = useRef<MediaStream[]>([])
  const mixer = useRef<AudioContext | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const uploadQueue = useRef<Promise<void>>(Promise.resolve())
  const mounted = useRef(false)
  const stopping = useRef(false)
  const starting = useRef(false)
  const recorderEpoch = useRef(0)
  const optionsRef = useRef(options)
  useLayoutEffect(() => {
    optionsRef.current = options
  }, [options])

  const stopRecorder = useCallback(async () => {
    const current = recorder.current
    if (!current || current.state === 'inactive') return
    await new Promise<void>((resolve) => {
      current.addEventListener('stop', () => resolve(), { once: true })
      current.stop()
    })
  }, [])

  const stop = useCallback(async () => {
    if (stopping.current) return
    stopping.current = true
    let failure: unknown
    try {
      try {
        await stopRecorder()
      } catch (error) {
        failure = error
      }
      try {
        await uploadQueue.current
      } catch (error) {
        failure = failure ?? error
      }
      try {
        await optionsRef.current.stopTranscription()
      } catch (error) {
        failure = failure ?? error
      }
    } finally {
      const tracks = new Set([
        ...(media.current?.getTracks() ?? []),
        ...inputStreams.current.flatMap((stream) => stream.getTracks()),
      ])
      tracks.forEach((track) => {
        if (track.readyState === 'live') track.stop()
      })
      inputStreams.current = []
      if (mixer.current) {
        void mixer.current.close().catch((error: unknown) => console.error('Unable to close audio mixer.', error))
        mixer.current = null
      }
      media.current = null
      recorder.current = null
      stopping.current = false
      useCopilotStore.getState().setAudioPaused(false)
      if (mounted.current) {
        setActive(false)
        setPending(false)
      }
    }
    if (failure) throw failure
  }, [stopRecorder])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      void stop().catch((error: unknown) => console.error('Unable to stop system audio.', error))
    }
  }, [stop])

  useEffect(() => {
    const stream = media.current
    if (!stream || stopping.current) return
    if (options.sttStatus !== 'connected') {
      recorderEpoch.current++
      void stopRecorder().catch((error: unknown) =>
        optionsRef.current.onNotice(error instanceof Error ? error.message : 'Unable to pause audio recording.'),
      )
      if (options.sttStatus === 'error' || options.sttStatus === 'stopped') {
        void stop().catch((error: unknown) =>
          optionsRef.current.onNotice(error instanceof Error ? error.message : 'Unable to stop audio.'),
        )
      }
      return
    }
    if (recorder.current && recorder.current.state !== 'inactive') return
    if (!MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
      optionsRef.current.onNotice('WebM Opus audio recording is not supported on this system.')
      void stop().catch((error: unknown) => console.error('Unable to stop audio capture.', error))
      return
    }
    let current: MediaRecorder
    try {
      current = new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType: 'audio/webm;codecs=opus' })
    } catch (error) {
      console.error('Unable to initialize audio recording.', error)
      optionsRef.current.onNotice('Unable to initialize system audio recording.')
      void stop().catch((stopError: unknown) => console.error('Unable to stop audio capture.', stopError))
      return
    }
    const epoch = recorderEpoch.current
    recorder.current = current
    current.ondataavailable = (event) => {
      if (!event.data.size || optionsRef.current.sttStatus !== 'connected') return
      const blob = event.data
      uploadQueue.current = uploadQueue.current
        .then(async () => {
          if (optionsRef.current.sttStatus !== 'connected' || recorderEpoch.current !== epoch) return
          const bytes = await blob.arrayBuffer()
          if (optionsRef.current.sttStatus !== 'connected' || recorderEpoch.current !== epoch) return
          if (!(await optionsRef.current.sendAudio(bytes)))
            optionsRef.current.onNotice('Audio was skipped while reconnecting.')
        })
        .catch((error: unknown) => {
          console.error('Unable to send system audio.', error)
          optionsRef.current.onNotice('Unable to send audio to the transcription service.')
          void stop().catch((stopError: unknown) => console.error('Unable to stop audio capture.', stopError))
        })
    }
    current.onerror = () => {
      optionsRef.current.onNotice('System audio recording failed.')
      void stop().catch((error: unknown) => console.error('Unable to stop audio capture.', error))
    }
    current.onstop = () => {
      if (recorder.current === current) recorder.current = null
    }
    try {
      current.start(250)
      if (useCopilotStore.getState().audioPaused) current.pause()
    } catch (error) {
      console.error('Unable to start audio recording.', error)
      optionsRef.current.onNotice('Unable to start system audio recording.')
      void stop().catch((stopError: unknown) => console.error('Unable to stop audio capture.', stopError))
    }
  }, [options.sttStatus, stop, stopRecorder])

  const setPaused = useCallback((paused: boolean) => {
    const current = recorder.current
    try {
      if (current && paused && current.state === 'recording') current.pause()
      if (current && !paused && current.state === 'paused') current.resume()
      useCopilotStore.getState().setAudioPaused(paused)
    } catch (error) {
      optionsRef.current.onNotice(
        error instanceof Error ? `Unable to change audio pause: ${error.message}` : 'Unable to change audio pause.',
      )
    }
  }, [])

  const refreshMicrophones = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      optionsRef.current.onNotice('Microphone device listing is not available on this system.')
      return
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      if (mounted.current)
        setMicrophones(devices.filter((device) => device.kind === 'audioinput' && device.deviceId !== 'default'))
    } catch (error) {
      console.error('Unable to list microphones.', error)
      optionsRef.current.onNotice('Unable to list microphones. Check Windows microphone permissions and try again.')
    }
  }, [])

  const start = useCallback(
    (source: AudioSource) => {
      if (!window.copilotAPI || !navigator.mediaDevices) {
        optionsRef.current.onNotice('Audio capture is only available in the desktop app.')
        return
      }
      if (source !== 'microphone' && !navigator.mediaDevices.getDisplayMedia) {
        optionsRef.current.onNotice('System audio capture is not available on this system.')
        return
      }
      if (source !== 'system' && !navigator.mediaDevices.getUserMedia) {
        optionsRef.current.onNotice('Microphone capture is not available on this system.')
        return
      }
      if (pending || active || stopping.current || starting.current) return
      starting.current = true
      setPending(true)
      const audio: MediaTrackConstraints & { restrictOwnAudio: boolean } = { restrictOwnAudio: true }
      const micConstraints: MediaStreamConstraints = {
        audio: microphoneId ? { deviceId: { exact: microphoneId } } : true,
        video: false,
      }
      let microphoneFailed = false
      const captureMicrophone = () =>
        navigator.mediaDevices.getUserMedia(micConstraints).catch((error: unknown) => {
          microphoneFailed = true
          throw error
        })
      const capture =
        source === 'microphone' ? captureMicrophone() : navigator.mediaDevices.getDisplayMedia({ video: true, audio })
      const microphone = source === 'combined' ? captureMicrophone() : undefined
      let failed = false
      const trackInput = (stream: MediaStream) => {
        if (failed || !mounted.current) stream.getTracks().forEach((track) => track.stop())
        else inputStreams.current.push(stream)
        return stream
      }
      const captured = capture.then(trackInput)
      const mic = microphone?.then(trackInput)
      void (mic ? Promise.all([captured, mic]) : captured.then((stream) => [stream]))
        .then(async (streams) => {
          if (!mounted.current || failed) return
          let stream = streams[0]
          if (source === 'combined') {
            if (streams.some((input) => !input.getAudioTracks().some((track) => track.readyState === 'live'))) {
              throw new Error('Both system audio and microphone audio must be available.')
            }
            const context = new AudioContext()
            mixer.current = context
            const destination = context.createMediaStreamDestination()
            streams.forEach((input) =>
              context.createMediaStreamSource(new MediaStream(input.getAudioTracks())).connect(destination),
            )
            if (context.state !== 'running') await context.resume()
            stream = destination.stream
          }
          if (!mounted.current) {
            stream.getTracks().forEach((track) => track.stop())
            return
          }
          streams.forEach((input) => input.getVideoTracks().forEach((track) => (track.enabled = false)))
          if (!stream.getAudioTracks().some((track) => track.readyState === 'live')) {
            stream.getTracks().forEach((track) => track.stop())
            throw new Error(
              source === 'microphone' ? 'Microphone audio was not available.' : 'System audio was not available.',
            )
          }
          media.current = stream
          setActive(true)
          streams
            .flatMap((input) => input.getAudioTracks())
            .forEach((track) =>
              track.addEventListener(
                'ended',
                () => {
                  if (stopping.current) return
                  optionsRef.current.onNotice(
                    'Audio input stopped. Check your Windows audio devices and restart capture.',
                  )
                  void stop().catch((error: unknown) =>
                    optionsRef.current.onNotice(error instanceof Error ? error.message : 'Unable to stop audio.'),
                  )
                },
                { once: true },
              ),
            )
          await optionsRef.current.startTranscription()
        })
        .catch((error: unknown) => {
          failed = true
          const description =
            source === 'microphone'
              ? 'microphone'
              : source === 'combined'
                ? 'system audio and microphone'
                : 'system audio'
          if (
            error instanceof DOMException &&
            (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')
          ) {
            optionsRef.current.onNotice(
              `Access to ${description} was denied. Check Windows privacy settings and try again.`,
            )
          } else if (
            error instanceof DOMException &&
            (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') &&
            microphoneFailed &&
            microphoneId
          ) {
            optionsRef.current.onNotice(
              'The selected microphone is unavailable. Reconnect it, refresh microphones, and select it again.',
            )
          } else {
            optionsRef.current.onNotice(
              error instanceof Error
                ? `Unable to start ${description}: ${error.message}`
                : `Unable to start ${description}.`,
            )
          }
          void stop().catch((stopError: unknown) => console.error('Unable to stop audio capture.', stopError))
        })
        .finally(() => {
          starting.current = false
          if (mounted.current) setPending(false)
        })
    },
    [active, microphoneId, pending, stop],
  )

  return { active, pending, start, stop, setPaused, microphones, microphoneId, setMicrophoneId, refreshMicrophones }
}
