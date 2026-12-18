import { create } from 'zustand'
import type { TranscriptEvent } from '../types/ipc'

type SttStatus = Extract<TranscriptEvent, { type: 'status' }>['status'] | 'idle'
interface Segment { text: string; at: number }

interface CopilotState {
  segments: Segment[]
  interim: Segment | null
  sttStatus: SttStatus
  autoAnswer: boolean
  fastAutoAnswer: boolean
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
  appendTranscript: (text, isFinal, at) => set((state) => ({
    segments: isFinal ? [...state.segments.filter((segment) => segment.at > at - 60_000), { text, at }] : state.segments,
    interim: isFinal ? null : { text, at },
  })),
  expireTranscript: (now) => set((state) => ({
    segments: state.segments.filter((segment) => segment.at > now - 60_000),
    interim: state.interim && state.interim.at > now - 60_000 ? state.interim : null,
  })),
  clearInterim: () => set({ interim: null }),
  clearTranscript: () => set({ segments: [], interim: null }),
  setSttStatus: (sttStatus) => set({ sttStatus }),
  setAutoAnswer: (autoAnswer) => set({ autoAnswer }),
  setFastAutoAnswer: (fastAutoAnswer) => set({ fastAutoAnswer }),
}))
