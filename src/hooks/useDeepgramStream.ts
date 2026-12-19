import { useCallback, useEffect, useRef } from 'react'
import { useCopilotStore } from '../store/useCopilotStore'
import { createSilenceTrigger } from './silenceTrigger'
import type { TranscriptionLanguage } from '../types/ipc'

export function isAutoAnswerCandidate(text: string): boolean {
  const cleaned = text.trim().toLowerCase()
  if (/^(?:okay|ok|great|thanks|thank you|sounds good|let'?s move on|can you hear me)[\s.,!?]*$/.test(cleaned))
    return false
  const interrogative =
    /^(?:is|are|do|does|did)\b/i.test(cleaned) ||
    /\b(?:what|how|why|when|where|who|which|explain|describe|design|optimi[sz]e|compare|discuss|define|implement|can you|could you|would you|have you ever|tell me about|walk me through|difference between)\b/i.test(
      cleaned,
    )
  if (interrogative || cleaned.includes('?')) return true
  if (/^(?:i|we|you|he|she|they|it)\b/.test(cleaned)) return false
  const words = cleaned.match(/[\p{L}\p{N}]+/gu) ?? []
  const meaningful = words.filter(
    (word) => !['okay', 'ok', 'great', 'thanks', 'thank', 'you', 'yes', 'yeah', 'right'].includes(word),
  )
  return meaningful.length >= 2 && meaningful.length <= 8 && meaningful.some((word) => /\p{L}/u.test(word))
}

function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function useDeepgramStream(onAutoQuestion: (question: string) => void, onNotice: (message: string) => void) {
  const sessionId = useRef<string | null>(null)
  const ending = useRef(false)
  const lastAutoQuestion = useRef<{ text: string; at: number } | null>(null)
  const onAutoRef = useRef(onAutoQuestion)
  const onNoticeRef = useRef(onNotice)
  onAutoRef.current = onAutoQuestion
  onNoticeRef.current = onNotice
  const silence = useRef<ReturnType<typeof createSilenceTrigger> | null>(null)
  if (!silence.current) {
    silence.current = createSilenceTrigger(
      (question) => {
        const state = useCopilotStore.getState()
        const now = Date.now()
        const normalized = normalizeQuestion(question)
        const duplicate =
          lastAutoQuestion.current !== null &&
          normalized === lastAutoQuestion.current.text &&
          now - lastAutoQuestion.current.at < 15_000
        if (
          state.autoAnswer &&
          !state.audioPaused &&
          state.sttStatus === 'connected' &&
          isAutoAnswerCandidate(question) &&
          !duplicate
        ) {
          lastAutoQuestion.current = { text: normalized, at: now }
          onAutoRef.current(question)
        }
      },
      () => (useCopilotStore.getState().fastAutoAnswer ? 700 : 1300),
    )
  }
  const sttStatus = useCopilotStore((state) => state.sttStatus)
  const autoAnswer = useCopilotStore((state) => state.autoAnswer)
  const audioPaused = useCopilotStore((state) => state.audioPaused)

  const clearPending = useCallback(() => {
    silence.current?.clear()
  }, [])

  const clearTranscript = useCallback(() => {
    clearPending()
    lastAutoQuestion.current = null
    useCopilotStore.getState().clearTranscript()
  }, [clearPending])

  useEffect(() => {
    if (!autoAnswer || audioPaused) clearPending()
  }, [autoAnswer, audioPaused, clearPending])

  useEffect(() => {
    const timer = setInterval(() => useCopilotStore.getState().expireTranscript(Date.now()), 1000)
    const api = window.copilotAPI
    const unsubscribe = api?.onTranscription((event) => {
      if (event.sessionId !== sessionId.current) return
      const store = useCopilotStore.getState()
      if (event.type === 'status') {
        store.setSttStatus(event.status)
        if (event.status === 'reconnecting' || event.status === 'error' || event.status === 'stopped') {
          store.clearInterim()
          clearPending()
        }
        if (event.message) onNoticeRef.current(event.message)
        return
      }
      if (store.audioPaused) return
      store.appendTranscript(event.text, event.isFinal, Date.now())
      if (!store.autoAnswer || ending.current) return
      silence.current?.onTranscript(event.text, event.isFinal, event.segmentStart)
    })
    return () => {
      clearInterval(timer)
      clearPending()
      unsubscribe?.()
    }
  }, [clearPending])

  const start = useCallback(async (language: TranscriptionLanguage = 'en') => {
    const api = window.copilotAPI
    if (!api) throw new Error('Transcription is available in the desktop app only.')
    const id = crypto.randomUUID()
    sessionId.current = id
    ending.current = false
    lastAutoQuestion.current = null
    useCopilotStore.getState().setSttStatus('connecting')
    try {
      if (language !== 'en') await api.startTranscription(id, language)
      else await api.startTranscription(id)
    } catch (error) {
      if (sessionId.current === id) {
        sessionId.current = null
        useCopilotStore.getState().setSttStatus('error')
      }
      throw error
    }
  }, [])

  const send = useCallback(async (chunk: ArrayBuffer) => {
    const id = sessionId.current
    if (!id || !window.copilotAPI) throw new Error('Transcription has stopped.')
    return window.copilotAPI.sendAudioChunk(id, chunk)
  }, [])

  const stop = useCallback(async () => {
    const id = sessionId.current
    ending.current = true
    clearPending()
    if (!id || !window.copilotAPI) return
    try {
      await window.copilotAPI.stopTranscription(id)
    } finally {
      if (sessionId.current === id) sessionId.current = null
    }
  }, [clearPending])

  return { start, send, stop, clearTranscript, sttStatus }
}
