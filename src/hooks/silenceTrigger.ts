import { MAX_QUESTION_CHARS } from '../types/limits'

export interface QuestionTriggerMetadata {
  continuationOf?: string
  manual?: boolean
}

interface Options {
  getDelayMs?: () => number
  autoEnabled?: () => boolean
  allowContinuation?: () => boolean
  onOverflow?: () => void
}

function unfinished(text: string): boolean {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? []
  return (
    words.length < 4 ||
    /\b(?:and|but|or|so|because|with|like|for|of|uh|um)\s*[.,!?]*$/i.test(text) ||
    (/^(?:let['’]?s say|in your project|for example)\b/i.test(text) && !text.includes('?'))
  )
}

function clearlyContinues(text: string, previous: string): boolean {
  const beginsWithLink = /^(?:and|but|or|so|because|with|like|for)\b/i.test(text)
  const beginsNewQuestion =
    /^(?:and|but|or|so)\s+(?:what|how|why|when|where|who|which|can|could|would|do|is|are)\b/i.test(text)
  return beginsWithLink && (!beginsNewQuestion || unfinished(previous) || !/[.!?]\s*$/.test(previous))
}

export function createSilenceTrigger(
  onQuestion: (question: string, metadata?: QuestionTriggerMetadata) => boolean | void,
  options: Options = {},
) {
  let segments: Array<{ text: string; start?: number }> = []
  let interimPending = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let continuationOf: string | undefined
  let continuationCandidate = false
  let warnedOverflow = false
  let lastSubmitted:
    { text: string; at: number; lastSegment?: { text: string; start?: number }; retried: boolean } | undefined

  const cancelTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const text = () =>
    segments
      .map((segment) => segment.text)
      .join(' ')
      .trim()
  const clear = () => {
    cancelTimer()
    segments = []
    interimPending = false
    continuationOf = undefined
    continuationCandidate = false
    warnedOverflow = false
    lastSubmitted = undefined
  }
  const flush = (manual = false): boolean => {
    const question = text()
    if (!question || interimPending) return false
    if (question.length > MAX_QUESTION_CHARS) {
      if (!warnedOverflow) options.onOverflow?.()
      warnedOverflow = true
      return false
    }
    cancelTimer()
    const lastSegment = segments.at(-1)
    const previous = continuationOf
    segments = []
    continuationOf = undefined
    continuationCandidate = false
    warnedOverflow = false
    const metadata: QuestionTriggerMetadata = {
      ...(previous ? { continuationOf: previous } : {}),
      ...(manual ? { manual: true } : {}),
    }
    const accepted = Object.keys(metadata).length ? onQuestion(question, metadata) : onQuestion(question)
    if (accepted !== false) lastSubmitted = { text: question, at: Date.now(), lastSegment, retried: Boolean(previous) }
    return accepted !== false
  }
  const schedule = () => {
    cancelTimer()
    const question = text()
    if (!question || interimPending || options.autoEnabled?.() === false) return
    const delay = (options.getDelayMs?.() ?? 2000) + (unfinished(question) ? 1000 : 0)
    timer = setTimeout(() => {
      timer = undefined
      flush()
    }, delay)
  }
  const onTranscript = (value: string, isFinal: boolean, start?: number) => {
    const current = value.trim()
    if (!current) return
    cancelTimer()
    if (
      options.allowContinuation?.() &&
      !segments.length &&
      lastSubmitted &&
      !lastSubmitted.retried &&
      Date.now() - lastSubmitted.at <= 2500
    )
      continuationCandidate = true
    if (!isFinal) {
      interimPending = true
      return
    }
    interimPending = false
    if (!segments.length && continuationCandidate && lastSubmitted && !lastSubmitted.retried) {
      const previous = lastSubmitted
      const sameSegment =
        start !== undefined &&
        previous.lastSegment?.start === start &&
        current.toLowerCase().startsWith(previous.lastSegment.text.toLowerCase()) &&
        current.length > previous.lastSegment.text.length
      if (sameSegment || clearlyContinues(current, previous.text)) {
        const prefix =
          sameSegment && previous.lastSegment
            ? previous.text.slice(0, -previous.lastSegment.text.length).trim()
            : previous.text
        if (prefix) segments.push({ text: prefix })
        continuationOf = previous.text
        previous.retried = true
      }
    }
    continuationCandidate = false
    const existing = start === undefined ? -1 : segments.findIndex((segment) => segment.start === start)
    if (existing >= 0) segments[existing] = { text: current, start }
    else if (segments.at(-1)?.text !== current) segments.push({ text: current, start })
    if (text().length > MAX_QUESTION_CHARS && !warnedOverflow) {
      warnedOverflow = true
      options.onOverflow?.()
    }
    schedule()
  }
  return {
    onTranscript,
    clear,
    flush,
    cancelTimer,
    refresh: schedule,
    onUtteranceEnd: () => {
      if (!timer) schedule()
    },
    hasPending: () => Boolean(text()) || interimPending,
    hasInterim: () => interimPending,
  }
}
