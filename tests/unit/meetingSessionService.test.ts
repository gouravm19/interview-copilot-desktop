import { describe, expect, it } from 'vitest'
import { formatMeeting, MeetingSessionService } from '../../electron/services/meetingSessionService'

describe('in-memory meeting session', () => {
  it('collects final transcripts, question markers, answers, notes and summary for export', () => {
    const meeting = new MeetingSessionService()
    meeting.addTranscript('What is a transaction?')
    meeting.addTranscript('Thank you.')
    meeting.addNote('Review isolation levels.')
    meeting.addAnswer({
      question: 'What is a transaction?',
      answer: 'An atomic unit.',
      mode: 'technical',
      timestamp: 'now',
    })
    meeting.setSummary('Review consistency.')
    const snapshot = meeting.snapshot()
    expect(snapshot.detectedQuestions.map((entry) => entry.text)).toEqual(['What is a transaction?'])
    expect(formatMeeting(snapshot)).toContain('Review isolation levels.')
    expect(formatMeeting(snapshot)).toContain('Review consistency.')
    snapshot.transcriptEntries.length = 0
    expect(meeting.snapshot().transcriptEntries).toHaveLength(2)
    expect(() => meeting.addNote(' ')).toThrow('Invalid meeting note.')
  })
})
