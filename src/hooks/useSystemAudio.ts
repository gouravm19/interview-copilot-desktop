import { useCallback, useEffect, useRef, useState } from 'react'

interface AudioOptions {
  sttStatus: string
  startTranscription(): Promise<void>
  sendAudio(chunk: ArrayBuffer): Promise<boolean>
  stopTranscription(): Promise<void>
  onNotice(message: string): void
}

export type AudioSource = 'system' | 'microphone'

export function useSystemAudio(options: AudioOptions) {
  const [active, setActive] = useState(false)
  const [pending, setPending] = useState(false)
  const media = useRef<MediaStream | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const uploadQueue = useRef<Promise<void>>(Promise.resolve())
  const mounted = useRef(false)
  const stopping = useRef(false)
  const starting = useRef(false)
  const recorderEpoch = useRef(0)
  const optionsRef = useRef(options)
  optionsRef.current = options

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
      try { await stopRecorder() } catch (error) { failure = error }
      try { await uploadQueue.current } catch (error) { failure = failure ?? error }
      try { await optionsRef.current.stopTranscription() } catch (error) { failure = failure ?? error }
    } finally {
      media.current?.getTracks().forEach((track) => track.stop())
      media.current = null
      recorder.current = null
      stopping.current = false
      if (mounted.current) { setActive(false); setPending(false) }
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
      void stopRecorder().catch((error: unknown) => optionsRef.current.onNotice(error instanceof Error ? error.message : 'Unable to pause audio recording.'))
      if (options.sttStatus === 'error' || options.sttStatus === 'stopped') {
        void stop().catch((error: unknown) => optionsRef.current.onNotice(error instanceof Error ? error.message : 'Unable to stop audio.'))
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
      uploadQueue.current = uploadQueue.current.then(async () => {
        if (optionsRef.current.sttStatus !== 'connected' || recorderEpoch.current !== epoch) return
        const bytes = await blob.arrayBuffer()
        if (optionsRef.current.sttStatus !== 'connected' || recorderEpoch.current !== epoch) return
        if (!await optionsRef.current.sendAudio(bytes)) optionsRef.current.onNotice('Audio was skipped while reconnecting.')
      }).catch((error: unknown) => {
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
    } catch (error) {
      console.error('Unable to start audio recording.', error)
      optionsRef.current.onNotice('Unable to start system audio recording.')
      void stop().catch((stopError: unknown) => console.error('Unable to stop audio capture.', stopError))
    }
  }, [options.sttStatus, stop, stopRecorder])

  const start = useCallback((source: AudioSource) => {
    if (!window.copilotAPI || !navigator.mediaDevices) {
      optionsRef.current.onNotice('Audio capture is only available in the desktop app.')
      return
    }
    if (source === 'system' && !navigator.mediaDevices.getDisplayMedia) {
      optionsRef.current.onNotice('System audio capture is not available on this system.')
      return
    }
    if (source === 'microphone' && !navigator.mediaDevices.getUserMedia) {
      optionsRef.current.onNotice('Microphone capture is not available on this system.')
      return
    }
    if (pending || active || stopping.current || starting.current) return
    starting.current = true
    setPending(true)
    const audio: MediaTrackConstraints & { restrictOwnAudio: boolean } = { restrictOwnAudio: true }
    const capture = source === 'microphone'
      ? navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      : navigator.mediaDevices.getDisplayMedia({ video: true, audio })
    void capture.then(async (stream) => {
      if (!mounted.current) { stream.getTracks().forEach((track) => track.stop()); return }
      stream.getVideoTracks().forEach((track) => track.stop())
      if (!stream.getAudioTracks().some((track) => track.readyState === 'live')) {
        stream.getTracks().forEach((track) => track.stop())
        throw new Error(source === 'microphone' ? 'Microphone audio was not available.' : 'System audio was not available.')
      }
      media.current = stream
      setActive(true)
      stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => {
        void stop().catch((error: unknown) => optionsRef.current.onNotice(error instanceof Error ? error.message : 'Unable to stop audio.'))
      }, { once: true }))
      await optionsRef.current.startTranscription()
    }).catch((error: unknown) => {
      const description = source === 'microphone' ? 'microphone' : 'system audio'
      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')) {
        optionsRef.current.onNotice(`Access to ${description} was denied. Check Windows privacy settings and try again.`)
      } else {
        optionsRef.current.onNotice(error instanceof Error ? `Unable to start ${description}: ${error.message}` : `Unable to start ${description}.`)
      }
      void stop().catch((stopError: unknown) => console.error('Unable to stop audio capture.', stopError))
    }).finally(() => {
      starting.current = false
      if (mounted.current) setPending(false)
    })
  }, [active, pending, stop])

  return { active, pending, start, stop }
}
