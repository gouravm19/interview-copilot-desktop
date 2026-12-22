import { AudioLines, Mic, MicOff, Send } from 'lucide-react'
import { useCopilotStore } from '../store/useCopilotStore'
import type { AudioSource } from '../hooks/useSystemAudio'

interface Props {
  question: string
  onQuestion(value: string): void
  onSubmit(): void
  audioActive: boolean
  audioPending: boolean
  audioSource: AudioSource
  onAudioSource(value: AudioSource): void
  onStartAudio(): void
  onStopAudio(): void
  onClearTranscript(): void
  onAnswerNow(): void
}

export function LiveTranscriptBar(props: Props) {
  const segments = useCopilotStore((state) => state.segments)
  const interim = useCopilotStore((state) => state.interim)
  const autoAnswer = useCopilotStore((state) => state.autoAnswer)
  const setAutoAnswer = useCopilotStore((state) => state.setAutoAnswer)
  const autoAnswerDelayMs = useCopilotStore((state) => state.autoAnswerDelayMs)
  const setAutoAnswerDelayMs = useCopilotStore((state) => state.setAutoAnswerDelayMs)
  const preferencesError = useCopilotStore((state) => state.preferencesError)
  const transcript = segments.map((segment) => segment.text).join(' ')

  return (
    <section className="hud-section">
      <div className="section-title">
        <span>
          <AudioLines size={15} /> LIVE TRANSCRIPT <small>LAST 60 SECONDS</small>
        </span>
        <label className="audio-source">
          Source
          <select
            aria-label="Audio source"
            value={props.audioSource}
            disabled={props.audioActive || props.audioPending}
            onChange={(event) =>
              props.onAudioSource(
                event.target.value === 'combined'
                  ? 'combined'
                  : event.target.value === 'microphone'
                    ? 'microphone'
                    : 'system',
              )
            }
          >
            <option value="system">Interviewer only (system audio)</option>
            <option value="microphone">Microphone / headset mic</option>
            <option value="combined">System + microphone (manual ask only)</option>
          </select>
        </label>
        <button
          className={`audio-button ${props.audioActive ? 'recording' : ''}`}
          disabled={props.audioPending}
          onClick={props.audioActive ? props.onStopAudio : props.onStartAudio}
        >
          {props.audioActive ? <MicOff size={13} /> : <Mic size={13} />}{' '}
          {props.audioPending ? 'Starting…' : props.audioActive ? 'Stop audio' : 'Start audio'}
        </button>
      </div>
      <div className="transcript-box" aria-live="polite">
        {transcript || interim ? (
          <>
            <span>{transcript}</span>
            {interim && <span className="interim"> {interim.text}</span>}
          </>
        ) : (
          <span className="muted">
            {props.audioSource === 'combined'
              ? 'System audio and microphone: automatic answers are disabled.'
              : props.audioSource === 'microphone'
                ? 'Microphone: captures your selected Windows input, not audio playing in headphones.'
                : 'System audio: play speech through your computer. Your microphone is not captured.'}
          </span>
        )}
      </div>
      <div className="transcript-actions">
        <label>
          <input
            type="checkbox"
            disabled={props.audioSource === 'combined'}
            checked={autoAnswer}
            onChange={(event) => setAutoAnswer(event.target.checked)}
          />{' '}
          Auto-answer detected questions and short topics after {autoAnswerDelayMs / 1000}s without transcript changes
        </label>
        <label title="Applies on the next transcript change. Shorter pauses may submit incomplete questions.">
          Answer pause
          <select
            aria-label="Auto-answer pause"
            value={autoAnswerDelayMs}
            onChange={(event) => {
              const value = Number(event.target.value)
              if (value === 1200 || value === 2000 || value === 3000) setAutoAnswerDelayMs(value)
            }}
          >
            <option value={1200}>Fast (1.2 seconds)</option>
            <option value={2000}>Balanced (2.0 seconds)</option>
            <option value={3000}>Patient (3.0 seconds)</option>
          </select>
        </label>
        <button disabled={!transcript} onClick={() => props.onQuestion(transcript)}>
          Use transcript
        </button>
        <button type="button" disabled={!props.audioActive || (!transcript && !interim)} onClick={props.onAnswerNow}>
          Answer Now
        </button>
        <button
          disabled={!transcript && !interim}
          onClick={props.onClearTranscript}
          title="Clear the live transcript; meeting notes are unchanged"
        >
          Clear transcript
        </button>
      </div>
      {preferencesError && <p role="alert">{preferencesError}</p>}
      <form
        className="question-input"
        onSubmit={(event) => {
          event.preventDefault()
          props.onSubmit()
        }}
      >
        <textarea
          aria-label="Interview question"
          rows={2}
          placeholder="Type a question, or use the transcript…"
          value={props.question}
          onChange={(event) => props.onQuestion(event.target.value)}
        />
        <button
          type="button"
          className="clear-question"
          disabled={!props.question}
          onClick={() => props.onQuestion('')}
          aria-label="Clear question"
        >
          Clear
        </button>
        <button type="submit" className="send-btn" disabled={!props.question.trim()} aria-label="Submit question">
          <Send size={15} />
        </button>
      </form>
    </section>
  )
}
