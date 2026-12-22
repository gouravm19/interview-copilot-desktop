export type AnswerMode = 'concise' | 'star' | 'technical' | 'coding'
export type ModelTier = 'fast' | 'smart' | 'deep'
export type HudState = 'pill' | 'expanded' | 'drawer'
export type TranscriptionLanguage = 'en' | 'multi' | 'hi-en' | 'es' | 'de' | 'fr'
export type AutoAnswerDelay = 1200 | 2000 | 3000
export type AnswerLength = 'short' | 'normal' | 'detailed'
export type DeepgramEndpointing = 700 | 850 | 1000
export type DeepgramUtteranceEnd = 1500 | 2000 | 3000 | 5000

export interface SpeechTiming {
  endpointingMs: DeepgramEndpointing
  utteranceEndMs: DeepgramUtteranceEnd
}

export interface ExtractedHighlights {
  techStack: string[]
  companiesAndRoles: string[]
  achievements: string[]
  projects: string[]
}

export interface ResumeProfile {
  id: string
  name: string
  targetRole: string
  resumeText: string
  jobDescriptionText: string
  extractedHighlights: ExtractedHighlights
  updatedAt: string
}

export type ProfileInput = Omit<ResumeProfile, 'id' | 'updatedAt' | 'extractedHighlights'> & {
  extractedHighlights?: ExtractedHighlights
}

export interface PromptTemplate {
  id: string
  name: string
  systemInstruction: string
  preferredTier: ModelTier
  isDefault: boolean
}

export type PromptInput = Omit<PromptTemplate, 'id'>
export interface ProfileData {
  profiles: ResumeProfile[]
  prompts: PromptTemplate[]
  activeProfileId: string | null
  activePromptId: string | null
}

export type ProfileCommand =
  | { action: 'list' }
  | { action: 'create-profile'; value: ProfileInput }
  | { action: 'update-profile'; id: string; value: ProfileInput }
  | { action: 'delete-profile'; id: string }
  | { action: 'set-active-profile'; id: string | null }
  | { action: 'create-prompt'; value: PromptInput }
  | { action: 'update-prompt'; id: string; value: PromptInput }
  | { action: 'delete-prompt'; id: string }
  | { action: 'set-active-prompt'; id: string | null }

export interface AppInfo {
  version: string
  platform: string
}

export interface LatencyTelemetry {
  ttftMs: number
  totalMs: number
}

export type HotkeyAction = 'answer' | 'screenshot' | 'abort' | 'click-through' | 'visibility' | 'condense'
export type HotkeyBindings = Record<HotkeyAction, string>

export interface HotkeyEvent {
  action: HotkeyAction | 'collapse' | 'pause-audio' | 'lock-answer'
  enabled?: boolean
}

export interface TextStreamRequest {
  requestId: string
  question: string
  mode: AnswerMode
  ultraFast: boolean
  tier?: ModelTier
  answerLength?: AnswerLength
  contextTurns?: Array<{ question: string; answer: string }>
  transcriptContext?: string
  continuation?: string
}

export interface ScreenshotRequest {
  requestId: string
  mode: AnswerMode
  tier?: 'deep'
  answerLength?: AnswerLength
  continuation?: string
  capture?:
    | { kind: 'window'; sourceId: string }
    | { kind: 'clipboard' }
    | { kind: 'region'; imageDataUrl: string }
    | { kind: 'previous'; requestId: string }
}

export interface CaptureWindow {
  id: string
  name: string
}
export interface CondenseRequest {
  requestId: string
  originalQuestion: string
  longAnswer: string
  variant?: 'another-example'
}

export interface SessionTextEntry {
  text: string
  timestamp: string
}

export interface SessionAnswer {
  question: string
  answer: string
  mode: AnswerMode
  timestamp: string
}

export interface MeetingSession {
  transcriptEntries: SessionTextEntry[]
  qaHistory: SessionAnswer[]
  userManualNotes: SessionTextEntry[]
  detectedQuestions: SessionTextEntry[]
  summary: string
}

export interface SettingsUpdate {
  groqApiKey?: string | null
  geminiApiKey?: string | null
  deepgramApiKey?: string | null
}

export interface ProviderDiagnostic {
  provider: 'Groq' | 'Gemini' | 'Deepgram'
  ok: boolean
  latencyMs?: number
  status?: number
  message: string
}

export type TranscriptEvent =
  | {
      sessionId: string
      type: 'status'
      status: 'connecting' | 'connected' | 'reconnecting' | 'stopped' | 'error'
      message?: string
    }
  | {
      sessionId: string
      type: 'transcript'
      text: string
      isFinal: boolean
      speechFinal?: boolean
      segmentStart?: number
    }
  | { sessionId: string; type: 'utterance-end'; lastWordEnd: number }
  | { sessionId: string; type: 'finalize' }

export interface StreamChunk {
  requestId: string
  text: string
  ttftMs: number | null
  replace?: boolean
  notice?: string
  fallback?: StreamFallback
  outputLimited?: boolean
}

export type StreamFallback = 'groq-fast' | 'groq-fast-recovery' | 'gemini-fallback'

export interface StreamDone {
  requestId: string
  status: 'completed' | 'cancelled' | 'error'
  metrics?: LatencyTelemetry
  error?: string
}

export interface CopilotApi {
  getAppInfo(): Promise<AppInfo>
  getShortcutErrors(): Promise<string[]>
  getHotkeys(): Promise<HotkeyBindings>
  saveHotkeys(bindings: HotkeyBindings): Promise<void>
  setOverlayOpacity(opacity: number): Promise<void>
  setHudState(state: HudState): Promise<void>
  hideOverlay(): Promise<void>
  toggleClickThrough(): Promise<boolean>
  captureScreen(): Promise<string>
  listCaptureWindows(): Promise<CaptureWindow[]>
  closeWindow(): Promise<void>
  startTextStream(request: TextStreamRequest): Promise<void>
  analyzeScreenshot(request: ScreenshotRequest): Promise<void>
  condenseAnswerWithExample(request: CondenseRequest): Promise<void>
  generateSessionSummary(requestId: string): Promise<void>
  addSessionNote(note: string): Promise<void>
  getMeetingSession(): Promise<MeetingSession>
  exportMeetingSession(format: 'md' | 'json'): Promise<boolean>
  abortStream(): Promise<void>
  saveSettings(settings: SettingsUpdate): Promise<void>
  testProviders(): Promise<ProviderDiagnostic[]>
  loadResumeFile(): Promise<string | null>
  loadContext(kind: 'resume' | 'jobDescription'): Promise<string | null>
  exportSession(): Promise<boolean>
  manageProfiles(command: ProfileCommand): Promise<ProfileData>
  importProfileDocument(): Promise<string | null>
  startTranscription(sessionId: string, language?: TranscriptionLanguage, timing?: SpeechTiming): Promise<void>
  finalizeTranscription(sessionId: string): Promise<void>
  sendAudioChunk(sessionId: string, chunk: ArrayBuffer): Promise<boolean>
  stopTranscription(sessionId: string): Promise<void>
  onTranscription(callback: (event: TranscriptEvent) => void): () => void
  onStreamChunk(callback: (chunk: StreamChunk) => void): () => void
  onStreamDone(callback: (event: StreamDone) => void): () => void
  onHotkeyTriggered(callback: (event: HotkeyEvent) => void): () => void
}

declare global {
  interface Window {
    copilotAPI?: CopilotApi
  }
}
