import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { MeetingSession } from '../types/ipc'

interface Props {
  refreshKey: number
  summary: string
  streaming: boolean
  onSummary(): void
  onStop(): void
  onNotice(message: string): void
}

export function MeetingNotes({ refreshKey, summary, streaming, onSummary, onStop, onNotice }: Props) {
  const [session, setSession] = useState<MeetingSession | null>(null)
  const [note, setNote] = useState('')
  const latest = useRef(0)
  const refresh = useCallback(() => {
    const api = window.copilotAPI
    if (!api) return
    const sequence = ++latest.current
    void api
      .getMeetingSession()
      .then((value) => {
        if (sequence === latest.current) setSession(value)
      })
      .catch((error: unknown) => onNotice(error instanceof Error ? error.message : 'Unable to load meeting notes.'))
  }, [onNotice])
  useEffect(() => {
    refresh()
    const sequence = latest
    const unsubscribe = window.copilotAPI?.onTranscription((event) => {
      if (event.type === 'transcript' && event.isFinal) refresh()
    })
    return () => {
      sequence.current++
      unsubscribe?.()
    }
  }, [refresh, refreshKey])

  const addNote = async () => {
    try {
      if (!window.copilotAPI) throw new Error('Meeting notes require the desktop app.')
      await window.copilotAPI.addSessionNote(note)
      setNote('')
      refresh()
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'Unable to add note.')
    }
  }
  const exportNotes = async (format: 'md' | 'json') => {
    try {
      if (!window.copilotAPI) throw new Error('Export requires the desktop app.')
      if (await window.copilotAPI.exportMeetingSession(format)) onNotice('Meeting exported.')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'Unable to export meeting.')
    }
  }
  const feed = session
    ? [
        ...session.transcriptEntries.map((entry) => ({
          ...entry,
          kind: entry.text.includes('?') ? 'Q' : 'Transcript',
        })),
        ...session.userManualNotes.map((entry) => ({ ...entry, kind: 'Note' })),
        ...session.qaHistory.map((entry) => ({
          timestamp: entry.timestamp,
          text: `${entry.question}\n${entry.answer}`,
          kind: 'Answer',
        })),
      ].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    : []
  return (
    <section className="meeting-panel" aria-label="Meeting notes">
      <div className="meeting-feed" aria-live="polite">
        {feed.length ? (
          feed.map((entry, index) => (
            <div className="meeting-entry" key={`${entry.timestamp}-${index}`}>
              <span className={entry.kind === 'Q' ? 'question-badge' : 'meeting-badge'}>{entry.kind}</span>
              <span>{entry.text}</span>
            </div>
          ))
        ) : (
          <p>No meeting entries yet. Final transcripts and notes appear here.</p>
        )}
      </div>
      <label>
        Manual note
        <textarea value={note} rows={2} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div className="capture-buttons">
        <button onClick={() => void addNote()} disabled={!note.trim()}>
          Add note
        </button>
        <button onClick={onSummary}>✨ Generate AI Meeting Summary</button>
        <button onClick={() => void exportNotes('md')}>Export .md</button>
        <button onClick={() => void exportNotes('json')}>Export JSON</button>
        {streaming && <button onClick={onStop}>Stop</button>}
      </div>
      {(summary || session?.summary) && (
        <div className="meeting-summary">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{summary || session?.summary || ''}</ReactMarkdown>
        </div>
      )}
    </section>
  )
}
