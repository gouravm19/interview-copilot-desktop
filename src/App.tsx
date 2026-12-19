import { useEffect, useRef, useState } from 'react'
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
import { useDeepgramStream } from './hooks/useDeepgramStream'
import { useSystemAudio } from './hooks/useSystemAudio'
import { useCopilotStore } from './store/useCopilotStore'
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
  TranscriptionLanguage,
} from './types/ipc'
import './App.css'

type StreamTarget = 'original' | 'short' | 'example' | 'summary'
type Tab = 'live' | 'meeting'

function App() {
  const [mode, setMode] = useState<AnswerMode>('concise')
  const [question, setQuestion] = useState('')
  const [notice, setNotice] = useState('')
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
  const [streamTarget, setStreamTarget] = useState<StreamTarget>('original')
  const [responseStatus, setResponseStatus] = useState('Waiting')
  const [latency, setLatency] = useState<Partial<LatencyTelemetry>>({})
  const [answerLocked, setAnswerLocked] = useState(false)
  const [autoLock, setAutoLock] = useState(true)
  const [pendingQuestions, setPendingQuestions] = useState<string[]>([])
  const pendingQuestion = pendingQuestions[0] ?? ''
  const [historyIndex, setHistoryIndex] = useState(-1)
  const history = useCopilotStore((state) => state.answerHistory)
  const audioPaused = useCopilotStore((state) => state.audioPaused)
  const autoAnswer = useCopilotStore((state) => state.autoAnswer)
  const requestId = useRef<string | null>(null)
  const targetRef = useRef<StreamTarget>('original')
  const firstChunk = useRef(false)
  const streamText = useRef('')
  const currentHistoryId = useRef<string | null>(null)
  const pendingRequest = useRef<{ question: string; screenshot: boolean; mode: AnswerMode; tier: ModelTier } | null>(
    null,
  )
  const contextTurns = useRef<Array<{ question: string; answer: string }>>([])
  const screenshotContext = useRef(false)
  const previousAnswer = useRef<{
    original: string
    short: string
    example: string
    showShort: boolean
    question: string
    screenshot: boolean
  } | null>(null)
  const autoLockRef = useRef(autoLock)
  autoLockRef.current = autoLock
  const lastQuestion = useRef('')
  const lastAutoQuestion = useRef<string | null>(null)
  const lastWasScreenshot = useRef(false)
  const lastScreenshotId = useRef<string | null>(null)
  const hotkeyHandler = useRef<(event: HotkeyEvent) => void>(() => {})

  function changeHudState(state: HudState) {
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
  }

  const stt = useDeepgramStream((value) => {
    lastAutoQuestion.current = value
    setQuestion(value)
    if (requestId.current || streaming || audioSource === 'combined') {
      setPendingQuestions((questions) => [...questions, value])
      return
    }
    void startRequest(false, value)
  }, setNotice)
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
      if (!chunk.text) return
      const isFirst = firstChunk.current
      firstChunk.current = false
      if (targetRef.current === 'original' && isFirst) {
        setShort('')
        setExample('')
        setShowShort(false)
        if (pendingRequest.current) {
          lastQuestion.current = pendingRequest.current.question
          lastWasScreenshot.current = pendingRequest.current.screenshot
        }
      }
      if (targetRef.current === 'short' && isFirst) setShowShort(true)
      streamText.current = chunk.replace || isFirst ? chunk.text : streamText.current + chunk.text
      const append = (previous: string) => (chunk.replace || isFirst ? chunk.text : previous + chunk.text)
      if (targetRef.current === 'original') setOriginal(append)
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
          ttftMs: event.metrics?.ttftMs,
          timestamp: new Date().toISOString(),
        })
        const turn = { question: completedQuestion.slice(0, 2000), answer: streamText.current.slice(0, 12000) }
        if (screenshot) {
          contextTurns.current = [turn]
          screenshotContext.current = true
        } else if (screenshotContext.current && contextTurns.current.length) {
          contextTurns.current = [contextTurns.current[0], ...[...contextTurns.current.slice(1), turn].slice(-3)]
        } else {
          contextTurns.current = [...contextTurns.current, turn].slice(-4)
        }
        setHistoryIndex(useCopilotStore.getState().answerHistory.length - 1)
        currentHistoryId.current = event.requestId
        if (autoLockRef.current) setAnswerLocked(true)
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
      if (event.status !== 'completed' && targetRef.current !== 'summary' && previousAnswer.current) {
        const previous = previousAnswer.current
        setOriginal(previous.original)
        setShort(previous.short)
        setExample(previous.example)
        setShowShort(previous.showShort)
        lastQuestion.current = previous.question
        lastWasScreenshot.current = previous.screenshot
        if (previous.screenshot && targetRef.current === 'original') lastScreenshotId.current = null
      }
      if (event.metrics) setLatency(event.metrics)
      if (targetRef.current !== 'summary') {
        setResponseStatus(
          event.status === 'completed' ? 'Ready' : event.status === 'cancelled' ? 'Cancelled' : 'Failed',
        )
      }
      if (event.status === 'cancelled') setNotice('Answer generation cancelled.')
      if (event.status === 'error') setNotice(event.error || 'Answer generation failed.')
      setMeetingRefresh((value) => value + 1)
    })
    const removeHotkey = api.onHotkeyTriggered((event) => hotkeyHandler.current(event))
    return () => {
      removeChunk()
      removeDone()
      removeHotkey()
    }
  }, [])

  useEffect(() => {
    if (!pendingQuestion || streaming || requestId.current || audioSource === 'combined') return
    if (!autoAnswer) return
    void startRequest(false, pendingQuestion)
  }, [pendingQuestion, streaming, audioSource, autoAnswer])

  async function startOperation(target: StreamTarget, operation: (id: string) => Promise<void>) {
    let id: string
    try {
      id = crypto.randomUUID()
    } catch (error) {
      if (target !== 'summary' && requestId.current === null) setResponseStatus('Failed')
      setNotice(
        error instanceof Error ? `Unable to start the AI request: ${error.message}` : 'Unable to start the AI request.',
      )
      return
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
      }
      if (superseded) {
        setOriginal(superseded.original)
        setShort(superseded.short)
        setExample(superseded.example)
        setShowShort(superseded.showShort)
        lastQuestion.current = superseded.question
        lastWasScreenshot.current = superseded.screenshot
      }
    }
    firstChunk.current = true
    streamText.current = ''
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
      if (target !== 'summary') setResponseStatus('Failed')
      setNotice(error instanceof Error ? error.message : 'Unable to start the AI request.')
    }
  }

  async function startRequest(
    screenshot: boolean,
    text: string,
    capture?: ScreenshotRequest['capture'],
    selectedTier = tier,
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
    setSettingsOpen(false)
    changeHudState('expanded')
    pendingRequest.current = {
      question: screenshot ? 'The question in the analyzed screenshot; use the answer as context.' : text,
      screenshot,
      mode,
      tier: selectedTier,
    }
    if (!screenshot) setPendingQuestions((questions) => (questions[0] === text ? questions.slice(1) : questions))
    setTab('live')
    await startOperation('original', (id) => {
      if (!screenshot) {
        lastScreenshotId.current = null
        return api.startTextStream({
          requestId: id,
          question: text,
          mode,
          ultraFast: selectedTier === 'fast',
          tier: selectedTier,
          ...(contextTurns.current.length ? { contextTurns: [...contextTurns.current] } : {}),
        })
      }
      if (capture?.kind !== 'previous') lastScreenshotId.current = id
      return api.analyzeScreenshot({
        requestId: id,
        mode,
        capture,
        tier: capture?.kind === 'previous' ? 'deep' : undefined,
      })
    })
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
    setPendingQuestions([])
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
    lastQuestion.current = ''
    lastWasScreenshot.current = false
    lastScreenshotId.current = null
    setOriginal('')
    setShort('')
    setExample('')
    setShowShort(false)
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
  hotkeyHandler.current = (event) => {
    if (event.action === 'collapse') {
      setSettingsOpen(false)
      setCaptureOpen(false)
      changeHudState('pill')
    }
    if (event.action === 'answer') void startRequest(false, pendingQuestion || question)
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
  }, [])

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
        notice={notice}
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
        onDismissNotice={() => setNotice('')}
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
                  onAudioSource={(source) => {
                    setAudioSource(source)
                    if (source === 'combined') useCopilotStore.getState().setAutoAnswer(false)
                  }}
                  onStartAudio={() => audio.start(audioSource)}
                  onStopAudio={() => run(audio.stop)}
                  onClearTranscript={clearTranscript}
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
          {pendingQuestion && (
            <div role="status" className="notice">
              <span>
                New question detected: {pendingQuestion}
                {pendingQuestions.length > 1 ? ` (${pendingQuestions.length} queued)` : ''}
              </span>
              <button onClick={() => void startRequest(false, pendingQuestion)}>Answer This</button>
            </div>
          )}
          <div className="expanded-title">
            <strong>{lastQuestion.current || 'Answer'}</strong>
            <button disabled={!original && !short && !example && !liveStreaming} onClick={clearAnswer}>
              Clear answer
            </button>
            <button
              disabled={streaming || contextTurns.current.length === 0}
              onClick={() => {
                contextTurns.current = []
                screenshotContext.current = false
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
                currentHistoryId.current = entry.id
                lastQuestion.current = entry.question
                lastWasScreenshot.current = entry.screenshot
                if (entry.id !== lastScreenshotId.current) lastScreenshotId.current = null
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
                currentHistoryId.current = entry.id
                lastQuestion.current = entry.question
                lastWasScreenshot.current = entry.screenshot
                if (entry.id !== lastScreenshotId.current) lastScreenshotId.current = null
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
          <AnswerStreamPanel
            answer={displayedAnswer}
            status={responseStatus}
            streaming={liveStreaming}
            canCondense={Boolean(lastQuestion.current && original)}
            onCondense={() => rewrite()}
            onAnother={() => rewrite('another-example')}
            canDeepen={Boolean(
              lastQuestion.current && original && (!lastWasScreenshot.current || lastScreenshotId.current),
            )}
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
