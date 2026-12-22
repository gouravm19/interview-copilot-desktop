import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeepgramStream } from '../../electron/services/deepgramService'
import type { TranscriptEvent } from '../../src/types/ipc'

class FakeSocket {
  readyState = WebSocket.CONNECTING
  bufferedAmount = 0
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  closeListeners: Array<() => void> = []
  send = vi.fn()
  addEventListener(type: string, listener: () => void) {
    if (type === 'close') this.closeListeners.push(listener)
  }
  open() {
    this.readyState = WebSocket.OPEN
    this.onopen?.()
  }
  close() {
    this.readyState = WebSocket.CLOSED
    this.onclose?.()
    this.closeListeners.splice(0).forEach((listener) => listener())
  }
  message(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) })
  }
}

describe('Deepgram stream', () => {
  afterEach(() => vi.useRealTimers())

  it('authenticates in the main process and emits interim and final text', async () => {
    const socket = new FakeSocket()
    const create = vi.fn(() => socket as unknown as WebSocket)
    const events: TranscriptEvent[] = []
    const stream = new DeepgramStream('session', 'secret', (event) => events.push(event), create)
    stream.start()
    expect(create).toHaveBeenCalledWith(
      'wss://api.deepgram.com/v1/listen?model=nova-3&language=en&smart_format=true&interim_results=true&endpointing=850&utterance_end_ms=2000',
      ['token', 'secret'],
    )
    socket.open()
    const audio = new Uint8Array([1, 2]).buffer
    stream.send(audio)
    expect(socket.send).toHaveBeenCalledWith(audio)
    socket.message({ type: 'Results', start: 0, is_final: false, channel: { alternatives: [{ transcript: 'hello' }] } })
    socket.message({
      type: 'Results',
      start: 0,
      is_final: true,
      channel: { alternatives: [{ transcript: 'hello world' }] },
    })
    expect(events).toContainEqual({
      sessionId: 'session',
      type: 'transcript',
      text: 'hello',
      isFinal: false,
      segmentStart: 0,
    })
    expect(events).toContainEqual({
      sessionId: 'session',
      type: 'transcript',
      text: 'hello world',
      isFinal: true,
      segmentStart: 0,
    })
    const stopping = stream.stop()
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'CloseStream' }))
    socket.message({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'last words' }] } })
    socket.close()
    await stopping
    expect(events).toContainEqual({ sessionId: 'session', type: 'transcript', text: 'last words', isFinal: true })
    expect(events.at(-1)).toMatchObject({ status: 'stopped' })
  })

  it('reconnects with exponential backoff and cancels retries when stopped', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []
    const events: TranscriptEvent[] = []
    const stream = new DeepgramStream(
      'id',
      'key',
      (event) => events.push(event),
      () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket as unknown as WebSocket
      },
    )

    stream.start()
    sockets[0].close()
    await vi.advanceTimersByTimeAsync(499)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(2)
    sockets[1].close()
    await vi.advanceTimersByTimeAsync(999)
    expect(sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(3)
    expect(events).toContainEqual(expect.objectContaining({ status: 'reconnecting' }))
    await stream.stop()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(sockets).toHaveLength(3)
  })

  it('uses the multilingual model on initial connection and reconnect', async () => {
    vi.useFakeTimers()
    const sockets: FakeSocket[] = []
    const create = vi.fn((_url: string, _protocols: string[]) => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket as unknown as WebSocket
    })
    const stream = new DeepgramStream('id', 'key', vi.fn(), create, 'multi')
    stream.start()
    sockets[0].close()
    await vi.advanceTimersByTimeAsync(500)
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls.every(([url]) => url.includes('language=multi'))).toBe(true)
    await stream.stop()
  })

  it('sends finalize and reports finalized results and utterance boundaries', async () => {
    const socket = new FakeSocket()
    const events: TranscriptEvent[] = []
    const create = vi.fn((_url: string, _protocols: string[]) => socket as unknown as WebSocket)
    const stream = new DeepgramStream('id', 'key', (event) => events.push(event), create, 'en', {
      endpointingMs: 1000,
      utteranceEndMs: 1500,
    })
    stream.start()
    expect(new URL(create.mock.calls[0][0]).searchParams.get('endpointing')).toBe('1000')
    socket.open()
    stream.finalize()
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'Finalize' }))
    socket.message({
      type: 'Results',
      is_final: true,
      speech_final: true,
      from_finalize: true,
      channel: { alternatives: [{ transcript: 'Final words' }] },
    })
    socket.message({ type: 'UtteranceEnd', last_word_end: 1.5 })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'transcript', text: 'Final words', isFinal: true, speechFinal: true }),
    )
    expect(events).toContainEqual({ sessionId: 'id', type: 'finalize' })
    expect(events).toContainEqual({ sessionId: 'id', type: 'utterance-end', lastWordEnd: 1.5 })
    const stopping = stream.stop()
    socket.close()
    await stopping
  })

  it.each([
    ['multi', 'multi', []],
    ['hi-en', 'multi', ['hi', 'en']],
    ['es', 'es', []],
    ['de', 'de', []],
    ['fr', 'fr', []],
  ] as const)('uses the selected %s language parameters', async (language, expected, hints) => {
    const socket = new FakeSocket()
    const create = vi.fn((_url: string, _protocols: string[]) => socket as unknown as WebSocket)
    const stream = new DeepgramStream('id', 'key', vi.fn(), create, language)
    stream.start()
    const url = new URL(create.mock.calls[0][0])
    expect(url.searchParams.get('language')).toBe(expected)
    expect(url.searchParams.getAll('language_hint')).toEqual(hints)
    expect(url.searchParams.get('endpointing')).toBe('850')
    expect(url.searchParams.get('utterance_end_ms')).toBe('2000')
    await stream.stop()
  })

  it('reports invalid audio and connection backpressure', async () => {
    const socket = new FakeSocket()
    const stream = new DeepgramStream('id', 'key', vi.fn(), () => socket as unknown as WebSocket)
    stream.start()
    expect(stream.send(new ArrayBuffer(1))).toBe(false)
    socket.open()
    expect(() => stream.send(new ArrayBuffer(0))).toThrow('Invalid audio chunk')
    socket.bufferedAmount = 2 * 1024 * 1024 + 1
    expect(() => stream.send(new ArrayBuffer(1))).toThrow('too slow')
    const stopping = stream.stop()
    socket.close()
    await stopping
  })
})
