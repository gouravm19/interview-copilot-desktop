import { EyeOff, Lock, LockOpen, Settings2, X } from 'lucide-react'
import type { ModelTier, ResumeProfile, TranscriptionLanguage } from '../types/ipc'

interface Props {
  audio: boolean
  stt: string
  llm: boolean
  ttftMs?: number
  opacity: number
  clickThrough: boolean
  tier: ModelTier
  language: TranscriptionLanguage
  languageLocked: boolean
  profiles: ResumeProfile[]
  activeProfileId: string | null
  onTier(value: ModelTier): void
  onLanguage(value: TranscriptionLanguage): void
  onProfile(value: string | null): void
  onOpacity(value: number): void
  onClickThrough(): void
  onHide(): void
  onSettings(): void
  onClose(): void
}

export function OverlayHeader(props: Props) {
  return (
    <header className="hud-header">
      <div className="header-brand">
        <span className="brand-icon">✦</span>
        <strong>WiseEngage</strong>
        <span className="header-label">COPILOT</span>
      </div>
      <div className="header-controls">
        <label className="opacity-label">
          Opacity{' '}
          <input
            aria-label="Overlay opacity"
            type="range"
            min="0.4"
            max="1"
            step="0.1"
            value={props.opacity}
            onChange={(event) => props.onOpacity(Number(event.target.value))}
          />
        </label>
        <button
          className="icon-btn"
          title="Toggle click-through"
          aria-label="Toggle click-through"
          aria-pressed={props.clickThrough}
          onClick={props.onClickThrough}
        >
          {props.clickThrough ? <Lock size={15} /> : <LockOpen size={15} />}
        </button>
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={props.onSettings}>
          <Settings2 size={15} />
        </button>
        <button className="icon-btn" title="Hide overlay" aria-label="Hide overlay" onClick={props.onHide}>
          <EyeOff size={15} />
        </button>
        <button className="icon-btn" title="Close application" aria-label="Close application" onClick={props.onClose}>
          <X size={15} />
        </button>
      </div>
      <div className="status-row">
        <span className="status-item">
          <i className={props.audio ? 'dot active' : 'dot'} /> AUDIO {props.audio ? 'ON' : 'OFF'}
        </span>
        <span className="status-item">
          <i className={props.stt === 'connected' ? 'dot active' : props.stt === 'error' ? 'dot error' : 'dot'} /> STT{' '}
          {props.stt.toUpperCase()}
        </span>
        <span className="status-item">
          <i className={props.llm ? 'dot active' : 'dot'} /> LLM {props.llm ? 'STREAMING' : 'IDLE'}
        </span>
        {props.ttftMs !== undefined && <span className="latency-pill">{Math.round(props.ttftMs)}ms TTFT</span>}
      </div>
      <div className="header-selectors">
        <div className="tier-switch" role="group" aria-label="AI speed and depth">
          {(['fast', 'smart', 'deep'] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              aria-pressed={props.tier === tier}
              className={props.tier === tier ? 'selected' : ''}
              onClick={() => props.onTier(tier)}
            >
              {tier === 'fast' ? '⚡ Fast' : tier === 'smart' ? '🧠 Smart' : '🔬 Deep'}
            </button>
          ))}
        </div>
        <label>
          Language{' '}
          <select
            aria-label="Transcription language"
            value={props.language}
            disabled={props.languageLocked}
            title={props.languageLocked ? 'Stop audio before changing language' : 'Transcription language'}
            onChange={(event) => props.onLanguage(event.target.value as TranscriptionLanguage)}
          >
            <option value="multi">Auto Multilingual</option>
            <option value="en">English</option>
            <option value="hi-en">Hindi + English</option>
            <option value="es">Spanish</option>
            <option value="de">German</option>
            <option value="fr">French</option>
          </select>
        </label>
        <label>
          Profile{' '}
          <select
            aria-label="Active resume profile"
            value={props.activeProfileId ?? ''}
            onChange={(event) => props.onProfile(event.target.value || null)}
          >
            <option value="">Session context</option>
            {props.profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </header>
  )
}
