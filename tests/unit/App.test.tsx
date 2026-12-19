// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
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

const audioMocks = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('../../src/hooks/useSystemAudio', () => ({
  useSystemAudio: (options: { startTranscription(): Promise<void> }) => ({
    active: false,
    pending: false,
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
    transcriptListeners = new Set()
    transcript = (event) => transcriptListeners.forEach((listener) => listener(event))
    useCopilotStore.setState({
      segments: [],
      interim: null,
      sttStatus: 'idle',
      autoAnswer: false,
      fastAutoAnswer: false,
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
      await vi.advanceTimersByTimeAsync(1300)
    })
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'What is caching?' }))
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
    await act(async () => vi.advanceTimersByTimeAsync(1300))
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
    await act(async () => vi.advanceTimersByTimeAsync(1300))
    expect(startTextStream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ question: 'What is Redis?' }))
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
      transcript({ sessionId: id, type: 'transcript', text: 'Explain caching', isFinal: false, segmentStart: 1 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1299)
    })
    expect(startTextStream).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(startTextStream).toHaveBeenCalledOnce()
    expect(startTextStream).toHaveBeenCalledWith(expect.objectContaining({ question: 'Explain caching' }))
    expect(screen.getByRole('button', { name: 'Collapse to bar' })).toBeTruthy()
    act(() =>
      transcript({ sessionId: id, type: 'transcript', text: 'Is Redis persistent', isFinal: false, segmentStart: 2 }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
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
      await vi.advanceTimersByTimeAsync(1300)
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

  it('starts a fast auto-answer from a detected question after 700ms', async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Meeting Notes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Live Q&A' }))
    fireEvent.change(screen.getByLabelText('Audio source'), { target: { value: 'system' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Auto-answer detected/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Faster auto-answer/ }))
    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Start audio' })[0])
    })
    const id = startTranscription.mock.calls[0][0]
    act(() => {
      transcript({ sessionId: id, type: 'status', status: 'connected' })
      transcript({ sessionId: id, type: 'transcript', text: 'How does caching work', isFinal: false, segmentStart: 1 })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(699)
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

  it('keeps the previous answer when a replacement request fails', async () => {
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
    expect(screen.getByText('Previous answer')).toBeTruthy()
    expect(screen.queryByText('Partial replacement')).toBeNull()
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

  it('restores the last completed answer when a replacement is superseded and fails', async () => {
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
    expect(screen.getByText('Completed answer')).toBeTruthy()
    expect(screen.queryByText('Partial replacement')).toBeNull()
    expect(useCopilotStore.getState().answerHistory).toHaveLength(1)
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
      await vi.advanceTimersByTimeAsync(1300)
    })
    const first = startTextStream.mock.calls[0][0] as { requestId: string }
    act(() => {
      chunk({ requestId: first.requestId, text: 'Cached answer', ttftMs: 1 })
      done({ requestId: first.requestId, status: 'completed' })
    })
    act(() => transcript({ sessionId: id, type: 'transcript', text: 'What is Redis?', isFinal: true }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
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
      await vi.advanceTimersByTimeAsync(1300)
    })
    act(() => {
      transcript({ sessionId, type: 'transcript', text: 'Can you explain the edge cases?', isFinal: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300)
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
