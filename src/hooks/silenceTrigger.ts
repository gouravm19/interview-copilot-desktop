import { MAX_QUESTION_CHARS } from '../types/limits'

export interface QuestionTriggerMetadata {
  continuationOf?: string
  manual?: boolean
  provisional?: boolean
}

interface Options {
  getDelayMs?: () => number
  autoEnabled?: () => boolean
  allowContinuation?: () => boolean
  onOverflow?: () => void
  onInterimUsed?: () => void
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
  let interim: { text: string; start?: number } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let continuationOf: string | undefined
  let continuationCandidate = false
  let warnedOverflow = false
  let rejectedQuestion: string | undefined
  let lastSubmitted:
    { text: string; at: number; lastSegment?: { text: string; start?: number }; retried: boolean } | undefined
  let lastProvisional:
    { segment: { text: string; start?: number }; question: string; prefix: string; at: number } | undefined

  const cancelTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const text = (includeInterim = false) => {
    const parts = [...segments]
    if (includeInterim && interim) {
      const index = interim.start === undefined ? -1 : parts.findIndex((segment) => segment.start === interim?.start)
      if (index >= 0) parts[index] = interim
      else parts.push(interim)
    }
    return parts
      .map((segment) => segment.text)
      .join(' ')
      .trim()
  }
  const clear = () => {
    cancelTimer()
    segments = []
    interim = undefined
    continuationOf = undefined
    continuationCandidate = false
    warnedOverflow = false
    rejectedQuestion = undefined
    lastSubmitted = undefined
    lastProvisional = undefined
  }
  const flush = (manual = false, includeInterim = false): boolean => {
    const provisional = includeInterim ? interim : undefined
    const question = text(includeInterim) || (manual ? rejectedQuestion : undefined)
    if (!question || (interim && !includeInterim)) return false
    if (question.length > MAX_QUESTION_CHARS) {
      if (!warnedOverflow) options.onOverflow?.()
      warnedOverflow = true
      return false
    }
    cancelTimer()
    const lastSegment = provisional ?? segments.at(-1)
    const previous = continuationOf
    const prefix = provisional ? question.slice(0, -provisional.text.length).trim() : ''
    segments = []
    interim = undefined
    continuationOf = undefined
    continuationCandidate = false
    warnedOverflow = false
    const metadata: QuestionTriggerMetadata = {
      ...(previous ? { continuationOf: previous } : {}),
      ...(manual ? { manual: true } : {}),
      ...(provisional ? { provisional: true } : {}),
    }
    const accepted = Object.keys(metadata).length ? onQuestion(question, metadata) : onQuestion(question)
    if (accepted !== false) {
      rejectedQuestion = undefined
      lastSubmitted = { text: question, at: Date.now(), lastSegment, retried: Boolean(previous) }
      if (provisional) {
        lastProvisional = { segment: provisional, question, prefix, at: Date.now() }
        options.onInterimUsed?.()
      }
    } else {
      rejectedQuestion = question
    }
    return accepted !== false
  }
  const schedule = () => {
    cancelTimer()
    const question = text(true)
    if (!question || options.autoEnabled?.() === false) return
    const delay = (options.getDelayMs?.() ?? 2000) + (unfinished(question) ? 1000 : 0) + (interim ? 3000 : 0)
    timer = setTimeout(() => {
      timer = undefined
      flush(false, true)
    }, delay)
  }
  const onTranscript = (value: string, isFinal: boolean, start?: number) => {
    const current = value.trim()
    if (!current) return
    if (!isFinal && interim?.text === current && interim.start === start) return
    if (lastProvisional && Date.now() - lastProvisional.at <= 15_000) {
      const previous = lastProvisional
      const normalized = (value: string) =>
        value
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, ' ')
          .trim()
      const sameSegment =
        start !== undefined
          ? start === previous.segment.start
          : previous.segment.start === undefined && normalized(current) === normalized(previous.segment.text)
      if (sameSegment) {
        if (segments.length || interim) {
          if (isFinal) lastProvisional = undefined
          return
        }
        if (normalized(current) === normalized(previous.segment.text)) {
          if (isFinal) lastProvisional = undefined
          return
        }
        if (previous.prefix) segments = [{ text: previous.prefix }]
        continuationOf = previous.question
        lastProvisional = undefined
      }
    } else {
      lastProvisional = undefined
    }
    cancelTimer()
    rejectedQuestion = undefined
    if (
      options.allowContinuation?.() &&
      !segments.length &&
      lastSubmitted &&
      !lastSubmitted.retried &&
      Date.now() - lastSubmitted.at <= 2500
    )
      continuationCandidate = true
    if (!isFinal) {
      interim = { text: current, start }
      schedule()
      return
    }
    interim = undefined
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
    hasPending: () => Boolean(text() || rejectedQuestion || interim),
    hasInterim: () => Boolean(interim),
  }
}
