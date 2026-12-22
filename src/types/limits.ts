import type { AnswerLength } from './ipc'

export const MAX_QUESTION_CHARS = 60_000
export const MAX_CONTEXT_TURNS = 8
export const MAX_CONTEXT_ANSWER_CHARS = 50_000
export const MAX_TRANSCRIPT_CONTEXT_CHARS = 20_000

export const ANSWER_TOKEN_LIMITS: Record<AnswerLength, number> = {
  short: 512,
  normal: 1536,
  detailed: 2048,
}

export const SCREENSHOT_TOKEN_LIMITS: Record<AnswerLength, number> = {
  short: 2048,
  normal: 4096,
  detailed: 8192,
}
