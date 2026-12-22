import type { SpeechTiming, TranscriptionLanguage, TranscriptEvent } from '../../src/types/ipc'

function deepgramUrl(language: TranscriptionLanguage, timing: SpeechTiming): string {
  const params = new URLSearchParams({
    model: 'nova-3',
    language: language === 'hi-en' ? 'multi' : language,
    smart_format: 'true',
    interim_results: 'true',
    endpointing: String(timing.endpointingMs),
    utterance_end_ms: String(timing.utteranceEndMs),
  })
  if (language === 'hi-en') {
    params.append('language_hint', 'hi')
    params.append('language_hint', 'en')
  }
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`
}
const MAX_RETRIES = 6

export class DeepgramStream {
  private socket: WebSocket | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private keepAliveTimer: ReturnType<typeof setInterval> | undefined
  private connectTimer: ReturnType<typeof setTimeout> | undefined
  private retries = 0
  private stopping = false
  private readonly sessionId: string
  private readonly key: string
  private readonly emit: (event: TranscriptEvent) => void
  private readonly createSocket: (url: string, protocols: string[]) => WebSocket
  private readonly language: TranscriptionLanguage
  private readonly timing: SpeechTiming

  constructor(
    sessionId: string,
    key: string,
    emit: (event: TranscriptEvent) => void,
    createSocket: (url: string, protocols: string[]) => WebSocket = (url, protocols) => new WebSocket(url, protocols),
    language: TranscriptionLanguage = 'en',
    timing: SpeechTiming = { endpointingMs: 850, utteranceEndMs: 2000 },
  ) {
    this.sessionId = sessionId
    this.key = key
    this.emit = emit
    this.createSocket = createSocket
    this.language = language
    this.timing = timing
  }

  start(): void {
    this.emit({ sessionId: this.sessionId, type: 'status', status: 'connecting' })
    this.connect()
  }

  private connect(): void {
    if (this.stopping) return
    let socket: WebSocket
    try {
      socket = this.createSocket(deepgramUrl(this.language, this.timing), ['token', this.key])
    } catch {
      console.error('Unable to initialize Deepgram connection.')
      this.fail('Unable to initialize the transcription connection.')
      return
    }
    this.socket = socket
    this.connectTimer = setTimeout(() => {
      if (socket.readyState !== WebSocket.CONNECTING) return
      try {
        socket.close()
      } catch (error) {
        console.error('Unable to close a timed-out transcription connection.', error)
        this.fail('The transcription connection timed out.')
      }
    }, 10_000)
    socket.onopen = () => {
      clearTimeout(this.connectTimer)
      if (this.stopping || this.socket !== socket) return
      this.emit({ sessionId: this.sessionId, type: 'status', status: 'connected' })
      this.keepAliveTimer = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return
        try {
          socket.send(JSON.stringify({ type: 'KeepAlive' }))
        } catch (error) {
          console.error('Unable to keep transcription connection alive.', error)
          try {
            socket.close()
          } catch (closeError) {
            console.error('Unable to close transcription connection.', closeError)
            this.fail('The transcription connection failed.')
          }
        }
      }, 5000)
    }
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== 'string') return
      try {
        const message: unknown = JSON.parse(event.data)
        if (!message || typeof message !== 'object') return
        const result = message as {
          type?: unknown
          is_final?: unknown
          speech_final?: unknown
          from_finalize?: unknown
          last_word_end?: unknown
          start?: unknown
          channel?: { alternatives?: { transcript?: unknown }[] }
        }
        const text = result.channel?.alternatives?.[0]?.transcript
        if (result.type === 'Results' && typeof text === 'string' && text.trim()) {
          this.retries = 0
          const transcript: Extract<TranscriptEvent, { type: 'transcript' }> = {
            sessionId: this.sessionId,
            type: 'transcript',
            text: text.trim(),
            isFinal: result.is_final === true,
          }
          if (typeof result.start === 'number' && Number.isFinite(result.start) && result.start >= 0)
            transcript.segmentStart = result.start
          if (result.speech_final === true) transcript.speechFinal = true
          this.emit(transcript)
        }
        if (result.type === 'UtteranceEnd' && typeof result.last_word_end === 'number' && result.last_word_end >= 0)
          this.emit({ sessionId: this.sessionId, type: 'utterance-end', lastWordEnd: result.last_word_end })
        if (result.type === 'Results' && result.from_finalize === true)
          this.emit({ sessionId: this.sessionId, type: 'finalize' })
      } catch (error) {
        console.error('Invalid transcription response.', error)
        this.emit({
          sessionId: this.sessionId,
          type: 'status',
          status: 'error',
          message: 'Invalid transcription response.',
        })
        void this.stop()
      }
    }
    socket.onerror = () => {
      console.error('Deepgram connection error.')
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      clearTimeout(this.connectTimer)
      this.socket = undefined
      this.clearKeepAlive()
      if (this.stopping) return
      if (this.retries >= MAX_RETRIES) {
        this.fail('Deepgram connection failed after retries. Check the API key and network.')
        return
      }
      const delay = Math.min(500 * 2 ** this.retries++, 10_000)
      this.emit({
        sessionId: this.sessionId,
        type: 'status',
        status: 'reconnecting',
        message: 'Audio during reconnection is not transcribed.',
      })
      this.retryTimer = setTimeout(() => this.connect(), delay)
    }
  }

  send(chunk: ArrayBuffer): boolean {
    if (chunk.byteLength === 0 || chunk.byteLength > 2 * 1024 * 1024) throw new Error('Invalid audio chunk size.')
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.stopping) {
      return false
    }
    if (this.socket.bufferedAmount > 2 * 1024 * 1024)
      throw new Error('Transcription is too slow to keep up with audio.')
    this.socket.send(chunk)
    return true
  }

  finalize(): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.stopping)
      throw new Error('Transcription is not connected.')
    this.socket.send(JSON.stringify({ type: 'Finalize' }))
  }

  async stop(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    clearTimeout(this.retryTimer)
    clearTimeout(this.connectTimer)
    this.clearKeepAlive()
    const socket = this.socket
    if (socket && socket.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          socket.close()
          resolve()
        }, 1500)
        socket.addEventListener(
          'close',
          () => {
            clearTimeout(timeout)
            resolve()
          },
          { once: true },
        )
        try {
          socket.send(JSON.stringify({ type: 'CloseStream' }))
        } catch (error) {
          console.error('Unable to close transcription stream cleanly.', error)
          clearTimeout(timeout)
          socket.close()
          resolve()
        }
      })
    } else if (socket && socket.readyState === WebSocket.CONNECTING) {
      socket.close()
    }
    this.socket = undefined
    this.emit({ sessionId: this.sessionId, type: 'status', status: 'stopped' })
  }

  private clearKeepAlive(): void {
    clearInterval(this.keepAliveTimer)
    this.keepAliveTimer = undefined
  }

  private fail(message: string): void {
    this.stopping = true
    this.clearKeepAlive()
    this.emit({ sessionId: this.sessionId, type: 'status', status: 'error', message })
  }
}
