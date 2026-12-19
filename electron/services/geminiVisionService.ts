import { ApiError, GoogleGenAI, ThinkingLevel } from '@google/genai'

export interface GeminiRequest {
  apiKey: string
  system: string
  question: string
  imageDataUrl?: string
  deep?: boolean
  model?: string
  fallbackModel?: string
  signal: AbortSignal
}

class FirstTextTimeout extends Error {}

export type GeminiChunk = string | { replacement: string }

function waitForResponse<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  controller: AbortController,
  timeoutMs: number,
  timeoutError: Error,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      cleanup()
      reject(new DOMException('Request cancelled.', 'AbortError'))
      controller.abort()
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(timeoutError)
      controller.abort()
    }, timeoutMs)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    promise.then(
      (value) => {
        cleanup()
        resolve(value)
      },
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

function waitForRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 1000)
    const abort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(new DOMException('Request cancelled.', 'AbortError'))
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

export async function* streamGemini(request: GeminiRequest): AsyncGenerator<GeminiChunk> {
  const client = new GoogleGenAI({ apiKey: request.apiKey })
  const image = request.imageDataUrl?.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/)
  if (request.imageDataUrl && !image) throw new Error('Screenshot must be a PNG or JPEG data URL.')
  const contents = image
    ? [{ inlineData: { mimeType: `image/${image[1]}`, data: image[2] } }, { text: request.question }]
    : request.question
  const models = request.imageDataUrl
    ? request.deep
      ? ['gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
      : ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash']
    : [request.model || 'gemini-3.8-flash', request.fallbackModel || 'gemini-3.5-flash-lite']
  let retriedOverload = false

  for (let index = 0; index < models.length; index++) {
    let emitted = false
    const started = Date.now()
    const controller = new AbortController()
    const abort = () => controller.abort()
    request.signal.addEventListener('abort', abort, { once: true })
    if (request.signal.aborted) controller.abort()
    try {
      const model = models[index]
      const thinkingConfig =
        request.imageDataUrl || model === 'gemini-3.6-flash' || model === 'gemini-4-hydrogen'
          ? { thinkingLevel: model === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW }
          : undefined
      const streamModel = async function* (): AsyncGenerator<string> {
        const stream = await client.models.generateContentStream({
          model,
          contents,
          config: {
            systemInstruction: request.system,
            maxOutputTokens: 2500,
            thinkingConfig,
            abortSignal: controller.signal,
          },
        })
        for await (const chunk of stream) {
          if (controller.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
          if (chunk.text) yield chunk.text
        }
      }
      const iterator = streamModel()
      const first = request.imageDataUrl
        ? await waitForResponse(
            iterator.next(),
            request.signal,
            controller,
            index === 0 ? 12000 : 15000,
            new FirstTextTimeout('Gemini screenshot model timed out before producing text.'),
          )
        : await iterator.next()
      if (first.done) throw new Error('Gemini returned no text.')
      emitted = true
      yield first.value
      for await (const text of iterator) yield text
      return
    } catch (error) {
      if (request.signal.aborted) throw error
      if (request.imageDataUrl && error instanceof Error && error.message === 'Incomplete JSON segment at the end') {
        console.warn('Gemini screenshot stream was incomplete; retrying once without streaming.')
        const response = await waitForResponse(
          client.models.generateContent({
            model: models[index],
            contents,
            config: {
              systemInstruction: request.system,
              maxOutputTokens: 2500,
              thinkingConfig: {
                thinkingLevel: models[index] === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
              },
              abortSignal: controller.signal,
            },
          }),
          request.signal,
          controller,
          30_000,
          new Error('Gemini screenshot retry did not finish within 30 seconds.'),
        )
        if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
        const text = response.text
        if (!text) throw new Error('Gemini screenshot retry returned no text.')
        const finishReason = response.candidates?.[0]?.finishReason
        if (finishReason !== 'STOP')
          throw new Error(`Gemini screenshot retry did not finish normally (${finishReason || 'unknown reason'}).`)
        yield { replacement: text }
        return
      }
      if (emitted) throw error
      const status = error instanceof ApiError ? error.status : undefined
      console.warn('Gemini model request failed:', {
        model: models[index],
        elapsedMs: Date.now() - started,
        status,
        errorCode: error instanceof FirstTextTimeout ? 'TIMEOUT' : status,
        message:
          error instanceof FirstTextTimeout ? error.message : status ? `HTTP ${status}` : 'Provider request failed.',
      })
      if (
        index < models.length - 1 &&
        (error instanceof FirstTextTimeout ||
          (status !== undefined && (status === 404 || status === 429 || status >= 500)))
      )
        continue
      if (!request.imageDataUrl && status === 503 && !retriedOverload) {
        retriedOverload = true
        await waitForRetry(request.signal)
        index--
        continue
      }
      if (status === 400) throw new Error('Gemini rejected the request (HTTP 400). Check model settings.')
      if (status === 401 || status === 403)
        throw new Error(`Gemini access denied (HTTP ${status}). Check your API key and model access.`)
      throw error
    } finally {
      controller.abort()
      request.signal.removeEventListener('abort', abort)
    }
  }
}
