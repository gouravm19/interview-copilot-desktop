import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { AnswerStreamPanel } from './components/AnswerStreamPanel'
import { CompactPillBar } from './components/CompactPillBar'
import { answerSections } from './components/answerSections'
import { CaptureChooser } from './components/CaptureChooser'
import { LiveTranscriptBar } from './components/LiveTranscriptBar'
import { MeetingNotes } from './components/MeetingNotes'
import { ModeSelector } from './components/ModeSelector'
import { OverlayHeader } from './components/OverlayHeader'
import { SettingsDrawer } from './components/SettingsDrawer'
import { isSubstantiveQuestion, useDeepgramStream } from './hooks/useDeepgramStream'
import { useSystemAudio } from './hooks/useSystemAudio'
import { useCopilotStore } from './store/useCopilotStore'
import {
  MAX_CONTEXT_ANSWER_CHARS,
  MAX_CONTEXT_TURNS,
  MAX_QUESTION_CHARS,
  MAX_TRANSCRIPT_CONTEXT_CHARS,
} from './types/limits'
import type { AudioSource } from './hooks/useSystemAudio'
import type {
  AnswerMode,
  HotkeyEvent,
  HudState,
  LatencyTelemetry,
  ModelTier,
  ProfileCommand,
  ProfileData,
  ScreenshotRequest,
  StreamFallback,
  TranscriptionLanguage,
} from './types/ipc'
import './App.css'

type StreamTarget = 'original' | 'continuation' | 'short' | 'example' | 'summary'
type Tab = 'live' | 'meeting'
const MAX_PENDING_QUESTIONS = 5

function useTransientNotice() {
  const [message, setMessage] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const show = useCallback((value: string) => {
    clearTimeout(timer.current)
    setMessage(value)
    timer.current = value ? setTimeout(() => setMessage(''), 3000) : undefined
  }, [])
  return [message, show] as const
}

function App() {
  const [mode, setMode] = useState<AnswerMode>('concise')
  const [question, setQuestion] = useState('')
  const [notice, setNotice] = useTransientNotice()
  const [opacity, setOpacity] = useState(1)
  const [clickThrough, setClickThrough] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tier, setTier] = useState<ModelTier>('smart')
  const [captureOpen, setCaptureOpen] = useState(false)
  const [audioSource, setAudioSource] = useState<AudioSource>('microphone')
  const [language, setLanguage] = useState<TranscriptionLanguage>('en')
  const [tab, setTab] = useState<Tab>('live')
  const [hudState, setHudState] = useState<HudState>('pill')
  const [profileData, setProfileData] = useState<ProfileData | null>(null)
  const [original, setOriginal] = useState('')
  const [short, setShort] = useState('')
  const [example, setExample] = useState('')
  const [showShort, setShowShort] = useState(false)
  const [summary, setSummary] = useState('')
  const [meetingRefresh, setMeetingRefresh] = useState(0)
  const [streaming, setStreaming] = useState(false)
  const [retryText, setRetryText] = useState<{ question: string; mode: AnswerMode; tier: ModelTier } | null>(null)
  const [streamTarget, setStreamTarget] = useState<StreamTarget>('original')
  const [responseStatus, setResponseStatus] = useState('Waiting')
  const [latency, setLatency] = useState<Partial<LatencyTelemetry>>({})
  const [answerLocked, setAnswerLocked] = useState(false)
  const [autoLock, setAutoLock] = useState(true)
  const [pendingQuestions, setPendingQuestions] = useState<string[]>([])
  const [queueWarning, setQueueWarning] = useTransientNotice()
  const [contextWarning, setContextWarning] = useTransientNotice()
  const [outputLimited, setOutputLimited] = useState(false)
  const [fallback, setFallback] = useState<StreamFallback>()
  const [recoveryStatus, setRecoveryStatus] = useState<StreamFallback>()
  const pendingQuestion = pendingQuestions[0] ?? ''
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [displayQuestion, setDisplayQuestion] = useState('')
  const [displayWasScreenshot, setDisplayWasScreenshot] = useState(false)
  const [screenshotAvailable, setScreenshotAvailable] = useState(false)
  const [hasContextTurns, setHasContextTurns] = useState(false)
  const history = useCopilotStore((state) => state.answerHistory)
  const audioPaused = useCopilotStore((state) => state.audioPaused)
  const autoAnswer = useCopilotStore((state) => state.autoAnswer)
  const answerLength = useCopilotStore((state) => state.answerLength)
  const transcriptContextCount = useCopilotStore((state) => state.contextSegments.length)
  const requestId = useRef<string | null>(null)
  const pendingQuestionsRef = useRef<string[]>([])
  const targetRef = useRef<StreamTarget>('original')
  const firstChunk = useRef(false)
  const activeFallback = useRef<StreamFallback | undefined>(undefined)
  const streamText = useRef('')
  const continuationBase = useRef('')
  const streamOutputLimited = useRef(false)
  const currentHistoryId = useRef<string | null>(null)
  const pendingRequest = useRef<{ question: string; screenshot: boolean; mode: AnswerMode; tier: ModelTier } | null>(
    null,
  )
  const contextTurns = useRef<Array<{ question: string; answer: string }>>([])
  const previousAnswer = useRef<{
    original: string
    short: string
    example: string
    showShort: boolean
    question: string
    screenshot: boolean
    fallback?: StreamFallback
    outputLimited: boolean
  } | null>(null)
  const autoLockRef = useRef(autoLock)
  useLayoutEffect(() => {
    autoLockRef.current = autoLock
  }, [autoLock])
  const lastQuestion = useRef('')
  const lastAutoQuestion = useRef<string | null>(null)
  const lastWasScreenshot = useRef(false)
  const lastScreenshotId = useRef<string | null>(null)
  const hotkeyHandler = useRef<(event: HotkeyEvent) => void>(() => {})

  const setLastQuestion = useCallback((value: string) => {
    lastQuestion.current = value
    setDisplayQuestion(value)
  }, [])
  const setLastWasScreenshot = useCallback((value: boolean) => {
    lastWasScreenshot.current = value
    setDisplayWasScreenshot(value)
  }, [])
  const setLastScreenshotId = useCallback((value: string | null) => {
    lastScreenshotId.current = value
    setScreenshotAvailable(Boolean(value))
  }, [])
  const setContextTurns = useCallback((value: Array<{ question: string; answer: string }>) => {
    contextTurns.current = value
    setHasContextTurns(value.length > 0)
  }, [])

  const changeHudState = useCallback(
    (state: HudState) => {
      const api = window.copilotAPI
      if (!api) {
        setNotice('Window controls require the desktop app.')
        return
      }
      void api
        .setHudState(state)
        .then(() => setHudState(state))
        .catch((error: unknown) => {
          setNotice(error instanceof Error ? error.message : 'Unable to resize the window.')
        })
    },
    [setNotice],
  )

  function enqueueQuestion(value: string) {
    if (pendingQuestionsRef.current.length >= MAX_PENDING_QUESTIONS) {
      setQueueWarning(`Speech question not queued (limit ${MAX_PENDING_QUESTIONS}): ${value}`)
      return
    }
    pendingQuestionsRef.current = [...pendingQuestionsRef.current, value]
    setPendingQuestions(pendingQuestionsRef.current)
  }

  const stt = useDeepgramStream(
    (value, metadata) => {
      lastAutoQuestion.current = value
      setQuestion(value)
      if (
        requestId.current &&
        targetRef.current === 'original' &&
        (metadata?.manual ||
          (audioSource === 'system' &&
            (metadata?.continuationOf
              ? metadata.continuationOf === pendingRequest.current?.question
              : isSubstantiveQuestion(value)))) &&
        value.trim().toLowerCase() !== pendingRequest.current?.question.trim().toLowerCase()
      ) {
        void startRequest(false, value, undefined, tier, true)
        return
      }
      if (metadata?.manual && (requestId.current || streaming)) {
        void startRequest(false, value, undefined, tier, true)
        return
      }
      if (requestId.current || streaming || (audioSource === 'combined' && !metadata?.manual)) {
        enqueueQuestion(value)
        return
      }
      void startRequest(false, value)
    },
    setNotice,
    audioSource,
  )
  const audio = useSystemAudio({
    sttStatus: stt.sttStatus,
    startTranscription: () => stt.start(language),
    sendAudio: stt.send,
    stopTranscription: stt.stop,
    onNotice: setNotice,
  })

  useEffect(() => {
    const api = window.copilotAPI
    if (!api) return
    void api
      .getShortcutErrors()
      .then((errors) => {
        if (errors.length) setNotice(`Shortcuts unavailable: ${errors.join(', ')}.`)
      })
      .catch((error: unknown) =>
        setNotice(error instanceof Error ? error.message : 'Could not check global shortcuts.'),
      )
    void api
      .manageProfiles({ action: 'list' })
      .then((data) => {
        setProfileData(data)
        const activePrompt = data.prompts.find((item) => item.id === data.activePromptId)
        if (activePrompt) setTier(activePrompt.preferredTier)
      })
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Unable to load profiles.'))
    const removeChunk = api.onStreamChunk((chunk) => {
      if (chunk.requestId !== requestId.current) return
      if (chunk.notice) setContextWarning(chunk.notice)
      if (chunk.outputLimited) {
        streamOutputLimited.current = true
        setOutputLimited(true)
      }
      if (chunk.fallback) {
        activeFallback.current = chunk.fallback
        setRecoveryStatus(chunk.fallback)
      }
      if (!chunk.text) return
      setRecoveryStatus(undefined)
      const isFirst = firstChunk.current
      firstChunk.current = false
      if (targetRef.current === 'original' && isFirst) {
        setFallback(activeFallback.current)
        setShort('')
        setExample('')
        setShowShort(false)
        if (pendingRequest.current) {
          setLastQuestion(pendingRequest.current.question)
          setLastWasScreenshot(pendingRequest.current.screenshot)
        }
      }
      if (targetRef.current === 'short' && isFirst) setShowShort(true)
      streamText.current = chunk.replace || isFirst ? chunk.text : streamText.current + chunk.text
      const append = (previous: string) => (chunk.replace || isFirst ? chunk.text : previous + chunk.text)
      if (targetRef.current === 'original') setOriginal(append)
      else if (targetRef.current === 'continuation') setOriginal(`${continuationBase.current}\n\n${streamText.current}`)
      else if (targetRef.current === 'short') setShort(append)
      else if (targetRef.current === 'example')
        setExample((previous) =>
          chunk.replace ? chunk.text : `${previous}${isFirst && previous ? '\n\n' : ''}${chunk.text}`,
        )
      else setSummary(append)
      if (chunk.ttftMs !== null) setLatency({ ttftMs: chunk.ttftMs })
    })
    const removeDone = api.onStreamDone((event) => {
      if (event.requestId !== requestId.current) return
      requestId.current = null
      setStreaming(false)
      setRecoveryStatus(undefined)
      if (
        event.status === 'completed' &&
        targetRef.current === 'original' &&
        pendingRequest.current &&
        streamText.current
      ) {
        const {
          question: completedQuestion,
          mode: completedMode,
          tier: completedTier,
          screenshot,
        } = pendingRequest.current
        useCopilotStore.getState().addAnswer({
          id: event.requestId,
          question: completedQuestion,
          answer: streamText.current,
          shortAnswer: '',
          example: '',
          mode: completedMode,
          tier: completedTier,
          screenshot,
          fallback: activeFallback.current,
          outputLimited: streamOutputLimited.current,
          ttftMs: event.metrics?.ttftMs,
          timestamp: new Date().toISOString(),
        })
        if (streamText.current.length > MAX_CONTEXT_ANSWER_CHARS)
          setContextWarning('A previous answer was shortened for later questions; the displayed answer is unchanged.')
        const turn = { question: completedQuestion, answer: streamText.current.slice(0, MAX_CONTEXT_ANSWER_CHARS) }
        if (screenshot) {
          setContextTurns([turn])
        } else {
          setContextTurns([...contextTurns.current, turn].slice(-MAX_CONTEXT_TURNS))
        }
        setHistoryIndex(useCopilotStore.getState().answerHistory.length - 1)
        currentHistoryId.current = event.requestId
        if (autoLockRef.current) setAnswerLocked(true)
      }
      if (targetRef.current === 'continuation') {
        const continued = streamText.current
          ? `${continuationBase.current}\n\n${streamText.current}`
          : continuationBase.current
        const incomplete = event.status !== 'completed' || streamOutputLimited.current
        setOutputLimited(incomplete)
        if (currentHistoryId.current)
          useCopilotStore.getState().updateAnswer(currentHistoryId.current, {
            answer: continued,
            outputLimited: incomplete,
          })
        if (streamText.current && contextTurns.current.at(-1)?.question === lastQuestion.current) {
          setContextTurns([
            ...contextTurns.current.slice(0, -1),
            { question: lastQuestion.current, answer: continued.slice(0, MAX_CONTEXT_ANSWER_CHARS) },
          ])
        }
      }
      if (
        event.status !== 'completed' &&
        targetRef.current === 'original' &&
        pendingRequest.current &&
        streamText.current
      ) {
        const current = pendingRequest.current
        useCopilotStore.getState().addAnswer({
          id: event.requestId,
          question: current.question,
          answer: streamText.current,
          shortAnswer: '',
          example: '',
          mode: current.mode,
          tier: current.tier,
          screenshot: current.screenshot,
          interrupted: true,
          fallback: activeFallback.current,
          outputLimited: true,
          timestamp: new Date().toISOString(),
        })
        currentHistoryId.current = event.requestId
        setHistoryIndex(useCopilotStore.getState().answerHistory.length - 1)
        setOutputLimited(true)
      }
      if (event.status === 'completed' && currentHistoryId.current && streamText.current) {
        if (targetRef.current === 'short')
          useCopilotStore.getState().updateAnswer(currentHistoryId.current, { shortAnswer: streamText.current })
        if (targetRef.current === 'example') {
          const entry = useCopilotStore.getState().answerHistory.find((item) => item.id === currentHistoryId.current)
          useCopilotStore.getState().updateAnswer(currentHistoryId.current, {
            example: [entry?.example, streamText.current].filter(Boolean).join('\n\n'),
          })
        }
      }
      if (
        event.status !== 'completed' &&
        targetRef.current !== 'summary' &&
        targetRef.current !== 'continuation' &&
        !(targetRef.current === 'original' && streamText.current) &&
        previousAnswer.current
      ) {
        const previous = previousAnswer.current
        setOriginal(previous.original)
        setShort(previous.short)
        setExample(previous.example)
        setShowShort(previous.showShort)
        setLastQuestion(previous.question)
        setLastWasScreenshot(previous.screenshot)
        setFallback(previous.fallback)
        setOutputLimited(previous.outputLimited)
        if (previous.screenshot && targetRef.current === 'original') setLastScreenshotId(null)
      }
      if (event.metrics) setLatency(event.metrics)
      if (targetRef.current !== 'summary') {
        setResponseStatus(
          event.status === 'completed' ? 'Ready' : event.status === 'cancelled' ? 'Cancelled' : 'Failed',
        )
      }
      if (event.status === 'cancelled') setNotice('Answer generation cancelled.')
      if (event.status === 'error') {
        setNotice(event.error || 'Answer generation failed.')
        if (
          targetRef.current === 'original' &&
          !streamText.current &&
          pendingRequest.current &&
          !pendingRequest.current.screenshot
        ) {
          const { question: failedQuestion, mode: failedMode, tier: failedTier } = pendingRequest.current
          setRetryText({ question: failedQuestion, mode: failedMode, tier: failedTier })
        }
      }
      setMeetingRefresh((value) => value + 1)
    })
    const removeHotkey = api.onHotkeyTriggered((event) => hotkeyHandler.current(event))
    return () => {
      removeChunk()
      removeDone()
      removeHotkey()
    }
  }, [setContextTurns, setContextWarning, setLastQuestion, setLastScreenshotId, setLastWasScreenshot, setNotice])

  const startQueuedRequest = useEffectEvent((value: string) => {
    void startRequest(false, value)
  })
  useEffect(() => {
    if (!pendingQuestion || streaming || requestId.current || audioSource === 'combined') return
    if (!autoAnswer) return
    startQueuedRequest(pendingQuestion)
  }, [pendingQuestion, streaming, audioSource, autoAnswer])

  async function startOperation(
    target: StreamTarget,
    operation: (id: string) => Promise<void>,
    onReady?: () => void,
    onInitFailure?: () => void,
  ) {
    let id: string
    try {
      id = crypto.randomUUID()
    } catch (error) {
      if (target !== 'summary' && requestId.current === null) setResponseStatus('Failed')
      setNotice(
        error instanceof Error ? `Unable to start the AI request: ${error.message}` : 'Unable to start the AI request.',
      )
      onInitFailure?.()
      return
    }
    onReady?.()
    setRetryText(null)
    if (requestId.current && targetRef.current === 'continuation' && streamText.current) {
      const continued = `${continuationBase.current}\n\n${streamText.current}`
      if (currentHistoryId.current)
        useCopilotStore.getState().updateAnswer(currentHistoryId.current, { answer: continued, outputLimited: true })
      if (previousAnswer.current) previousAnswer.current.original = continued
    }
    const superseded = requestId.current && targetRef.current !== 'summary' ? previousAnswer.current : null
    requestId.current = id
    targetRef.current = target
    if (target !== 'summary') {
      previousAnswer.current = superseded ?? {
        original,
        short,
        example,
        showShort,
        question: lastQuestion.current,
        screenshot: lastWasScreenshot.current,
        fallback,
        outputLimited,
      }
      if (superseded) {
        setOriginal(superseded.original)
        setShort(superseded.short)
        setExample(superseded.example)
        setShowShort(superseded.showShort)
        setLastQuestion(superseded.question)
        setLastWasScreenshot(superseded.screenshot)
      }
    }
    activeFallback.current = undefined
    setRecoveryStatus(undefined)
    firstChunk.current = true
    streamText.current = ''
    streamOutputLimited.current = false
    if (target === 'original' || target === 'continuation') {
      setOutputLimited(false)
      if (target === 'continuation') setContextWarning('')
    }
    setStreamTarget(target)
    if (target === 'summary') setSummary('')
    setLatency({})
    setNotice('')
    setStreaming(true)
    if (target !== 'summary') setResponseStatus('Generating')
    try {
      await operation(id)
    } catch (error) {
      if (requestId.current !== id) return
      requestId.current = null
      setStreaming(false)
      setRecoveryStatus(undefined)
      if (target === 'continuation') setOutputLimited(true)
      else if (target === 'original' && previousAnswer.current) setOutputLimited(previousAnswer.current.outputLimited)
      if (target !== 'summary') setResponseStatus('Failed')
      setNotice(error instanceof Error ? error.message : 'Unable to start the AI request.')
    }
  }

  async function startRequest(
    screenshot: boolean,
    text: string,
    capture?: ScreenshotRequest['capture'],
    selectedTier = tier,
    prioritizeCurrent = false,
    selectedMode = mode,
  ) {
    const api = window.copilotAPI
    if (!api) {
      setNotice('AI requests require the desktop app.')
      return
    }
    if (!screenshot && !text.trim()) {
      setNotice('Enter or select an interview question first.')
      return
    }
    if (!screenshot && text.length > MAX_QUESTION_CHARS) {
      setNotice(
        `Questions can contain at most ${MAX_QUESTION_CHARS.toLocaleString()} characters. Shorten this question.`,
      )
      return
    }
    setSettingsOpen(false)
    changeHudState('expanded')
    setTab('live')
    await startOperation(
      'original',
      (id) => {
        if (!screenshot) {
          if (pendingQuestionsRef.current[0] === text) {
            pendingQuestionsRef.current = pendingQuestionsRef.current.slice(1)
            setPendingQuestions(pendingQuestionsRef.current)
          }
          setLastScreenshotId(null)
          let transcriptContext =
            audioSource === 'system'
              ? useCopilotStore
                  .getState()
                  .contextSegments.map((segment) => segment.text)
                  .join(' ')
              : ''
          const currentQuestion = text.trim()
          if (currentQuestion && transcriptContext.endsWith(currentQuestion))
            transcriptContext = transcriptContext.slice(0, -currentQuestion.length).trim()
          let shortened = false
          if (transcriptContext.length > MAX_TRANSCRIPT_CONTEXT_CHARS) {
            transcriptContext = transcriptContext.slice(-MAX_TRANSCRIPT_CONTEXT_CHARS)
            shortened = true
          }
          if (shortened) setContextWarning('Older transcript context was shortened; the current question is unchanged.')
          return api.startTextStream({
            requestId: id,
            question: text,
            mode: selectedMode,
            ultraFast: selectedTier === 'fast',
            tier: selectedTier,
            answerLength,
            ...(contextTurns.current.length ? { contextTurns: [...contextTurns.current] } : {}),
            ...(transcriptContext ? { transcriptContext } : {}),
          })
        }
        if (capture?.kind !== 'previous') setLastScreenshotId(id)
        return api.analyzeScreenshot({
          requestId: id,
          mode: selectedMode,
          capture,
          answerLength,
          tier: capture?.kind === 'previous' ? 'deep' : undefined,
        })
      },
      () => {
        const current = pendingRequest.current
        if (
          prioritizeCurrent &&
          requestId.current &&
          targetRef.current === 'original' &&
          current &&
          streamText.current
        ) {
          const answer = streamText.current
          useCopilotStore.getState().addAnswer({
            id: requestId.current,
            question: current.question,
            answer,
            shortAnswer: '',
            example: '',
            mode: current.mode,
            tier: current.tier,
            screenshot: current.screenshot,
            interrupted: true,
            fallback: activeFallback.current,
            outputLimited: streamOutputLimited.current,
            timestamp: new Date().toISOString(),
          })
          currentHistoryId.current = requestId.current
          setHistoryIndex(useCopilotStore.getState().answerHistory.length - 1)
          previousAnswer.current = {
            original: answer,
            short: '',
            example: '',
            showShort: false,
            question: current.question,
            screenshot: current.screenshot,
            fallback: activeFallback.current,
            outputLimited: streamOutputLimited.current,
          }
        }
        pendingRequest.current = {
          question: screenshot ? 'The question in the analyzed screenshot; use the answer as context.' : text,
          screenshot,
          mode: selectedMode,
          tier: selectedTier,
        }
      },
      prioritizeCurrent ? () => enqueueQuestion(text) : undefined,
    )
  }

  function continueAnswer() {
    const api = window.copilotAPI
    if (!api || !lastQuestion.current || !original || requestId.current) return
    if (original.length > MAX_CONTEXT_ANSWER_CHARS) {
      setNotice('This answer is too long to continue. Ask a focused follow-up instead.')
      return
    }
    if (lastWasScreenshot.current && !lastScreenshotId.current) {
      setNotice('The original screenshot is no longer available. Capture it again to continue.')
      return
    }
    const previous = original
    const historyEntry = useCopilotStore.getState().answerHistory.find((item) => item.id === currentHistoryId.current)
    const selectedTier = historyEntry?.tier ?? tier
    const selectedMode = historyEntry?.mode ?? mode
    setShowShort(false)
    void startOperation(
      'continuation',
      (id) =>
        lastWasScreenshot.current && lastScreenshotId.current
          ? api.analyzeScreenshot({
              requestId: id,
              mode: selectedMode,
              answerLength,
              capture: { kind: 'previous', requestId: lastScreenshotId.current },
              continuation: previous,
            })
          : api.startTextStream({
              requestId: id,
              question: lastQuestion.current,
              mode: selectedMode,
              ultraFast: selectedTier === 'fast',
              tier: selectedTier,
              answerLength,
              contextTurns:
                contextTurns.current.at(-1)?.question === lastQuestion.current
                  ? contextTurns.current.slice(0, -1)
                  : contextTurns.current,
              continuation: previous,
            }),
      () => {
        continuationBase.current = previous
      },
    )
  }

  function rewrite(variant?: 'another-example') {
    const api = window.copilotAPI
    if (!api) {
      setNotice('AI requests require the desktop app.')
      return
    }
    if (!lastQuestion.current || !original) {
      setNotice('Generate an answer before rewriting it.')
      return
    }
    const currentAnswer = variant ? [original, short, example].filter(Boolean).join('\n\n') : original
    void startOperation(variant ? 'example' : 'short', (id) =>
      api.condenseAnswerWithExample({
        requestId: id,
        originalQuestion: lastQuestion.current,
        longAnswer: currentAnswer,
        variant,
      }),
    )
  }

  function run(action: () => Promise<unknown>) {
    void action().catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Operation failed.'))
  }
  function desktopAction(action: (api: NonNullable<Window['copilotAPI']>) => Promise<unknown>) {
    const api = window.copilotAPI
    if (!api) {
      setNotice('This action requires the desktop app.')
      return
    }
    run(() => action(api))
  }
  function clearTranscript() {
    stt.clearTranscript()
    pendingQuestionsRef.current = []
    setPendingQuestions([])
    setQueueWarning('')
    const autoQuestion = lastAutoQuestion.current
    lastAutoQuestion.current = null
    if (autoQuestion !== null) setQuestion((current) => (current === autoQuestion ? '' : current))
  }
  function clearAnswer() {
    const aborting = requestId.current !== null && targetRef.current !== 'summary'
    if (aborting) requestId.current = null
    pendingRequest.current = null
    previousAnswer.current = null
    currentHistoryId.current = null
    setLastQuestion('')
    setLastWasScreenshot(false)
    setLastScreenshotId(null)
    setOriginal('')
    setShort('')
    setExample('')
    setShowShort(false)
    setFallback(undefined)
    setOutputLimited(false)
    setRetryText(null)
    setRecoveryStatus(undefined)
    setHistoryIndex(history.length)
    setAnswerLocked(false)
    setLatency({})
    setResponseStatus('Waiting')
    setNotice('Answer cleared. History and conversation context are unchanged.')
    if (aborting) {
      const api = window.copilotAPI
      if (!api) {
        setStreaming(false)
        setNotice('Answer cleared, but the AI request could not be cancelled.')
        return
      }
      void api
        .abortStream()
        .catch((error: unknown) =>
          setNotice(
            error instanceof Error
              ? `Unable to cancel the AI request: ${error.message}`
              : 'Unable to cancel the AI request.',
          ),
        )
        .finally(() => {
          if (requestId.current === null) setStreaming(false)
        })
    }
  }
  function changeProfile(command: ProfileCommand) {
    desktopAction(async (api) => {
      const data = await api.manageProfiles(command)
      setProfileData(data)
      if (command.action === 'set-active-prompt') {
        const prompt = data.prompts.find((item) => item.id === data.activePromptId)
        if (prompt) setTier(prompt.preferredTier)
      }
    })
  }
  function answerBufferedQuestion(fallbackToTyped: boolean) {
    void stt
      .answerNow()
      .then((handled) => {
        if (handled) return
        if (fallbackToTyped) void startRequest(false, pendingQuestion || question)
        else setNotice('No pending speech question is ready to answer.')
      })
      .catch((error: unknown) =>
        setNotice(error instanceof Error ? error.message : 'Unable to answer the speech question.'),
      )
  }
  useLayoutEffect(() => {
    hotkeyHandler.current = (event) => {
      if (event.action === 'collapse') {
        setSettingsOpen(false)
        setCaptureOpen(false)
        changeHudState('pill')
      }
      if (event.action === 'answer') {
        if (audio.active) answerBufferedQuestion(true)
        else void startRequest(false, pendingQuestion || question)
      }
      if (event.action === 'screenshot') void startRequest(true, '')
      if (event.action === 'pause-audio' && audio.active) audio.setPaused(!audioPaused)
      if (event.action === 'lock-answer') setAnswerLocked((locked) => !locked)
      if (event.action === 'condense') {
        setTab('live')
        rewrite()
      }
      if (event.action === 'click-through') {
        setClickThrough(Boolean(event.enabled))
        setNotice(
          event.enabled
            ? 'Click-through is on. Use its configured shortcut to restore interaction.'
            : 'Click-through is off.',
        )
      }
    }
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSettingsOpen(false)
        setCaptureOpen(false)
        changeHudState('pill')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [changeHudState])

  const sections = answerSections(original)
  const displayedAnswer = [
    showShort ? short : sections.detailed,
    example ? `### Another project example\n\n${example}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  const liveStreaming = streaming && streamTarget !== 'summary'
  return (
    <main
      className="hud"
      onPaste={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('input, textarea, [contenteditable="true"]')) return
        if (Array.from(event.clipboardData.items).some((item) => item.type.startsWith('image/'))) {
          event.preventDefault()
          void startRequest(true, '', { kind: 'clipboard' })
        }
      }}
    >
      <CompactPillBar
        state={hudState}
        audio={audio.active}
        audioSource={audioSource}
        sttStatus={stt.sttStatus}
        pending={audio.pending}
        thinking={streaming}
        notice={notice || queueWarning || contextWarning}
        profiles={profileData?.profiles ?? []}
        activeProfileId={profileData?.activeProfileId ?? null}
        tier={tier}
        onProfile={(id) => changeProfile({ action: 'set-active-profile', id })}
        onTier={setTier}
        onStartAudio={() => audio.start(audioSource)}
        onStopAudio={() => run(audio.stop)}
        onPauseAudio={audio.setPaused}
        onClearTranscript={clearTranscript}
        onAsk={(value) => {
          lastAutoQuestion.current = null
          setQuestion(value)
          void startRequest(false, value)
        }}
        onScreenshot={() => void startRequest(true, '')}
        onSettings={() => {
          setTab('live')
          setSettingsOpen(true)
          changeHudState('drawer')
        }}
        onNotes={() => {
          setSettingsOpen(false)
          setTab('meeting')
          changeHudState('drawer')
        }}
        onToggle={() => {
          setSettingsOpen(false)
          changeHudState(hudState === 'pill' ? 'expanded' : 'pill')
        }}
        onDismissNotice={() => {
          if (notice) setNotice('')
          else if (queueWarning) setQueueWarning('')
          else setContextWarning('')
        }}
      />
      {hudState === 'drawer' && (
        <>
          <OverlayHeader
            audio={audio.active}
            stt={stt.sttStatus}
            llm={streaming}
            ttftMs={latency.ttftMs}
            opacity={opacity}
            clickThrough={clickThrough}
            tier={tier}
            onTier={setTier}
            language={language}
            onLanguage={setLanguage}
            languageLocked={audio.active || audio.pending}
            profiles={profileData?.profiles ?? []}
            activeProfileId={profileData?.activeProfileId ?? null}
            onProfile={(id) => changeProfile({ action: 'set-active-profile', id })}
            onOpacity={(value) =>
              desktopAction(async (api) => {
                await api.setOverlayOpacity(value)
                setOpacity(value)
              })
            }
            onClickThrough={() =>
              desktopAction(async (api) => {
                setClickThrough(await api.toggleClickThrough())
              })
            }
            onHide={() => desktopAction((api) => api.hideOverlay())}
            onSettings={() => setSettingsOpen((value) => !value)}
            onClose={() => desktopAction((api) => api.closeWindow())}
          />
          <div className="hud-body">
            <nav className="workspace-tabs" aria-label="Workspace">
              <button aria-pressed={tab === 'live'} onClick={() => setTab('live')}>
                Live Q&amp;A
              </button>
              <button aria-pressed={tab === 'meeting'} onClick={() => setTab('meeting')}>
                Meeting Notes
              </button>
              <button onClick={() => setSettingsOpen(true)}>Profiles &amp; Prompts</button>
            </nav>
            {tab === 'live' ? (
              <>
                <LiveTranscriptBar
                  question={question}
                  onQuestion={(value) => {
                    lastAutoQuestion.current = null
                    setQuestion(value)
                  }}
                  onSubmit={() => void startRequest(false, question)}
                  audioActive={audio.active}
                  audioPending={audio.pending}
                  audioSource={audioSource}
                  microphones={audio.microphones}
                  microphoneId={audio.microphoneId}
                  onMicrophone={audio.setMicrophoneId}
                  onRefreshMicrophones={() => void audio.refreshMicrophones()}
                  onAudioSource={(source) => {
                    setAudioSource(source)
                    if (source === 'combined') useCopilotStore.getState().setAutoAnswer(false)
                  }}
                  onStartAudio={() => audio.start(audioSource)}
                  onStopAudio={() => run(audio.stop)}
                  onClearTranscript={clearTranscript}
                  onAnswerNow={() => answerBufferedQuestion(false)}
                />
                <div className="mode-header">
                  <span>ANSWER STYLE</span>
                </div>
                <ModeSelector mode={mode} onChange={setMode} />
                <div className="prompt-pills" role="group" aria-label="Custom prompts">
                  <button
                    aria-pressed={!profileData?.activePromptId}
                    onClick={() => changeProfile({ action: 'set-active-prompt', id: null })}
                  >
                    No prompt
                  </button>
                  {profileData?.prompts.map((prompt) => (
                    <button
                      key={prompt.id}
                      aria-pressed={prompt.id === profileData.activePromptId}
                      onClick={() => changeProfile({ action: 'set-active-prompt', id: prompt.id })}
                    >
                      {prompt.name}
                    </button>
                  ))}
                </div>
                <div className="capture-buttons quick-capture">
                  <button onClick={() => void startRequest(true, '')}>Capture display</button>
                  <button onClick={() => setCaptureOpen(true)}>Region / window</button>
                  <button onClick={() => void startRequest(true, '', { kind: 'clipboard' })}>Paste image</button>
                </div>
              </>
            ) : (
              <MeetingNotes
                refreshKey={meetingRefresh}
                summary={summary}
                streaming={streaming && streamTarget === 'summary'}
                onSummary={() => {
                  const api = window.copilotAPI
                  if (!api) {
                    setNotice('This action requires the desktop app.')
                    return
                  }
                  void startOperation('summary', (id) => api.generateSessionSummary(id))
                }}
                onStop={() => desktopAction((api) => api.abortStream())}
                onNotice={setNotice}
              />
            )}
            {notice && (
              <div role="status" className="notice">
                <span>{notice}</span>
                <button aria-label="Dismiss notification" onClick={() => setNotice('')}>
                  ×
                </button>
              </div>
            )}
            <p className="privacy">
              Audio goes to Deepgram when started. Questions and context go to AI providers; screenshots and meeting
              summaries go to Gemini.
            </p>
          </div>
          <SettingsDrawer
            open={settingsOpen}
            onClose={() => {
              setSettingsOpen(false)
              changeHudState('pill')
            }}
            onNotice={setNotice}
            notice={notice}
            profileData={profileData}
            onProfileData={setProfileData}
            autoLock={autoLock}
            onAutoLock={setAutoLock}
          />
          {captureOpen && (
            <CaptureChooser
              onClose={() => setCaptureOpen(false)}
              onError={setNotice}
              onChoose={(capture) => {
                setCaptureOpen(false)
                void startRequest(true, '', capture)
              }}
            />
          )}
        </>
      )}
      {hudState === 'expanded' && (
        <div className="expanded-body">
          {notice && (
            <div role="status" className="notice">
              <span>{notice}</span>
              <button aria-label="Dismiss notification" onClick={() => setNotice('')}>
                ×
              </button>
            </div>
          )}
          {queueWarning && (
            <div role="status" className="notice">
              <span>{queueWarning}</span>
              <button aria-label="Dismiss queue warning" onClick={() => setQueueWarning('')}>
                ×
              </button>
            </div>
          )}
          {contextWarning && (
            <div role="status" className="notice">
              <span>{contextWarning}</span>
              <button aria-label="Dismiss context warning" onClick={() => setContextWarning('')}>
                ×
              </button>
            </div>
          )}
          {pendingQuestion && (
            <div role="status" className="notice">
              <span>
                New question detected: {pendingQuestion}
                {pendingQuestions.length > 1 ? ` (${pendingQuestions.length} queued)` : ''}
              </span>
              <button onClick={() => void startRequest(false, pendingQuestion)}>Answer This</button>
            </div>
          )}
          {recoveryStatus && (
            <div role="status" className="notice">
              {recoveryStatus === 'gemini-fallback' ? 'Trying Gemini fallback' : 'Trying Groq Fast recovery'}
            </div>
          )}
          <div className="expanded-title">
            <strong>{displayQuestion || 'Answer'}</strong>
            {fallback && (
              <span>
                {fallback === 'groq-fast'
                  ? 'Groq Fast fallback'
                  : fallback === 'groq-fast-recovery'
                    ? 'Groq Fast recovery'
                    : 'Gemini fallback'}
              </span>
            )}
            <button disabled={!original && !short && !example && !liveStreaming} onClick={clearAnswer}>
              Clear answer
            </button>
            <button
              disabled={streaming || (!hasContextTurns && transcriptContextCount === 0)}
              onClick={() => {
                setContextTurns([])
                useCopilotStore.getState().clearTranscriptContext()
                setNotice('Conversation context cleared for future questions.')
              }}
            >
              Clear context
            </button>
            <button disabled={!audio.active} onClick={() => audio.setPaused(!audioPaused)}>
              {audioPaused ? 'Resume listening' : 'Pause listening'}
            </button>
            <button
              aria-pressed={answerLocked}
              title="Automatic follow-ups replace the answer after new text arrives, even when locked."
              onClick={() => setAnswerLocked(!answerLocked)}
            >
              {answerLocked ? 'Unlock Answer' : 'Lock Answer'}
            </button>
            <label title="Automatic follow-ups still start after the current response finishes.">
              <input type="checkbox" checked={autoLock} onChange={(event) => setAutoLock(event.target.checked)} />{' '}
              Auto-lock
            </label>
            <button
              disabled={streaming || historyIndex <= 0}
              onClick={() => {
                const index = historyIndex - 1
                const entry = history[index]
                if (!entry) return
                setHistoryIndex(index)
                setOriginal(entry.answer)
                setShort(entry.shortAnswer)
                setExample(entry.example)
                setShowShort(false)
                setResponseStatus(entry.interrupted ? 'Interrupted' : 'Ready')
                setFallback(entry.fallback)
                setOutputLimited(Boolean(entry.outputLimited))
                currentHistoryId.current = entry.id
                setLastQuestion(entry.question)
                setLastWasScreenshot(entry.screenshot)
                if (entry.id !== lastScreenshotId.current) setLastScreenshotId(null)
              }}
            >
              Prev
            </button>
            <span>
              {historyIndex >= 0 && historyIndex < history.length ? historyIndex + 1 : 0}/{history.length}
            </span>
            <button
              disabled={streaming || historyIndex < 0 || historyIndex >= history.length - 1}
              onClick={() => {
                const index = historyIndex + 1
                const entry = history[index]
                if (!entry) return
                setHistoryIndex(index)
                setOriginal(entry.answer)
                setShort(entry.shortAnswer)
                setExample(entry.example)
                setShowShort(false)
                setResponseStatus(entry.interrupted ? 'Interrupted' : 'Ready')
                setFallback(entry.fallback)
                setOutputLimited(Boolean(entry.outputLimited))
                currentHistoryId.current = entry.id
                setLastQuestion(entry.question)
                setLastWasScreenshot(entry.screenshot)
                if (entry.id !== lastScreenshotId.current) setLastScreenshotId(null)
              }}
            >
              Next
            </button>
            {latency.ttftMs !== undefined && <span>{Math.round(latency.ttftMs)}ms TTFT</span>}
            <button
              disabled={!original}
              onClick={() => {
                const text = [sections.short, displayedAnswer].filter(Boolean).join('\n\n')
                void navigator.clipboard
                  .writeText(text)
                  .then(() => setNotice('Answer copied.'))
                  .catch((error: unknown) => {
                    setNotice(
                      error instanceof Error ? `Unable to copy answer: ${error.message}` : 'Unable to copy answer.',
                    )
                  })
              }}
            >
              Copy
            </button>
            <button onClick={() => changeHudState('pill')}>Collapse ▲</button>
          </div>
          {sections.short && (
            <section className="quick-answer">
              <strong>⚡ Quick Speak</strong>
              <ReactMarkdown>{sections.short}</ReactMarkdown>
            </section>
          )}
          {retryText && (
            <div className="notice">
              <span>No answer was received.</span>
              <button
                type="button"
                disabled={liveStreaming}
                onClick={() =>
                  void startRequest(false, retryText.question, undefined, retryText.tier, false, retryText.mode)
                }
              >
                Retry question
              </button>
            </div>
          )}
          <AnswerStreamPanel
            answer={displayedAnswer}
            status={responseStatus}
            streaming={liveStreaming}
            canCondense={Boolean(displayQuestion && original)}
            outputLimited={outputLimited}
            canContinue={!liveStreaming && !showShort && (!displayWasScreenshot || screenshotAvailable)}
            onContinue={continueAnswer}
            onCondense={() => rewrite()}
            onAnother={() => rewrite('another-example')}
            canDeepen={Boolean(displayQuestion && original && (!displayWasScreenshot || screenshotAvailable))}
            onDeepen={() => {
              setTier('deep')
              if (lastWasScreenshot.current && lastScreenshotId.current)
                void startRequest(true, '', { kind: 'previous', requestId: lastScreenshotId.current }, 'deep')
              else void startRequest(false, lastQuestion.current, undefined, 'deep')
            }}
            hasShort={Boolean(short)}
            showShort={showShort}
            onToggle={() => setShowShort((value) => !value)}
            onStop={() => desktopAction((api) => api.abortStream())}
            onExport={() =>
              desktopAction(async (api) => {
                if (await api.exportSession()) setNotice('Session exported.')
              })
            }
          />
        </div>
      )}
    </main>
  )
}

export default App
