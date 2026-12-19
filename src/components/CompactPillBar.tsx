import { Camera, ChevronDown, ChevronUp, Eraser, FileText, MessageSquare, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { useCopilotStore } from '../store/useCopilotStore'
import type { AudioSource } from '../hooks/useSystemAudio'
import type { HudState, ModelTier, ResumeProfile } from '../types/ipc'

interface Props {
  state: HudState
  audio: boolean
  audioSource: AudioSource
  sttStatus: string
  pending: boolean
  thinking: boolean
  notice: string
  profiles: ResumeProfile[]
  activeProfileId: string | null
  tier: ModelTier
  onProfile(id: string | null): void
  onTier(tier: ModelTier): void
  onStartAudio(): void
  onStopAudio(): void
  onPauseAudio(paused: boolean): void
  onClearTranscript(): void
  onAsk(question: string): void
  onScreenshot(): void
  onSettings(): void
  onNotes(): void
  onToggle(): void
  onDismissNotice(): void
}

export function CompactPillBar(props: Props) {
  const [asking, setAsking] = useState(false)
  const [question, setQuestion] = useState('')
  const segments = useCopilotStore((state) => state.segments)
  const interim = useCopilotStore((state) => state.interim)
  const autoAnswer = useCopilotStore((state) => state.autoAnswer)
  const setAutoAnswer = useCopilotStore((state) => state.setAutoAnswer)
  const paused = useCopilotStore((state) => state.audioPaused)
  const caption = [segments.map((segment) => segment.text).join(' '), interim?.text]
    .filter(Boolean)
    .join(' ')
    .slice(-60)
  const source =
    props.audioSource === 'microphone'
      ? 'Microphone'
      : props.audioSource === 'combined'
        ? 'System + microphone'
        : 'System audio'
  const audioStatus = props.audio ? `${source}: ${paused ? 'paused' : props.sttStatus}` : `${source}: off`

  return (
    <header className="compact-bar">
      <span className="compact-drag" title="Drag window">
        ⋮⋮
      </span>
      <button
        className="compact-audio"
        disabled={props.pending}
        onClick={props.audio ? props.onStopAudio : props.onStartAudio}
        aria-label={props.audio ? 'Stop audio' : 'Start audio'}
        title={`${audioStatus}. ${props.audio ? 'Stop audio' : 'Start audio'}`}
      >
        <span
          className={`compact-dot ${props.sttStatus === 'error' ? 'error' : paused ? 'paused' : props.audio && props.sttStatus === 'connected' ? 'listening' : props.audio || props.pending || props.thinking ? 'thinking' : ''}`}
        />
      </button>
      {asking ? (
        <form
          className="compact-ask"
          onSubmit={(event) => {
            event.preventDefault()
            if (!question.trim()) return
            props.onAsk(question.trim())
            setQuestion('')
            setAsking(false)
          }}
        >
          <input
            autoFocus
            aria-label="Quick question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
          <button type="submit">Ask</button>
          <button type="button" onClick={() => setAsking(false)} aria-label="Close quick question">
            ×
          </button>
        </form>
      ) : (
        <>
          {props.notice ? (
            <button className="compact-caption compact-notice" onClick={props.onDismissNotice} title={props.notice}>
              {props.notice}
            </button>
          ) : (
            <span className="compact-caption" title={caption || audioStatus}>
              {caption || (props.audio ? audioStatus : `Start ${source.toLowerCase()} or ask`)}
            </span>
          )}
          <select
            aria-label="Active resume profile"
            value={props.activeProfileId ?? ''}
            onChange={(event) => props.onProfile(event.target.value || null)}
          >
            <option value="">Profile</option>
            {props.profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </select>
          <select
            aria-label="AI speed and depth"
            value={props.tier}
            onChange={(event) => props.onTier(event.target.value as ModelTier)}
          >
            <option value="fast">Fast</option>
            <option value="smart">Smart</option>
            <option value="deep">Deep</option>
          </select>
          <button
            disabled={props.audioSource === 'combined'}
            aria-pressed={autoAnswer}
            title="Automatically answer detected questions and short topics"
            onClick={() => setAutoAnswer(!autoAnswer)}
          >
            Auto-Q
          </button>
          <button
            disabled={!props.audio}
            aria-label={paused ? 'Resume listening' : 'Pause listening'}
            title={paused ? 'Paused — resume listening' : 'Pause listening'}
            onClick={() => props.onPauseAudio(!paused)}
          >
            {paused ? 'Paused' : 'Pause'}
          </button>
          <button
            aria-label="Clear speech transcript"
            title="Clear speech transcript and queued speech questions"
            onClick={props.onClearTranscript}
          >
            <Eraser size={15} />
          </button>
          <button aria-label="Ask question" title="Ask question" onClick={() => setAsking(true)}>
            <MessageSquare size={15} />
          </button>
          <button aria-label="Snap screen" title="Snap screen" onClick={props.onScreenshot}>
            <Camera size={15} />
          </button>
          <button aria-label="Meeting Notes" title="Meeting Notes" onClick={props.onNotes}>
            <FileText size={15} />
          </button>
          <button aria-label="Settings" title="Settings" onClick={props.onSettings}>
            <Settings2 size={15} />
          </button>
          <button aria-label={props.state === 'pill' ? 'Expand' : 'Collapse to bar'} onClick={props.onToggle}>
            {props.state === 'pill' ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </button>
        </>
      )}
    </header>
  )
}
