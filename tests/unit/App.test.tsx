// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { SettingsDrawer } from '../../src/components/SettingsDrawer'
import { useCopilotStore } from '../../src/store/useCopilotStore'
import type {
  HotkeyEvent,
  MeetingSession,
  ProfileCommand,
  ProfileData,
  StreamChunk,
  StreamDone,
  TranscriptEvent,
} from '../../src/types/ipc'

const audioMocks = vi.hoisted(() => ({ start: vi.fn(), active: false }))
vi.mock('../../src/hooks/useSystemAudio', () => ({
  useSystemAudio: (options: { startTranscription(): Promise<void> }) => ({
    active: audioMocks.active,
    pending: false,
    microphones: [],
    microphoneId: '',
    setMicrophoneId: vi.fn(),
    refreshMicrophones: vi.fn(async () => {}),
    setPaused: vi.fn(),
    start: (source: string) => {
      audioMocks.start(source)
      void options.startTranscription()
    },
    stop: async () => {},
  }),
}))

describe('overlay workspace', () => {
  let chunk: (value: StreamChunk) => void
  let done: (value: StreamDone) => void
  let hotkey: (value: HotkeyEvent) => void
  let transcript: (value: TranscriptEvent) => void
  let transcriptListeners: Set<(value: TranscriptEvent) => void>
  let data: ProfileData
  let meeting: MeetingSession
  let nextId: number
  const startTextStream = vi.fn(async (_request: unknown) => {})
  const analyzeScreenshot = vi.fn(async (_request: unknown) => {})
  const startTranscription = vi.fn(async (_sessionId: string) => {})
  const condenseAnswerWithExample = vi.fn(async (_request: unknown) => {})
  const abortStream = vi.fn(async () => {})
  const manageProfiles = vi.fn(async (command: ProfileCommand) => {
    if (command.action === 'set-active-profile') data = { ...data, activeProfileId: command.id }
    if (command.action === 'set-active-prompt') data = { ...data, activePromptId: command.id }
    return data
  })

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.clearAllMocks()
    audioMocks.active = false
    transcriptListeners = new Set()
    transcript = (event) => transcriptListeners.forEach((listener) => listener(event))
    useCopilotStore.setState({
      segments: [],
      contextSegments: [],
      interim: null,
      sttStatus: 'idle',
      autoAnswer: false,
      autoAnswerDelayMs: 1200,
      answerLength: 'normal',
      audioPaused: false,
      answerHistory: [],
    })
    nextId = 0
    data = {
      profiles: [
        {
          id: 'p1',
          name: 'Backend',
          targetRole: '',
          resumeText: '',
          jobDescriptionText: '',
          extractedHighlights: { techStack: [], companiesAndRoles: [], achievements: [], projects: [] },
          updatedAt: '',
        },
      ],
      prompts: [
        { id: 't1', name: 'Architecture', systemInstruction: 'Trade-offs', preferredTier: 'deep', isDefault: false },
      ],
      activeProfileId: null,
      activePromptId: null,
    }
    meeting = { transcriptEntries: [], detectedQuestions: [], userManualNotes: [], qaHistory: [], summary: '' }
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`,
    )
    Object.defineProperty(window, 'copilotAPI', {
      configurable: true,
      value: {
        getShortcutErrors: async () => [],
        setHudState: async () => {},
        manageProfiles,
        getMeetingSession: async () => meeting,
        startTextStream,
        analyzeScreenshot,
        abortStream,
        startTranscription,
        condenseAnswerWithExample,
        onStreamChunk: (listener: typeof chunk) => {
          chunk = listener
          return () => {}
        },
        onStreamDone: (listener: typeof done) => {
          done = listener
          return () => {}
        },
        onHotkeyTriggered: (listener: typeof hotkey) => {
          hotkey = listener
          return () => {}
        },
        onTranscription: (listener: typeof transcript) => {
          transcriptListeners.add(listener)
          return () => transcriptListeners.delete(listener)
        },
      },
    })
  })

  afterEach(() => {
    cleanup()
    delete window.copilotAPI
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('automatically answers detected speech using the default microphone', async () => {
    useCopilotStore.setState({ autoAnswer: useCopilotStore.getInitialState().autoAnswer })
    render(<App />)
    expect(screen.getByRole('button', { name: 'Auto-Q' }).hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: 'Auto-Q' }).getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start audio' }))
    })
    expect(audioMocks.start).toHaveBeenCalledWith('microphone')
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId: startTranscription.mock.calls[0][0], type: 'status', status: 'connected' })
      transcript({
        sessionId: startTranscription.mock.calls[0][0],
        type: 'transcript',
        text: 'What is caching?',
        isFinal: true,
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ question: 'What is caching?', answerLength: 'normal' }),
    )
  })

  it('disables automatic answers for combined audio and permits enabling them again for microphone', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'combined' } })
    const autoAnswer = screen.getByRole('checkbox', { name: /Auto-answer detected/ }) as HTMLInputElement
    expect(autoAnswer.disabled).toBe(true)
    expect(autoAnswer.checked).toBe(false)
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'microphone' } })
    expect(autoAnswer.disabled).toBe(false)
    fireEvent.click(autoAnswer)
    expect(autoAnswer.checked).toBe(true)
  })

  it('answers finalized combined-audio speech manually even when Auto-Q is disabled', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'combined' } })
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0])
      audioMocks.active = true
    })
    const sessionId = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'How does caching work?', isFinal: true })
    })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Answer Now' })))
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ question: 'How does caching work?' }),
    )
  })

  it('switches context and preserves original and shortened answers across rewrites', async () => {
    render(<App />)
    await screen.findByRole('option', { name: 'Backend' })
    fireEvent.change(screen.getByLabelText('Active resume profile'), { target: { value: 'p1' } })
    await waitFor(() => expect(manageProfiles).toHaveBeenCalledWith({ action: 'set-active-profile', id: 'p1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.click(screen.getByRole('button', { name: 'Architecture' }))
    await waitFor(() =>
      expect(
        within(screen.getByRole('group', { name: 'AI speed and depth' }))
          .getByRole('button', { name: /Deep/ })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    )
    fireEvent.change(screen.getByLabelText('Interview question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit question' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string; tier: string }
    expect(first.tier).toBe('deep')
    act(() => {
      chunk({ requestId: first.requestId, text: 'Original response', ttftMs: 3 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    act(() => hotkey({ action: 'condense' }))
    await waitFor(() => expect(condenseAnswerWithExample).toHaveBeenCalledOnce())
    const second = condenseAnswerWithExample.mock.calls[0][0] as { requestId: string; longAnswer: string }
    expect(second.longAnswer).toBe('Original response')
    act(() => {
      chunk({ requestId: first.requestId, text: 'stale', ttftMs: null, replace: true })
      chunk({ requestId: second.requestId, text: 'Short response', ttftMs: 2 })
      done({ requestId: second.requestId, status: 'completed' })
    })
    expect(screen.getByText('Short response')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show Original' }))
    expect(screen.getByText('Original response')).toBeTruthy()
    expect(screen.queryByText('stale')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Deepen Trade-offs/ }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    expect(startTextStream.mock.calls[1][0]).toMatchObject({ question: 'Explain caching', tier: 'deep' })
  })

  it('shows new final transcript questions in meeting notes', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    await screen.findByText('No meeting entries yet. Final transcripts and notes appear here.')
    meeting = { ...meeting, transcriptEntries: [{ text: 'What is caching?', timestamp: '2026-01-01' }] }
    act(() => transcript({ sessionId: 'session', type: 'transcript', text: 'What is caching?', isFinal: true }))
    expect(await screen.findByText('What is caching?')).toBeTruthy()
    expect(screen.getByText('Q')).toBeTruthy()
  })

  it('clears the live transcript and typed question independently', async () => {
    render(<App />)
    await screen.findByRole('option', { name: 'Backend' })
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    act(() => useCopilotStore.getState().appendTranscript('Previous words', true, Date.now()))
    const question = screen.getByLabelText('Interview question')
    fireEvent.change(question, { target: { value: 'Typed question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear transcript' }))
    expect(screen.queryByText('Previous words')).toBeNull()
    expect((question as HTMLTextAreaElement).value).toBe('Typed question')
    fireEvent.click(screen.getByRole('button', { name: 'Clear question' }))
    expect((question as HTMLTextAreaElement).value).toBe('')
    expect(startTextStream).not.toHaveBeenCalled()
  })

  it('clears an answer while retaining history and conversation context', async () => {
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'Screenshot answer', ttftMs: 1 })
      done({ requestId: screenshot.requestId, status: 'completed' })
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Clear answer' }))
    expect(screen.queryByText('Screenshot answer')).toBeNull()
    expect(useCopilotStore.getState().answerHistory).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Clear context' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(screen.getByText('Screenshot answer')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear answer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain the complexity' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    expect(startTextStream.mock.calls[0][0]).toMatchObject({
      contextTurns: [{ answer: 'Screenshot answer' }],
    })
  })

  it('continues a truncated text answer only on request and keeps partial text after failure', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Partial answer', ttftMs: 1 })
      chunk({ requestId: first.requestId, text: '', ttftMs: null, outputLimited: true })
      done({ requestId: first.requestId, status: 'completed' })
    })
    expect(startTextStream).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Continue answer' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    const second = startTextStream.mock.calls[1][0] as { requestId: string }
    expect(startTextStream.mock.calls[1][0]).toMatchObject({
      question: 'Explain caching',
      continuation: 'Partial answer',
    })
    act(() => {
      chunk({ requestId: second.requestId, text: 'More details', ttftMs: 1 })
      done({ requestId: second.requestId, status: 'error', error: 'Quota exhausted' })
    })
    expect(screen.getByText('Partial answer')).toBeTruthy()
    expect(screen.getByText('More details')).toBeTruthy()
    expect(useCopilotStore.getState().answerHistory[0].answer).toBe('Partial answer\n\nMore details')
    expect(screen.getByRole('button', { name: 'Continue answer' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue answer' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(3))
    const third = startTextStream.mock.calls[2][0] as { requestId: string }
    expect(startTextStream.mock.calls[2][0]).toMatchObject({ continuation: 'Partial answer\n\nMore details' })
    act(() => {
      chunk({ requestId: third.requestId, text: 'Final detail', ttftMs: 1 })
      done({ requestId: third.requestId, status: 'completed' })
    })
    expect(screen.getByText('Final detail')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Continue answer' })).toBeNull()
  })

  it('allows continuing when a truncated answer contains only the short section', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: '[[SHORT_ANSWER]]Partial explanation', ttftMs: 1 })
      chunk({ requestId: first.requestId, text: '', ttftMs: null, outputLimited: true })
      done({ requestId: first.requestId, status: 'completed' })
    })
    expect(screen.getByText('Partial explanation')).toBeTruthy()
    expect(screen.getByText('No detailed section was returned.')).toBeTruthy()
    expect(screen.getByText('Answer may be incomplete. Continue to request the remaining text.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue answer' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    expect(startTextStream.mock.calls[1][0]).toMatchObject({
      question: 'Explain caching',
      continuation: '[[SHORT_ANSWER]]Partial explanation',
    })
    const second = startTextStream.mock.calls[1][0] as { requestId: string }
    act(() => {
      chunk({ requestId: second.requestId, text: '[[DETAILED_ANSWER]]Remaining explanation', ttftMs: 1 })
      done({ requestId: second.requestId, status: 'completed' })
    })
    expect(screen.getByText('Remaining explanation')).toBeTruthy()
  })

  it('resends a truncated screenshot only after clicking Continue answer', async () => {
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const first = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Partial solution', ttftMs: 1 })
      chunk({ requestId: first.requestId, text: '', ttftMs: null, outputLimited: true })
      done({ requestId: first.requestId, status: 'completed' })
    })
    expect(analyzeScreenshot).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Continue answer' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledTimes(2))
    expect(analyzeScreenshot.mock.calls[1][0]).toMatchObject({
      capture: { kind: 'previous', requestId: first.requestId },
      continuation: 'Partial solution',
    })
    const second = analyzeScreenshot.mock.calls[1][0] as { requestId: string }
    act(() => {
      chunk({ requestId: second.requestId, text: 'Full solution', ttftMs: 1, replace: true })
      done({ requestId: second.requestId, status: 'completed' })
    })
    expect(screen.getByText('Partial solution')).toBeTruthy()
    expect(screen.getByText('Full solution')).toBeTruthy()
  })

  it('cancels a cleared streaming answer and ignores its late events', async () => {
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    act(() => chunk({ requestId: screenshot.requestId, text: 'Partial screenshot answer', ttftMs: 1 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Clear answer' }))
    await waitFor(() => expect(abortStream).toHaveBeenCalledOnce())
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'Late answer', ttftMs: 2 })
      done({ requestId: screenshot.requestId, status: 'completed' })
    })
    expect(screen.queryByText('Partial screenshot answer')).toBeNull()
    expect(screen.queryByText('Late answer')).toBeNull()
    expect(useCopilotStore.getState().answerHistory).toHaveLength(0)
  })

  it('displays a reduced-context warning only for the active request', async () => {
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const request = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: 'stale', text: '', ttftMs: null, notice: 'Stale warning' })
      chunk({ requestId: request.requestId, text: '', ttftMs: null, notice: 'Previous answers were shortened.' })
    })
    expect(screen.queryByText('Stale warning')).toBeNull()
    expect(screen.getAllByText('Previous answers were shortened.').length).toBeGreaterThan(0)
    act(() => {
      chunk({ requestId: request.requestId, text: 'Answer', ttftMs: 1 })
      done({ requestId: request.requestId, status: 'completed' })
      hotkey({ action: 'screenshot' })
    })
    expect(screen.getAllByText('Previous answers were shortened.').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss context warning' }))
    expect(screen.queryByText('Previous answers were shortened.')).toBeNull()
  })

  it('dismisses context notifications after three seconds and restarts the timer for repeated notices', async () => {
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const request = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    const message = 'Profile and previous answers were shortened; some details may be missing.'
    vi.useFakeTimers()
    act(() => chunk({ requestId: request.requestId, text: '', ttftMs: null, notice: message }))
    await act(async () => vi.advanceTimersByTimeAsync(2999))
    expect(screen.getAllByText(message).length).toBeGreaterThan(0)
    act(() => chunk({ requestId: request.requestId, text: '', ttftMs: null, notice: message }))
    await act(async () => vi.advanceTimersByTimeAsync(2999))
    expect(screen.getAllByText(message).length).toBeGreaterThan(0)
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(screen.queryByText(message)).toBeNull()
  })

  it('expires context and error notices independently without clearing the failed status', async () => {
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const request = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    vi.useFakeTimers()
    act(() => chunk({ requestId: request.requestId, text: '', ttftMs: null, notice: 'Context shortened.' }))
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    act(() => done({ requestId: request.requestId, status: 'error', error: 'Provider unavailable.' }))
    expect(screen.getAllByText('Provider unavailable.').length).toBeGreaterThan(0)
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(screen.queryByText('Context shortened.')).toBeNull()
    expect(screen.getAllByText('Provider unavailable.').length).toBeGreaterThan(0)
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(screen.queryByText('Provider unavailable.')).toBeNull()
    expect(screen.getByText('FAILED')).toBeTruthy()
  })

  it('clears unsaved provider keys when settings close and reopen', () => {
    delete window.copilotAPI
    const props = {
      onClose: vi.fn(),
      onNotice: vi.fn(),
      notice: '',
      profileData: null,
      onProfileData: vi.fn(),
      autoLock: true,
      onAutoLock: vi.fn(),
    }
    const { rerender } = render(<SettingsDrawer {...props} open />)
    fireEvent.change(screen.getByLabelText('Groq API key'), { target: { value: 'test-groq' } })
    fireEvent.change(screen.getByLabelText('Gemini API key'), { target: { value: 'test-gemini' } })
    fireEvent.change(screen.getByLabelText('Deepgram API key'), { target: { value: 'test-deepgram' } })
    rerender(<SettingsDrawer {...props} open={false} />)
    rerender(<SettingsDrawer {...props} open />)
    expect((screen.getByLabelText('Groq API key') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Gemini API key') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Deepgram API key') as HTMLInputElement).value).toBe('')
  })

  it('offers a retry for an unanswered text request with its original question and mode', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as {
      requestId: string
      question: string
      mode: string
      tier: string
    }
    act(() =>
      done({
        requestId: first.requestId,
        status: 'error',
        error: 'No AI provider returned text within 8 seconds. Please retry.',
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Retry question' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    expect(startTextStream.mock.calls[1][0]).toEqual(
      expect.objectContaining({ question: first.question, mode: first.mode, tier: first.tier }),
    )
    expect(screen.queryByRole('button', { name: 'Retry question' })).toBeNull()
  })

  it('correlates the fallback badge with the answer and restores it from history', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: 'stale', text: '', ttftMs: null, fallback: 'groq-fast' })
      chunk({ requestId: first.requestId, text: '', ttftMs: null, fallback: 'groq-fast' })
      chunk({ requestId: first.requestId, text: 'Fallback answer', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    expect(screen.getByText('Groq Fast fallback')).toBeTruthy()
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const second = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    expect(screen.getByText('Groq Fast fallback')).toBeTruthy()
    act(() => {
      chunk({ requestId: second.requestId, text: 'Second answer', ttftMs: 1 })
      done({ requestId: second.requestId, status: 'completed' })
    })
    expect(screen.queryByText('Groq Fast fallback')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(screen.getByText('Fallback answer')).toBeTruthy()
    expect(screen.getByText('Groq Fast fallback')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.queryByText('Groq Fast fallback')).toBeNull()
  })

  it('shows the active recovery while waiting and labels the resulting answer', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const request = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => chunk({ requestId: 'stale', text: '', ttftMs: null, fallback: 'gemini-fallback' }))
    expect(screen.queryByText('Trying Gemini fallback')).toBeNull()
    act(() => chunk({ requestId: request.requestId, text: '', ttftMs: null, fallback: 'groq-fast-recovery' }))
    expect(screen.getByText('Trying Groq Fast recovery')).toBeTruthy()
    act(() => chunk({ requestId: request.requestId, text: '', ttftMs: null, fallback: 'gemini-fallback' }))
    expect(screen.getByText('Trying Gemini fallback')).toBeTruthy()
    act(() => {
      chunk({ requestId: request.requestId, text: 'Recovered answer', ttftMs: 1 })
      done({ requestId: request.requestId, status: 'completed' })
    })
    expect(screen.queryByText('Trying Gemini fallback')).toBeNull()
    expect(screen.getByText('Gemini fallback')).toBeTruthy()
    expect(useCopilotStore.getState().answerHistory[0].fallback).toBe('gemini-fallback')
  })

  it('keeps the Groq credential warning visible with the Gemini answer', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const request = startTextStream.mock.calls[0][0] as { requestId: string }
    const notice = 'Groq API key is missing or was rejected. Check or update it in Settings; using Gemini.'
    act(() => {
      chunk({ requestId: request.requestId, text: '', ttftMs: null, fallback: 'gemini-fallback', notice })
      chunk({ requestId: request.requestId, text: 'Gemini answer', ttftMs: 1 })
      done({ requestId: request.requestId, status: 'completed' })
    })
    expect(screen.getAllByText(notice).length).toBeGreaterThan(0)
    expect(screen.getByText('Gemini answer')).toBeTruthy()
  })

  it('reports a cancellation failure after clearing the displayed answer', async () => {
    abortStream.mockRejectedValueOnce(new Error('Connection lost'))
    render(<App />)
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    act(() => chunk({ requestId: screenshot.requestId, text: 'Partial screenshot answer', ttftMs: 1 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Clear answer' }))
    expect((await screen.findAllByText('Unable to cancel the AI request: Connection lost')).length).toBeGreaterThan(0)
    expect(screen.queryByText('Partial screenshot answer')).toBeNull()
  })

  it('clears queued speech and pending transcript without stopping new speech', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start audio' })))
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    const sessionId = startTranscription.mock.calls[0][0]
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'What is caching?', isFinal: true })
    })
    await act(async () => vi.advanceTimersByTimeAsync(2200))
    act(() => transcript({ sessionId, type: 'transcript', text: 'Extra words', isFinal: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear speech transcript' }))
    expect(useCopilotStore.getState().segments).toEqual([])
    expect(useCopilotStore.getState().interim).toBeNull()
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'Screenshot answer', ttftMs: 1 })
      done({ requestId: screenshot.requestId, status: 'completed' })
    })
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(startTextStream).not.toHaveBeenCalled()
    act(() => transcript({ sessionId, type: 'transcript', text: 'What is Redis?', isFinal: true }))
    await act(async () => vi.advanceTimersByTimeAsync(2200))
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'What is Redis?' }))
  })

  it('prioritizes a substantive system-audio question and preserves the interrupted answer', async () => {
    useCopilotStore.setState({ autoAnswer: true, autoAnswerDelayMs: 1200 })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0]))
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    const sessionId = startTranscription.mock.calls[0][0]
    act(() => chunk({ requestId: screenshot.requestId, text: 'Partial screenshot solution', ttftMs: 1 }))
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'Okay, thanks.', isFinal: true })
    })
    await act(async () => vi.advanceTimersByTimeAsync(2200))
    expect(startTextStream).not.toHaveBeenCalled()
    act(() => transcript({ sessionId, type: 'transcript', text: 'How does', isFinal: false, segmentStart: 2 }))
    await act(async () => vi.advanceTimersByTimeAsync(400))
    act(() =>
      transcript({
        sessionId,
        type: 'transcript',
        text: 'How does caching work in practice?',
        isFinal: true,
        segmentStart: 2,
      }),
    )
    await act(async () => vi.advanceTimersByTimeAsync(1199))
    expect(startTextStream).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ question: 'How does caching work in practice?' }),
    )
    expect(screen.getByText('Partial screenshot solution')).toBeTruthy()
    expect(useCopilotStore.getState().answerHistory).toEqual([
      expect.objectContaining({ id: screenshot.requestId, answer: 'Partial screenshot solution', interrupted: true }),
    ])
    const next = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'stale text', ttftMs: null })
      done({ requestId: screenshot.requestId, status: 'cancelled' })
      chunk({ requestId: next.requestId, text: 'New answer', ttftMs: 1 })
      done({ requestId: next.requestId, status: 'completed' })
    })
    expect(screen.queryByText('stale text')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(screen.getByText('Partial screenshot solution')).toBeTruthy()
    expect(screen.getByText('INTERRUPTED')).toBeTruthy()
  })

  it('replaces an in-flight answer for a late continuation and keeps the partial answer', async () => {
    useCopilotStore.setState({ autoAnswer: true, autoAnswerDelayMs: 1200 })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0]))
    const sessionId = startTranscription.mock.calls[0][0]
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'Explain how caching works', isFinal: true, segmentStart: 0 })
    })
    await act(async () => vi.advanceTimersByTimeAsync(1200))
    expect(startTextStream).toHaveBeenCalledOnce()
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Partial explanation', ttftMs: 1 })
      transcript({ sessionId, type: 'transcript', text: 'and what are the tradeoffs?', isFinal: true, segmentStart: 1 })
    })
    await act(async () => vi.advanceTimersByTimeAsync(1200))
    expect(startTextStream).toHaveBeenCalledTimes(2)
    expect(startTextStream).toHaveBeenLastCalledWith(
      expect.objectContaining({
        question: 'Explain how caching works and what are the tradeoffs?',
      }),
    )
    expect(startTextStream.mock.calls[1][0]).not.toHaveProperty('transcriptContext')
    expect(useCopilotStore.getState().answerHistory).toContainEqual(
      expect.objectContaining({ id: first.requestId, answer: 'Partial explanation', interrupted: true }),
    )
  })

  it('does not interrupt a current answer for a microphone question', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start audio' })))
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const sessionId = startTranscription.mock.calls[0][0]
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'How does caching work in practice?', isFinal: true })
    })
    await act(async () => vi.advanceTimersByTimeAsync(2200))
    expect(startTextStream).not.toHaveBeenCalled()
    expect(screen.getByText('New question detected: How does caching work in practice?')).toBeTruthy()
  })

  it('queues a system question if interruption cannot be initialized', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0]))
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    act(() => chunk({ requestId: screenshot.requestId, text: 'Partial answer', ttftMs: 1 }))
    vi.mocked(crypto.randomUUID).mockImplementationOnce(() => {
      throw new Error('Random ID unavailable')
    })
    const sessionId = startTranscription.mock.calls[0][0]
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'How does caching work in practice?', isFinal: true })
    })
    await act(async () => vi.advanceTimersByTimeAsync(2200))
    expect(startTextStream).not.toHaveBeenCalled()
    expect(screen.getByText('New question detected: How does caching work in practice?')).toBeTruthy()
    expect(useCopilotStore.getState().answerHistory).toHaveLength(0)
    act(() => done({ requestId: screenshot.requestId, status: 'completed' }))
    expect(useCopilotStore.getState().answerHistory).toEqual([
      expect.objectContaining({ id: screenshot.requestId, answer: 'Partial answer' }),
    ])
    expect(startTextStream).toHaveBeenCalledOnce()
  })

  it('keeps the first five queued speech questions in order and warns about overflow', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start audio' })))
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    const sessionId = startTranscription.mock.calls[0][0]
    vi.useFakeTimers()
    act(() => transcript({ sessionId, type: 'status', status: 'connected' }))
    const questions = ['one', 'two', 'three', 'four', 'five', 'six'].map((name) => `Explain topic ${name}?`)
    for (const text of questions) {
      act(() => transcript({ sessionId, type: 'transcript', text, isFinal: true }))
      await act(async () => vi.advanceTimersByTimeAsync(2200))
    }
    expect(screen.getByText('New question detected: Explain topic one? (5 queued)')).toBeTruthy()
    expect(screen.getAllByText('Speech question not queued (limit 5): Explain topic six?').length).toBeGreaterThan(0)
    await act(async () => vi.advanceTimersByTimeAsync(3000))
    expect(screen.queryByText('Speech question not queued (limit 5): Explain topic six?')).toBeNull()
    expect(screen.getByText('New question detected: Explain topic one? (5 queued)')).toBeTruthy()
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'Screenshot answer', ttftMs: 1 })
      done({ requestId: screenshot.requestId, status: 'completed' })
    })
    for (let index = 0; index < 5; index++) {
      await act(async () => {
        await Promise.resolve()
      })
      expect(startTextStream).toHaveBeenCalledTimes(index + 1)
      const request = startTextStream.mock.calls[index][0] as { requestId: string; question: string }
      expect(request.question).toBe(questions[index])
      act(() => {
        chunk({ requestId: request.requestId, text: `Answer ${index}`, ttftMs: 1 })
        done({ requestId: request.requestId, status: 'completed' })
      })
    }
    await act(async () => {
      await Promise.resolve()
    })
    expect(startTextStream).toHaveBeenCalledTimes(5)
  })

  it('retains a queued question when its request cannot be initialized', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start audio' })))
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    const sessionId = startTranscription.mock.calls[0][0]
    vi.useFakeTimers()
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'What is caching?', isFinal: true })
    })
    await act(async () => vi.advanceTimersByTimeAsync(2200))
    vi.mocked(crypto.randomUUID).mockImplementationOnce(() => {
      throw new Error('UUID unavailable')
    })
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'Screenshot answer', ttftMs: 1 })
      done({ requestId: screenshot.requestId, status: 'completed' })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(startTextStream).not.toHaveBeenCalled()
    expect(screen.getByText('New question detected: What is caching?')).toBeTruthy()
    expect(screen.getAllByText('Unable to start the AI request: UUID unavailable').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Answer This' }))
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'What is caching?' }))
  })

  it('starts an AI request automatically after speech stops changing', async () => {
    render(<App />)
    await screen.findByRole('option', { name: 'Backend' })
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-answer/ }))
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0])
    })
    expect(audioMocks.start).toHaveBeenCalledWith('system')
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId: id, type: 'status', status: 'connected' })
      transcript({ sessionId: id, type: 'transcript', text: 'Explain caching', isFinal: true, segmentStart: 1 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2199)
    })
    expect(startTextStream).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(startTextStream).toHaveBeenCalledOnce()
    expect(startTextStream).toHaveBeenCalledWith(expect.objectContaining({ question: 'Explain caching' }))
    expect(screen.getByRole('button', { name: 'Collapse to bar' })).toBeTruthy()
    act(() =>
      transcript({ sessionId: id, type: 'transcript', text: 'Is Redis persistent', isFinal: true, segmentStart: 2 }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    expect(startTextStream).toHaveBeenCalledOnce()
    expect(screen.getByText(/New question detected: Is Redis persistent/)).toBeTruthy()
  })

  it('starts an AI request for a spoken topic without question words', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-answer detected/ }))
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0])
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId: id, type: 'status', status: 'connected' })
      transcript({ sessionId: id, type: 'transcript', text: 'Java 17 features.', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'Java 17 features.' }))
  })

  it('starts compact, streams both answer sections, and collapses by shortcut', async () => {
    render(<App />)
    expect(screen.queryByText('LIVE TRANSCRIPT')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'How does caching work?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const request = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: request.requestId, text: '[[SHORT_ANSWER]]Quick answer.[[DETAILED_', ttftMs: 20 })
    })
    expect(await screen.findByText('Quick answer.')).toBeTruthy()
    act(() => {
      chunk({ requestId: request.requestId, text: 'ANSWER]]Detailed explanation.', ttftMs: null })
    })
    expect(screen.getByText('Detailed explanation.')).toBeTruthy()
    act(() => hotkey({ action: 'collapse' }))
    await waitFor(() => expect(screen.queryByText('Quick answer.')).toBeNull())
  })

  it('starts an auto-answer after the selected 1200ms pause', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-answer detected/ }))
    fireEvent.change(screen.getByLabelText('Auto-answer pause'), { target: { value: '1200' } })
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0])
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId: id, type: 'status', status: 'connected' })
      transcript({ sessionId: id, type: 'transcript', text: 'How does caching work', isFinal: true, segmentStart: 1 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1199)
    })
    expect(startTextStream).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ question: 'How does caching work' }),
    )
    expect(screen.getByRole('button', { name: 'Collapse to bar' })).toBeTruthy()
  })

  it('shows provider errors in the expanded answer view', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const request = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => done({ requestId: request.requestId, status: 'error', error: 'Groq API key is required.' }))
    expect((await screen.findByRole('status')).textContent).toContain('Groq API key is required.')
  })

  it('preserves a partial replacement when the request fails and retains the previous answer in history', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'First question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Previous answer', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Second question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    expect(screen.getByText('Previous answer')).toBeTruthy()
    const second = startTextStream.mock.calls[1][0] as { requestId: string }
    act(() => {
      chunk({ requestId: second.requestId, text: 'Partial replacement', ttftMs: 2 })
      done({ requestId: second.requestId, status: 'error', error: 'failed' })
    })
    expect(screen.getByText('Partial replacement')).toBeTruthy()
    expect(useCopilotStore.getState().answerHistory.at(-1)).toMatchObject({
      answer: 'Partial replacement',
      interrupted: true,
      outputLimited: true,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(screen.getByText('Previous answer')).toBeTruthy()
  })

  it('navigates completed answer history and restores a saved short answer', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'First question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'First answer', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    act(() => hotkey({ action: 'condense' }))
    await waitFor(() => expect(condenseAnswerWithExample).toHaveBeenCalledOnce())
    const rewrite = condenseAnswerWithExample.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: rewrite.requestId, text: 'First short', ttftMs: 1 })
      done({ requestId: rewrite.requestId, status: 'completed' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Second question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    const second = startTextStream.mock.calls[1][0] as { requestId: string }
    act(() => {
      chunk({ requestId: second.requestId, text: 'Second answer', ttftMs: 1 })
      done({ requestId: second.requestId, status: 'completed' })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(screen.getByText('First answer')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show Short' }))
    expect(screen.getByText('First short')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Second answer')).toBeTruthy()
  })

  it('preserves the latest partial answer when a replacement is superseded and fails', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Completed answer', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    act(() => hotkey({ action: 'answer' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(2))
    const second = startTextStream.mock.calls[1][0] as { requestId: string }
    act(() => chunk({ requestId: second.requestId, text: 'Partial replacement', ttftMs: 1 }))
    act(() => hotkey({ action: 'answer' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(3))
    const third = startTextStream.mock.calls[2][0] as { requestId: string }
    act(() => {
      done({ requestId: second.requestId, status: 'cancelled' })
      chunk({ requestId: third.requestId, text: 'Another partial', ttftMs: 1 })
      done({ requestId: third.requestId, status: 'error', error: 'Request failed' })
    })
    expect(screen.getByText('Another partial')).toBeTruthy()
    expect(screen.queryByText('Partial replacement')).toBeNull()
    expect(useCopilotStore.getState().answerHistory).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }))
    expect(screen.getByText('Completed answer')).toBeTruthy()
  })

  it('automatically answers a follow-up after an auto-locked answer', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-answer detected/ }))
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0])
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId: id, type: 'status', status: 'connected' })
      transcript({ sessionId: id, type: 'transcript', text: 'What is caching?', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Cached answer', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    act(() => transcript({ sessionId: id, type: 'transcript', text: 'What is Redis?', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    expect(startTextStream).toHaveBeenCalledTimes(2)
    expect(startTextStream.mock.calls[1][0]).toMatchObject({
      question: 'What is Redis?',
      contextTurns: [{ question: 'What is caching?', answer: 'Cached answer' }],
    })
    expect(screen.getByText('Cached answer')).toBeTruthy()
  })

  it('uses the completed screenshot answer as text context for a queued spoken follow-up', async () => {
    useCopilotStore.setState({ autoAnswer: true })
    render(<App />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start audio' }))
    })
    act(() => hotkey({ action: 'screenshot' }))
    await waitFor(() => expect(analyzeScreenshot).toHaveBeenCalledOnce())
    const screenshot = analyzeScreenshot.mock.calls[0][0] as { requestId: string }
    vi.useFakeTimers()
    const sessionId = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId, type: 'status', status: 'connected' })
      transcript({ sessionId, type: 'transcript', text: 'What is the complexity?', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    act(() => {
      transcript({ sessionId, type: 'transcript', text: 'Can you explain the edge cases?', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200)
    })
    expect(startTextStream).not.toHaveBeenCalled()
    act(() => {
      chunk({ requestId: screenshot.requestId, text: 'Problem: find the most frequent string.', ttftMs: 1 })
      done({ requestId: screenshot.requestId, status: 'completed' })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(startTextStream).toHaveBeenCalledOnce()
    expect(startTextStream.mock.calls[0][0]).toMatchObject({
      question: 'What is the complexity?',
      contextTurns: [{ answer: 'Problem: find the most frequent string.' }],
    })
    expect(screen.getByText('Problem: find the most frequent string.')).toBeTruthy()
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'O(n) time.', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(startTextStream).toHaveBeenCalledTimes(2)
    expect(startTextStream.mock.calls[1][0]).toMatchObject({
      question: 'Can you explain the edge cases?',
      contextTurns: [
        { answer: 'Problem: find the most frequent string.' },
        { question: 'What is the complexity?', answer: 'O(n) time.' },
      ],
    })
    const second = startTextStream.mock.calls[1][0] as { requestId: string }
    act(() => {
      chunk({ requestId: second.requestId, text: 'Check ties.', ttftMs: 1 })
      done({ requestId: second.requestId, status: 'completed' })
    })
    vi.useRealTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Clear context' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'New unrelated question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledTimes(3))
    expect(startTextStream.mock.calls[2][0]).not.toHaveProperty('contextTurns')
  })

  it('replaces a partial answer with a recovered answer without mixing them', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(startTextStream).toHaveBeenCalledOnce())
    const request = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => chunk({ requestId: request.requestId, text: 'Partial answer', ttftMs: 1 }))
    expect(await screen.findByText('Partial answer')).toBeTruthy()
    act(() => chunk({ requestId: request.requestId, text: 'Complete answer', ttftMs: null, replace: true }))
    expect(screen.queryByText('Partial answer')).toBeNull()
    expect(screen.getByText('Complete answer')).toBeTruthy()
  })

  it('reports an error if a request ID cannot be created', async () => {
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      throw new Error('Secure ID unavailable')
    })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask question' }))
    fireEvent.change(screen.getByLabelText('Quick question'), { target: { value: 'Explain caching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect((await screen.findByRole('status')).textContent).toContain(
      'Unable to start the AI request: Secure ID unavailable',
    )
    expect(startTextStream).not.toHaveBeenCalled()
  })
})
