import { writeFile } from 'node:fs/promises'
import type { MeetingSession, SessionAnswer } from '../../src/types/ipc'

export class MeetingSessionService {
  private readonly data: MeetingSession = {
    transcriptEntries: [],
    qaHistory: [],
    userManualNotes: [],
    detectedQuestions: [],
    summary: '',
  }

  addTranscript(text: string): void {
    const entry = { text, timestamp: new Date().toISOString() }
    this.data.transcriptEntries.push(entry)
    if (text.includes('?')) this.data.detectedQuestions.push(entry)
  }

  addAnswer(answer: SessionAnswer): void {
    this.data.qaHistory.push(answer)
  }

  addNote(text: string): void {
    if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('Invalid meeting note.')
    this.data.userManualNotes.push({ text: text.trim(), timestamp: new Date().toISOString() })
  }

  setSummary(summary: string): void {
    this.data.summary = summary
  }

  snapshot(): MeetingSession {
    return structuredClone(this.data)
  }
}

export function formatMeeting(session: MeetingSession): string {
  const section = (title: string, entries: { timestamp: string; text: string }[]) =>
    [`## ${title}`, ...entries.map((entry) => `- ${entry.timestamp}: ${entry.text}`)].join('\n\n')
  return [
    '# Meeting session',
    `## AI summary\n\n${session.summary || '(not generated)'}`,
    section('Transcript', session.transcriptEntries),
    section('Detected questions', session.detectedQuestions),
    section('Manual notes', session.userManualNotes),
    '## Questions and answers',
    ...session.qaHistory.map(
      (entry) => `### ${entry.timestamp}\n\n**Question:** ${entry.question}\n\n**Answer:**\n\n${entry.answer}`,
    ),
    '',
  ].join('\n\n')
}

export async function exportMeeting(path: string, format: 'md' | 'json', session: MeetingSession): Promise<void> {
  await writeFile(path, format === 'json' ? JSON.stringify(session, null, 2) : formatMeeting(session), 'utf8')
}
