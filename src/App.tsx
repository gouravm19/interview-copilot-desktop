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
import type { AudioSource } from './hooks/useSystemAudio'
import type { AnswerMode, HotkeyEvent, HudState, LatencyTelemetry, ModelTier, ProfileCommand, ProfileData, ScreenshotRequest, TranscriptionLanguage } from './types/ipc'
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
  const requestId = useRef<string | null>(null)
  const targetRef = useRef<StreamTarget>('original')
  const lastQuestion = useRef('')
  const lastWasScreenshot = useRef(false)
  const lastScreenshotId = useRef<string | null>(null)
  const hotkeyHandler = useRef<(event: HotkeyEvent) => void>(() => {})

  function changeHudState(state: HudState) {
    const api = window.copilotAPI
    if (!api) { setNotice('Window controls require the desktop app.'); return }
    void api.setHudState(state).then(() => setHudState(state)).catch((error: unknown) => {
      setNotice(error instanceof Error ? error.message : 'Unable to resize the window.')
    })
  }

  const stt = useDeepgramStream((value) => {
    setQuestion(value)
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
    void api.getShortcutErrors().then((errors) => {
      if (errors.length) setNotice(`Shortcuts unavailable: ${errors.join(', ')}.`)
    }).catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Could not check global shortcuts.'))
    void api.manageProfiles({ action: 'list' }).then((data) => {
      setProfileData(data)
      const activePrompt = data.prompts.find((item) => item.id === data.activePromptId)
      if (activePrompt) setTier(activePrompt.preferredTier)
    }).catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Unable to load profiles.'))
    const removeChunk = api.onStreamChunk((chunk) => {
      if (chunk.requestId !== requestId.current) return
      const append = (previous: string) => chunk.replace ? chunk.text : previous + chunk.text
      if (targetRef.current === 'original') setOriginal(append)
      else if (targetRef.current === 'short') setShort(append)
      else if (targetRef.current === 'example') setExample(append)
      else setSummary(append)
      if (chunk.ttftMs !== null) setLatency({ ttftMs: chunk.ttftMs })
    })
    const removeDone = api.onStreamDone((event) => {
      if (event.requestId !== requestId.current) return
      requestId.current = null
      setStreaming(false)
      if (event.metrics) setLatency(event.metrics)
      if (targetRef.current !== 'summary') {
        setResponseStatus(event.status === 'completed' ? 'Ready' : event.status === 'cancelled' ? 'Cancelled' : 'Failed')
        if (targetRef.current === 'short' && event.status !== 'completed') setShowShort(false)
      }
      if (event.status === 'cancelled') setNotice('Answer generation cancelled.')
      if (event.status === 'error') setNotice(event.error || 'Answer generation failed.')
      setMeetingRefresh((value) => value + 1)
    })
    const removeHotkey = api.onHotkeyTriggered((event) => hotkeyHandler.current(event))
    return () => { removeChunk(); removeDone(); removeHotkey() }
  }, [])

  async function startOperation(target: StreamTarget, operation: (id: string) => Promise<void>) {
    let id: string
    try {
      id = crypto.randomUUID()
    } catch (error) {
      if (target !== 'summary' && requestId.current === null) setResponseStatus('Failed')
      setNotice(error instanceof Error ? `Unable to start the AI request: ${error.message}` : 'Unable to start the AI request.')
      return
    }
    requestId.current = id
    targetRef.current = target
    setStreamTarget(target)
    if (target === 'original') { setOriginal(''); setShort(''); setExample(''); setShowShort(false) }
    if (target === 'short') { setShort(''); setShowShort(true) }
    if (target === 'example') setExample((previous) => previous ? `${previous}\n\n` : '')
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
      if (target === 'short') setShowShort(false)
      setNotice(error instanceof Error ? error.message : 'Unable to start the AI request.')
    }
  }

  async function startRequest(screenshot: boolean, text: string, capture?: ScreenshotRequest['capture'], selectedTier = tier) {
    const api = window.copilotAPI
    if (!api) { setNotice('AI requests require the desktop app.'); return }
    if (!screenshot && !text.trim()) { setNotice('Enter or select an interview question first.'); return }
    setSettingsOpen(false)
    changeHudState('expanded')
    lastQuestion.current = screenshot ? 'The question in the analyzed screenshot; use the answer as context.' : text
    lastWasScreenshot.current = screenshot
    setTab('live')
    await startOperation('original', (id) => {
      if (!screenshot) return api.startTextStream({ requestId: id, question: text, mode, ultraFast: selectedTier === 'fast', tier: selectedTier })
      if (capture?.kind !== 'previous') lastScreenshotId.current = id
      return api.analyzeScreenshot({ requestId: id, mode, capture, tier: capture?.kind === 'previous' ? 'deep' : undefined })
    })
  }

  function rewrite(variant?: 'another-example') {
    const api = window.copilotAPI
    if (!api) { setNotice('AI requests require the desktop app.'); return }
    if (!lastQuestion.current || !original) { setNotice('Generate an answer before rewriting it.'); return }
    const currentAnswer = variant ? [original, short, example].filter(Boolean).join('\n\n') : original
    void startOperation(variant ? 'example' : 'short', (id) => api.condenseAnswerWithExample({
      requestId: id, originalQuestion: lastQuestion.current, longAnswer: currentAnswer, variant,
    }))
  }

  function run(action: () => Promise<unknown>) {
    void action().catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Operation failed.'))
  }
  function desktopAction(action: (api: NonNullable<Window['copilotAPI']>) => Promise<unknown>) {
    const api = window.copilotAPI
    if (!api) { setNotice('This action requires the desktop app.'); return }
    run(() => action(api))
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
    if (event.action === 'collapse') { setSettingsOpen(false); setCaptureOpen(false); changeHudState('pill') }
    if (event.action === 'answer') void startRequest(false, question)
    if (event.action === 'screenshot') void startRequest(true, '')
    if (event.action === 'condense') { setTab('live'); rewrite() }
    if (event.action === 'click-through') {
      setClickThrough(Boolean(event.enabled))
      setNotice(event.enabled ? 'Click-through is on. Use its configured shortcut to restore interaction.' : 'Click-through is off.')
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
  const displayedAnswer = [showShort ? short : sections.detailed, example ? `### Another project example\n\n${example}` : ''].filter(Boolean).join('\n\n')
  const liveStreaming = streaming && streamTarget !== 'summary'
  return <main className="hud" onPaste={(event) => {
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, [contenteditable="true"]')) return
    if (Array.from(event.clipboardData.items).some((item) => item.type.startsWith('image/'))) {
      event.preventDefault()
      void startRequest(true, '', { kind: 'clipboard' })
    }
  }}>
    <CompactPillBar state={hudState} audio={audio.active} audioSource={audioSource} sttStatus={stt.sttStatus} pending={audio.pending} thinking={streaming} notice={notice}
      profiles={profileData?.profiles ?? []} activeProfileId={profileData?.activeProfileId ?? null} tier={tier}
      onProfile={(id) => changeProfile({ action: 'set-active-profile', id })} onTier={setTier}
      onStartAudio={() => audio.start(audioSource)} onStopAudio={() => run(audio.stop)}
      onAsk={(value) => { setQuestion(value); void startRequest(false, value) }}
      onScreenshot={() => void startRequest(true, '')}
      onSettings={() => { setTab('live'); setSettingsOpen(true); changeHudState('drawer') }}
      onNotes={() => { setSettingsOpen(false); setTab('meeting'); changeHudState('drawer') }}
      onToggle={() => { setSettingsOpen(false); changeHudState(hudState === 'pill' ? 'expanded' : 'pill') }}
      onDismissNotice={() => setNotice('')} />
    {hudState === 'drawer' && <>
    <OverlayHeader
      audio={audio.active} stt={stt.sttStatus} llm={streaming} ttftMs={latency.ttftMs}
      opacity={opacity} clickThrough={clickThrough} tier={tier} onTier={setTier}
      language={language} onLanguage={setLanguage} languageLocked={audio.active || audio.pending}
      profiles={profileData?.profiles ?? []} activeProfileId={profileData?.activeProfileId ?? null}
      onProfile={(id) => changeProfile({ action: 'set-active-profile', id })}
      onOpacity={(value) => desktopAction(async (api) => { await api.setOverlayOpacity(value); setOpacity(value) })}
      onClickThrough={() => desktopAction(async (api) => { setClickThrough(await api.toggleClickThrough()) })}
      onHide={() => desktopAction((api) => api.hideOverlay())}
      onSettings={() => setSettingsOpen((value) => !value)}
      onClose={() => desktopAction((api) => api.closeWindow())}
    />
    <div className="hud-body">
      <nav className="workspace-tabs" aria-label="Workspace">
        <button aria-pressed={tab === 'live'} onClick={() => setTab('live')}>Live Q&amp;A</button>
        <button aria-pressed={tab === 'meeting'} onClick={() => setTab('meeting')}>Meeting Notes</button>
        <button onClick={() => setSettingsOpen(true)}>Profiles &amp; Prompts</button>
      </nav>
      {tab === 'live' ? <>
        <LiveTranscriptBar question={question} onQuestion={setQuestion} onSubmit={() => void startRequest(false, question)}
          audioActive={audio.active} audioPending={audio.pending} audioSource={audioSource} onAudioSource={setAudioSource}
          onStartAudio={() => audio.start(audioSource)} onStopAudio={() => run(audio.stop)} onClearTranscript={stt.clearTranscript} />
        <div className="mode-header"><span>ANSWER STYLE</span></div>
        <ModeSelector mode={mode} onChange={setMode} />
        <div className="prompt-pills" role="group" aria-label="Custom prompts">
          <button aria-pressed={!profileData?.activePromptId} onClick={() => changeProfile({ action: 'set-active-prompt', id: null })}>No prompt</button>
          {profileData?.prompts.map((prompt) => <button key={prompt.id} aria-pressed={prompt.id === profileData.activePromptId}
            onClick={() => changeProfile({ action: 'set-active-prompt', id: prompt.id })}>{prompt.name}</button>)}
        </div>
        <div className="capture-buttons quick-capture">
          <button onClick={() => void startRequest(true, '')}>Capture display</button>
          <button onClick={() => setCaptureOpen(true)}>Region / window</button>
          <button onClick={() => void startRequest(true, '', { kind: 'clipboard' })}>Paste image</button>
        </div>
      </> : <MeetingNotes refreshKey={meetingRefresh} summary={summary} streaming={streaming && streamTarget === 'summary'}
        onSummary={() => {
          const api = window.copilotAPI
          if (!api) { setNotice('This action requires the desktop app.'); return }
          void startOperation('summary', (id) => api.generateSessionSummary(id))
        }}
        onStop={() => desktopAction((api) => api.abortStream())} onNotice={setNotice} />}
      {notice && <div role="status" className="notice"><span>{notice}</span><button aria-label="Dismiss notification" onClick={() => setNotice('')}>×</button></div>}
      <p className="privacy">Audio goes to Deepgram when started. Questions and context go to AI providers; screenshots and meeting summaries go to Gemini.</p>
    </div>
    <SettingsDrawer open={settingsOpen} onClose={() => { setSettingsOpen(false); changeHudState('pill') }} onNotice={setNotice} notice={notice}
      profileData={profileData} onProfileData={setProfileData} />
    {captureOpen && <CaptureChooser onClose={() => setCaptureOpen(false)} onError={setNotice} onChoose={(capture) => { setCaptureOpen(false); void startRequest(true, '', capture) }} />}
    </>}
    {hudState === 'expanded' && <div className="expanded-body">
      {notice && <div role="status" className="notice"><span>{notice}</span><button aria-label="Dismiss notification" onClick={() => setNotice('')}>×</button></div>}
      <div className="expanded-title"><strong>{lastQuestion.current || 'Answer'}</strong>
        {latency.ttftMs !== undefined && <span>{Math.round(latency.ttftMs)}ms TTFT</span>}
        <button disabled={!original} onClick={() => {
          const text = [sections.short, displayedAnswer].filter(Boolean).join('\n\n')
          void navigator.clipboard.writeText(text).then(() => setNotice('Answer copied.')).catch((error: unknown) => {
            setNotice(error instanceof Error ? `Unable to copy answer: ${error.message}` : 'Unable to copy answer.')
          })
        }}>Copy</button>
        <button onClick={() => changeHudState('pill')}>Collapse ▲</button>
      </div>
      {sections.short && <section className="quick-answer"><strong>⚡ Quick Speak</strong><ReactMarkdown>{sections.short}</ReactMarkdown></section>}
      <AnswerStreamPanel answer={displayedAnswer} status={responseStatus} streaming={liveStreaming}
        canCondense={Boolean(lastQuestion.current && original)}
        onCondense={() => rewrite()} onAnother={() => rewrite('another-example')}
        canDeepen={Boolean(lastQuestion.current && original && (!lastWasScreenshot.current || lastScreenshotId.current))}
        onDeepen={() => {
          setTier('deep')
          if (lastWasScreenshot.current && lastScreenshotId.current) void startRequest(true, '', { kind: 'previous', requestId: lastScreenshotId.current }, 'deep')
          else void startRequest(false, lastQuestion.current, undefined, 'deep')
        }}
        hasShort={Boolean(short)} showShort={showShort} onToggle={() => setShowShort((value) => !value)}
        onStop={() => desktopAction((api) => api.abortStream())}
        onExport={() => desktopAction(async (api) => { if (await api.exportSession()) setNotice('Session exported.') })} />
    </div>}
  </main>
}

export default App
