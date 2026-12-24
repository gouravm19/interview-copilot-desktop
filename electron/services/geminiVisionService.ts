import { ApiError, GoogleGenAI, ThinkingLevel } from '@google/genai'

export interface GeminiRequest {
  apiKey: string
  system: string
  question: string
  imageDataUrl?: string
  deep?: boolean
  model?: string
  fallbackModel?: string
  fastFailOverload?: boolean
  firstTextTimeoutMs?: number
  maxOutputTokens?: number
  onOutputLimit?: () => void
  onModelAttempt?: (event: GeminiModelAttempt) => void
  signal: AbortSignal
}

export interface GeminiModelAttempt {
  event: 'start' | 'first-text' | 'failure'
  model: string
  attempt: number
  elapsedMs: number
  status?: number
  errorCode?: string
  reason?: string
}

export class GeminiModelTimeoutError extends Error {}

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
  let attempt = 0
  let switchReason: string | undefined

  for (let index = 0; index < models.length; index++) {
    let emitted = false
    let started = Date.now()
    let model = models[index]
    attempt++
    request.onModelAttempt?.({ event: 'start', model, attempt, elapsedMs: 0, reason: switchReason })
    const reportFailure = (error: unknown) => {
      const status = error instanceof ApiError ? error.status : undefined
      request.onModelAttempt?.({
        event: 'failure',
        model,
        attempt,
        elapsedMs: Date.now() - started,
        status,
        errorCode:
          error instanceof GeminiModelTimeoutError
            ? 'TIMEOUT'
            : error instanceof ApiError
              ? `HTTP_${error.status}`
              : error instanceof Error && error.name === 'AbortError'
                ? 'ABORTED'
                : 'PROVIDER_ERROR',
        reason:
          status !== undefined
            ? `HTTP ${status}`
            : error instanceof GeminiModelTimeoutError
              ? 'Model request timed out'
              : error instanceof Error && error.name === 'AbortError'
                ? 'Request cancelled'
                : error instanceof Error && error.message === 'Incomplete JSON segment at the end'
                  ? request.imageDataUrl
                    ? 'Incomplete screenshot stream'
                    : 'Incomplete response stream'
                  : 'Provider request failed',
      })
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    request.signal.addEventListener('abort', abort, { once: true })
    if (request.signal.aborted) controller.abort()
    try {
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
            maxOutputTokens: request.maxOutputTokens ?? 2500,
            thinkingConfig,
            abortSignal: controller.signal,
          },
        })
        let outputLimited = false
        for await (const chunk of stream) {
          if (controller.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
          if (chunk.candidates?.[0]?.finishReason === 'MAX_TOKENS') outputLimited = true
          if (chunk.text) yield chunk.text
        }
        if (outputLimited) request.onOutputLimit?.()
      }
      const iterator = streamModel()
      const first = await waitForResponse(
        iterator.next(),
        request.signal,
        controller,
        index === 0 ? (request.firstTextTimeoutMs ?? (request.fastFailOverload ? 15_000 : 12_000)) : 15_000,
        new GeminiModelTimeoutError('Gemini model timed out before producing text.'),
      )
      if (first.done) throw new Error('Gemini returned no text.')
      emitted = true
      request.onModelAttempt?.({ event: 'first-text', model, attempt, elapsedMs: Date.now() - started })
      yield first.value
      for await (const text of iterator) yield text
      return
    } catch (error) {
      reportFailure(error)
      if (request.signal.aborted) throw error
      if (request.imageDataUrl && error instanceof Error && error.message === 'Incomplete JSON segment at the end') {
        console.warn('Gemini screenshot stream was incomplete; retrying without streaming.')
        let recoveryReason = 'Incomplete screenshot stream; retrying without streaming'
        for (let retryIndex = index; retryIndex < models.length; retryIndex++) {
          model = models[retryIndex]
          attempt++
          started = Date.now()
          request.onModelAttempt?.({ event: 'start', model, attempt, elapsedMs: 0, reason: recoveryReason })
          try {
            const response = await waitForResponse(
              client.models.generateContent({
                model,
                contents,
                config: {
                  systemInstruction: request.system,
                  maxOutputTokens: request.maxOutputTokens ?? 2500,
                  thinkingConfig: {
                    thinkingLevel: model === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
                  },
                  abortSignal: controller.signal,
                },
              }),
              request.signal,
              controller,
              30_000,
              new GeminiModelTimeoutError('Gemini screenshot retry did not finish within 30 seconds.'),
            )
            if (request.signal.aborted) throw new DOMException('Request cancelled.', 'AbortError')
            const text = response.text
            if (!text) throw new Error('Gemini screenshot retry returned no text.')
            const finishReason = response.candidates?.[0]?.finishReason
            if (finishReason === 'MAX_TOKENS') {
              request.onOutputLimit?.()
              if (!emitted) yield { replacement: text }
              return
            }
            if (finishReason !== 'STOP')
              throw new Error(`Gemini screenshot retry did not finish normally (${finishReason || 'unknown reason'}).`)
            request.onModelAttempt?.({ event: 'first-text', model, attempt, elapsedMs: Date.now() - started })
            yield { replacement: text }
            return
          } catch (retryError) {
            reportFailure(retryError)
            if (request.signal.aborted) throw retryError
            const status = retryError instanceof ApiError ? retryError.status : undefined
            if (
              retryIndex < models.length - 1 &&
              status !== undefined &&
              (status === 404 || status === 429 || (status >= 500 && status <= 599))
            ) {
              recoveryReason = `Previous screenshot retry HTTP ${status}; trying another model without streaming`
              continue
            }
            throw retryError
          }
        }
      }
      if (emitted) throw error
      const status = error instanceof ApiError ? error.status : undefined
      console.warn('Gemini model request failed:', {
        model: models[index],
        elapsedMs: Date.now() - started,
        status,
        errorCode: error instanceof GeminiModelTimeoutError ? 'TIMEOUT' : status,
        message:
          error instanceof GeminiModelTimeoutError
            ? error.message
            : status
              ? `HTTP ${status}`
              : 'Provider request failed.',
      })
      if (
        request.fastFailOverload &&
        (error instanceof GeminiModelTimeoutError ||
          (status !== undefined && (status === 429 || (status >= 500 && status <= 599))))
      )
        throw error
      if (
        index < models.length - 1 &&
        (error instanceof GeminiModelTimeoutError ||
          (status !== undefined && (status === 404 || status === 429 || status >= 500)))
      ) {
        switchReason =
          error instanceof GeminiModelTimeoutError
            ? 'Previous Gemini model timed out'
            : `Previous Gemini model HTTP ${status}`
        continue
      }
      if (!request.imageDataUrl && status === 503 && !retriedOverload) {
        retriedOverload = true
        await waitForRetry(request.signal)
        switchReason = 'Retrying Gemini after HTTP 503'
        index--
        continue
      }
      if (status === 400) throw new Error('Gemini rejected the request (HTTP 400). Check model settings.')
      if (status === 401 || status === 403)
        throw new Error(`Gemini access denied (HTTP ${status}). Check your API key and model access.`)
      if (error instanceof GeminiModelTimeoutError)
        throw new GeminiModelTimeoutError(
          'Gemini models timed out before returning text. Wait and retry, or use Fast or Smart for text.',
        )
      throw error
    } finally {
      controller.abort()
      request.signal.removeEventListener('abort', abort)
    }
  }
}
