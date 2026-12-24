import { create } from 'zustand'
import type {
  AnswerLength,
  AnswerMode,
  AutoAnswerDelay,
  DeepgramEndpointing,
  DeepgramUtteranceEnd,
  ModelTier,
  StreamFallback,
  TranscriptEvent,
} from '../types/ipc'

type SttStatus = Extract<TranscriptEvent, { type: 'status' }>['status'] | 'idle'
interface Preferences {
  autoAnswerDelayMs: AutoAnswerDelay
  answerLength: AnswerLength
  endpointingMs: DeepgramEndpointing
  utteranceEndMs: DeepgramUtteranceEnd
}
const PREFERENCES_KEY = 'copilot-preferences'
const defaultPreferences: Preferences = {
  autoAnswerDelayMs: 2000,
  answerLength: 'normal',
  endpointingMs: 850,
  utteranceEndMs: 2000,
}

function loadPreferences(): { value: Preferences; error: string } {
  try {
    if (typeof localStorage === 'undefined') return { value: defaultPreferences, error: '' }
    const saved = localStorage.getItem(PREFERENCES_KEY)
    if (!saved) return { value: defaultPreferences, error: '' }
    const value: unknown = JSON.parse(saved)
    if (!value || typeof value !== 'object') throw new Error('Invalid preferences.')
    if (
      !('autoAnswerDelayMs' in value) ||
      !('answerLength' in value) ||
      !('endpointingMs' in value) ||
      !('utteranceEndMs' in value)
    )
      throw new Error('Invalid preferences.')
    const data = value
    if (
      (data.autoAnswerDelayMs !== 1200 && data.autoAnswerDelayMs !== 2000 && data.autoAnswerDelayMs !== 3000) ||
      (data.answerLength !== 'short' && data.answerLength !== 'normal' && data.answerLength !== 'detailed') ||
      (data.endpointingMs !== 700 && data.endpointingMs !== 850 && data.endpointingMs !== 1000) ||
      (data.utteranceEndMs !== 1500 &&
        data.utteranceEndMs !== 2000 &&
        data.utteranceEndMs !== 3000 &&
        data.utteranceEndMs !== 5000)
    )
      throw new Error('Invalid preferences.')
    return {
      value: {
        autoAnswerDelayMs: data.autoAnswerDelayMs,
        answerLength: data.answerLength,
        endpointingMs: data.endpointingMs,
        utteranceEndMs: data.utteranceEndMs,
      },
      error: '',
    }
  } catch (error) {
    console.error('Unable to load preferences.', error)
    return { value: defaultPreferences, error: 'Could not load saved preferences; defaults are in use.' }
  }
}

const initialPreferences = loadPreferences()
interface Segment {
  text: string
  at: number
  segmentStart?: number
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
  interrupted?: boolean
  fallback?: StreamFallback
  outputLimited?: boolean
}

interface CopilotState {
  segments: Segment[]
  contextSegments: Segment[]
  interim: Segment | null
  sttStatus: SttStatus
  autoAnswer: boolean
  autoAnswerDelayMs: AutoAnswerDelay
  answerLength: AnswerLength
  endpointingMs: DeepgramEndpointing
  utteranceEndMs: DeepgramUtteranceEnd
  preferencesError: string
  audioPaused: boolean
  setAudioPaused(paused: boolean): void
  answerHistory: AnswerHistoryEntry[]
  addAnswer(entry: AnswerHistoryEntry): void
  updateAnswer(
    id: string,
    value: Partial<Pick<AnswerHistoryEntry, 'answer' | 'shortAnswer' | 'example' | 'outputLimited'>>,
  ): void
  appendTranscript(text: string, isFinal: boolean, at: number, includeContext?: boolean, segmentStart?: number): void
  expireTranscript(now: number): void
  clearInterim(): void
  clearTranscript(): void
  clearTranscriptContext(): void
  setSttStatus(status: SttStatus): void
  setAutoAnswer(enabled: boolean): void
  setAutoAnswerDelayMs(delay: AutoAnswerDelay): void
  setAnswerLength(length: AnswerLength): void
  setEndpointingMs(value: DeepgramEndpointing): void
  setUtteranceEndMs(value: DeepgramUtteranceEnd): void
}

export const useCopilotStore = create<CopilotState>((set, get) => {
  const savePreferences = (update: Partial<Preferences>) => {
    const current = get()
    const next: Preferences = {
      autoAnswerDelayMs: current.autoAnswerDelayMs,
      answerLength: current.answerLength,
      endpointingMs: current.endpointingMs,
      utteranceEndMs: current.utteranceEndMs,
      ...update,
    }
    let preferencesError = ''
    try {
      if (typeof localStorage === 'undefined') throw new Error('Storage is unavailable.')
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next))
    } catch (error) {
      console.error('Unable to save preferences.', error)
      preferencesError = 'Could not save preferences; changes apply only until the app closes.'
    }
    set({ ...next, preferencesError })
  }
  return {
    segments: [],
    contextSegments: [],
    interim: null,
    sttStatus: 'idle',
    autoAnswer: true,
    ...initialPreferences.value,
    preferencesError: initialPreferences.error,
    audioPaused: false,
    setAudioPaused: (audioPaused) => set({ audioPaused }),
    answerHistory: [],
    addAnswer: (entry) => set((state) => ({ answerHistory: [...state.answerHistory, entry].slice(-15) })),
    updateAnswer: (id, value) =>
      set((state) => ({
        answerHistory: state.answerHistory.map((entry) => (entry.id === id ? { ...entry, ...value } : entry)),
      })),
    appendTranscript: (text, isFinal, at, includeContext = false, segmentStart) =>
      set((state) => ({
        segments: isFinal
          ? [...state.segments.filter((segment) => segment.at > at - 60_000), { text, at }]
          : state.segments,
        interim: isFinal
          ? state.interim?.segmentStart !== undefined &&
            segmentStart !== undefined &&
            state.interim.segmentStart !== segmentStart
            ? state.interim
            : null
          : { text, at, ...(segmentStart === undefined ? {} : { segmentStart }) },
        contextSegments:
          isFinal && includeContext
            ? [...state.contextSegments.filter((segment) => segment.at > at - 180_000), { text, at }]
            : state.contextSegments,
      })),
    expireTranscript: (now) =>
      set((state) => ({
        segments: state.segments.filter((segment) => segment.at > now - 60_000),
        contextSegments: state.contextSegments.filter((segment) => segment.at > now - 180_000),
        interim: state.interim && state.interim.at > now - 60_000 ? state.interim : null,
      })),
    clearInterim: () => set({ interim: null }),
    clearTranscript: () => set({ segments: [], interim: null }),
    clearTranscriptContext: () => set({ contextSegments: [] }),
    setSttStatus: (sttStatus) => set({ sttStatus }),
    setAutoAnswer: (autoAnswer) => set({ autoAnswer }),
    setAutoAnswerDelayMs: (autoAnswerDelayMs) => savePreferences({ autoAnswerDelayMs }),
    setAnswerLength: (answerLength) => savePreferences({ answerLength }),
    setEndpointingMs: (endpointingMs) => savePreferences({ endpointingMs }),
    setUtteranceEndMs: (utteranceEndMs) => savePreferences({ utteranceEndMs }),
  }
})
