import { create } from 'zustand'
import type { AnswerMode, ModelTier, TranscriptEvent } from '../types/ipc'

type SttStatus = Extract<TranscriptEvent, { type: 'status' }>['status'] | 'idle'
interface Segment {
  text: string
  at: number
}
export interface AnswerHistoryEntry {
  id: string
  question: string
  answer: string
  shortAnswer: string
  example: string
  mode: AnswerMode
  tier: ModelTier
  screenshot: boolean
  ttftMs?: number
  timestamp: string
}

interface CopilotState {
  segments: Segment[]
  interim: Segment | null
  sttStatus: SttStatus
  autoAnswer: boolean
  fastAutoAnswer: boolean
  audioPaused: boolean
  setAudioPaused(paused: boolean): void
  answerHistory: AnswerHistoryEntry[]
  addAnswer(entry: AnswerHistoryEntry): void
  updateAnswer(id: string, value: Partial<Pick<AnswerHistoryEntry, 'shortAnswer' | 'example'>>): void
  appendTranscript(text: string, isFinal: boolean, at: number): void
  expireTranscript(now: number): void
  clearInterim(): void
  clearTranscript(): void
  setSttStatus(status: SttStatus): void
  setAutoAnswer(enabled: boolean): void
  setFastAutoAnswer(enabled: boolean): void
}

export const useCopilotStore = create<CopilotState>((set) => ({
  segments: [],
  interim: null,
  sttStatus: 'idle',
  autoAnswer: true,
  fastAutoAnswer: false,
  audioPaused: false,
  setAudioPaused: (audioPaused) => set({ audioPaused }),
  answerHistory: [],
  addAnswer: (entry) => set((state) => ({ answerHistory: [...state.answerHistory, entry].slice(-15) })),
  updateAnswer: (id, value) =>
    set((state) => ({
      answerHistory: state.answerHistory.map((entry) => (entry.id === id ? { ...entry, ...value } : entry)),
    })),
  appendTranscript: (text, isFinal, at) =>
    set((state) => ({
      segments: isFinal
        ? [...state.segments.filter((segment) => segment.at > at - 60_000), { text, at }]
        : state.segments,
      interim: isFinal ? null : { text, at },
    })),
  expireTranscript: (now) =>
    set((state) => ({
      segments: state.segments.filter((segment) => segment.at > now - 60_000),
      interim: state.interim && state.interim.at > now - 60_000 ? state.interim : null,
    })),
  clearInterim: () => set({ interim: null }),
  clearTranscript: () => set({ segments: [], interim: null }),
  setSttStatus: (sttStatus) => set({ sttStatus }),
  setAutoAnswer: (autoAnswer) => set({ autoAnswer }),
  setFastAutoAnswer: (fastAutoAnswer) => set({ fastAutoAnswer }),
}))
