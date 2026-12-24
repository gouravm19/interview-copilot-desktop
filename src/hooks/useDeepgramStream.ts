import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useCopilotStore } from '../store/useCopilotStore'
import { createSilenceTrigger, type QuestionTriggerMetadata } from './silenceTrigger'
import type { AudioSource } from './useSystemAudio'
import type { TranscriptionLanguage } from '../types/ipc'

function isFiller(text: string): boolean {
  return /^(?:(?:okay|ok|great|thanks|thank you|sounds good|let'?s move on|can you hear me)[\s.,!?]*)+$/i.test(
    text.trim(),
  )
}

export function isAutoAnswerCandidate(text: string): boolean {
  const cleaned = text.trim().toLowerCase()
  if (isFiller(cleaned)) return false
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

export function isSubstantiveQuestion(text: string): boolean {
  const cleaned = text.trim()
  const words = cleaned.match(/[\p{L}\p{N}]+/gu) ?? []
  return (
    words.length >= 4 &&
    isAutoAnswerCandidate(cleaned) &&
    /^(?:what|how|why|when|where|who|which|explain|describe|compare|discuss|define|design|implement|can you|could you|would you|do you|does|did|is|are)\b/i.test(
      cleaned,
    )
  )
}

function normalizeQuestion(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function useDeepgramStream(
  onAutoQuestion: (question: string, metadata?: QuestionTriggerMetadata) => void,
  onNotice: (message: string) => void,
  audioSource: AudioSource = 'microphone',
) {
  const sessionId = useRef<string | null>(null)
  const ending = useRef(false)
  const lastAutoQuestion = useRef<{ text: string; at: number } | null>(null)
  const onAutoRef = useRef(onAutoQuestion)
  const onNoticeRef = useRef(onNotice)
  const audioSourceRef = useRef(audioSource)
  const manualPending = useRef(false)
  const manualTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useLayoutEffect(() => {
    onAutoRef.current = onAutoQuestion
    onNoticeRef.current = onNotice
    audioSourceRef.current = audioSource
  }, [onAutoQuestion, onNotice, audioSource])
  const silence = useRef<ReturnType<typeof createSilenceTrigger> | null>(null)
  useLayoutEffect(() => {
    const trigger = createSilenceTrigger(
      (question, metadata) => {
        const state = useCopilotStore.getState()
        const now = Date.now()
        const normalized = normalizeQuestion(question)
        const duplicate =
          lastAutoQuestion.current !== null &&
          normalized === lastAutoQuestion.current.text &&
          now - lastAutoQuestion.current.at < 15_000
        if (
          (state.autoAnswer || metadata?.manual) &&
          !state.audioPaused &&
          state.sttStatus === 'connected' &&
          (metadata?.manual || isAutoAnswerCandidate(question)) &&
          (!duplicate || metadata?.continuationOf || metadata?.manual)
        ) {
          lastAutoQuestion.current = { text: normalized, at: now }
          if (metadata) onAutoRef.current(question, metadata)
          else onAutoRef.current(question)
          return true
        }
        if (
          !metadata?.manual &&
          state.autoAnswer &&
          !state.audioPaused &&
          state.sttStatus === 'connected' &&
          !duplicate &&
          !isAutoAnswerCandidate(question) &&
          !isFiller(question)
        )
          onNoticeRef.current('Speech was not detected as a question. Select Answer Now to submit it.')
        return false
      },
      {
        getDelayMs: () => useCopilotStore.getState().autoAnswerDelayMs,
        autoEnabled: () => {
          const state = useCopilotStore.getState()
          return (
            state.autoAnswer &&
            !state.audioPaused &&
            state.sttStatus === 'connected' &&
            audioSourceRef.current !== 'combined'
          )
        },
        allowContinuation: () => audioSourceRef.current === 'system',
        onOverflow: () =>
          onNoticeRef.current('The current question is too long to send. Clear or shorten it manually.'),
        onInterimUsed: () =>
          onNoticeRef.current('Used unfinished transcript text; check the question for transcription errors.'),
      },
    )
    silence.current = trigger
    return () => {
      trigger.clear()
      if (silence.current === trigger) silence.current = null
    }
  }, [])
  const sttStatus = useCopilotStore((state) => state.sttStatus)
  const autoAnswer = useCopilotStore((state) => state.autoAnswer)
  const audioPaused = useCopilotStore((state) => state.audioPaused)

  const clearPending = useCallback(() => {
    clearTimeout(manualTimer.current)
    manualPending.current = false
    silence.current?.clear()
  }, [])

  const clearTranscript = useCallback(() => {
    clearPending()
    lastAutoQuestion.current = null
    useCopilotStore.getState().clearTranscript()
  }, [clearPending])

  useEffect(() => {
    if (audioPaused) clearPending()
    else if (!autoAnswer) silence.current?.cancelTimer()
    else silence.current?.refresh()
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
      if (event.type === 'utterance-end') {
        silence.current?.onUtteranceEnd()
        return
      }
      if (event.type === 'finalize') {
        if (manualPending.current) {
          clearTimeout(manualTimer.current)
          manualPending.current = false
          if (!silence.current?.flush(true, true))
            onNoticeRef.current('No finalized question is ready yet. Wait for the transcript or enter it manually.')
        }
        return
      }
      if (store.audioPaused) return
      store.appendTranscript(
        event.text,
        event.isFinal,
        Date.now(),
        audioSourceRef.current === 'system',
        event.segmentStart,
      )
      if (ending.current) return
      silence.current?.onTranscript(event.text, event.isFinal, event.segmentStart)
      if (manualPending.current) silence.current?.cancelTimer()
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
      const state = useCopilotStore.getState()
      await api.startTranscription(id, language, {
        endpointingMs: state.endpointingMs,
        utteranceEndMs: state.utteranceEndMs,
      })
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

  const answerNow = useCallback(async (): Promise<boolean> => {
    const trigger = silence.current
    if (!trigger?.hasPending()) return false
    if (manualPending.current) return true
    if (!trigger.hasInterim()) {
      if (!trigger.flush(true))
        onNoticeRef.current('No finalized question is ready yet. Wait for the transcript or enter it manually.')
      return true
    }
    const id = sessionId.current
    const api = window.copilotAPI
    if (!id || !api) {
      onNoticeRef.current('Transcription is not connected.')
      return true
    }
    manualPending.current = true
    try {
      await api.finalizeTranscription(id)
      if (!manualPending.current) return true
      manualTimer.current = setTimeout(() => {
        manualPending.current = false
        if (!trigger.flush(true, true))
          onNoticeRef.current(
            'Still waiting for the final transcript. Try Answer Now again or enter the question manually.',
          )
      }, 2000)
    } catch (error) {
      manualPending.current = false
      if (trigger.flush(true, true))
        onNoticeRef.current('Finalization failed; used unfinished transcript text. Check the question for accuracy.')
      else onNoticeRef.current(error instanceof Error ? error.message : 'Unable to finalize transcription.')
    }
    return true
  }, [])

  return { start, send, stop, clearTranscript, answerNow, sttStatus }
}
