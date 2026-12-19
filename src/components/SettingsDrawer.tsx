import { useEffect, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import type { HotkeyAction, HotkeyBindings, ProfileData, ProviderDiagnostic } from '../types/ipc'
import { ProfileSettings } from './ProfileSettings'

interface Props {
  open: boolean
  onClose(): void
  onNotice(message: string): void
  notice: string
  profileData: ProfileData | null
  onProfileData(value: ProfileData): void
  autoLock: boolean
  onAutoLock(value: boolean): void
}

const labels: [HotkeyAction, string][] = [
  ['answer', 'Answer'],
  ['screenshot', 'Screenshot'],
  ['condense', 'Shorten + example'],
  ['abort', 'Abort'],
  ['visibility', 'Hide / show'],
  ['click-through', 'Click-through'],
]

export function SettingsDrawer({
  open,
  onClose,
  onNotice,
  notice,
  profileData,
  onProfileData,
  autoLock,
  onAutoLock,
}: Props) {
  const [groq, setGroq] = useState('')
  const [gemini, setGemini] = useState('')
  const [deepgram, setDeepgram] = useState('')
  const [resume, setResume] = useState('')
  const [job, setJob] = useState('')
  const [hotkeys, setHotkeys] = useState<HotkeyBindings | null>(null)
  const [busy, setBusy] = useState(false)
  const [diagnostics, setDiagnostics] = useState<ProviderDiagnostic[] | null>(null)

  useEffect(() => {
    if (!open) {
      setGroq('')
      setGemini('')
      setDeepgram('')
    }
    if (!open || !window.copilotAPI) return
    let active = true
    void window.copilotAPI
      .getHotkeys()
      .then((value) => {
        if (active) setHotkeys(value)
      })
      .catch((error: unknown) => onNotice(error instanceof Error ? error.message : 'Unable to load hotkeys.'))
    return () => {
      active = false
    }
  }, [open, onNotice])

  if (!open) return null

  const saveKeys = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!window.copilotAPI) {
      onNotice('Provider settings require the desktop app.')
      return
    }
    if (!groq.trim() && !gemini.trim() && !deepgram.trim()) {
      onNotice('Enter at least one API key.')
      return
    }
    setBusy(true)
    try {
      await window.copilotAPI.saveSettings({
        groqApiKey: groq.trim() || undefined,
        geminiApiKey: gemini.trim() || undefined,
        deepgramApiKey: deepgram.trim() || undefined,
      })
      setGroq('')
      setGemini('')
      setDeepgram('')
      onNotice('Provider keys saved with secure storage.')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'Could not save provider keys.')
    } finally {
      setBusy(false)
    }
  }

  const loadContext = async (kind: 'resume' | 'jobDescription') => {
    if (!window.copilotAPI) {
      onNotice('Context import requires the desktop app.')
      return
    }
    try {
      const name = await window.copilotAPI.loadContext(kind)
      if (name) {
        if (kind === 'resume') setResume(name)
        else setJob(name)
        onNotice(`${kind === 'resume' ? 'Resume' : 'Job description'} loaded for this session.`)
      }
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'Could not load context.')
    }
  }

  const saveHotkeys = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!window.copilotAPI || !hotkeys) return
    setBusy(true)
    try {
      await window.copilotAPI.saveHotkeys(hotkeys)
      onNotice('Hotkeys saved.')
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'Could not save hotkeys.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="settings-drawer" aria-label="Settings">
      <div className="settings-title">
        <div>
          <strong>Settings</strong>
          <p>Configure your interview workspace</p>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close settings">
          <X size={17} />
        </button>
      </div>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <form onSubmit={(event) => void saveKeys(event)}>
        <h3>PROVIDER KEYS</h3>
        <p className="settings-help">
          Keys are encrypted locally. Audio goes to Deepgram; questions and context go to Groq and may fall back to
          Gemini. Screenshots go to Gemini.
        </p>
        <label>
          Groq API key
          <input
            type="password"
            autoComplete="off"
            value={groq}
            onChange={(event) => setGroq(event.target.value)}
            placeholder="Leave blank to keep current key"
          />
        </label>
        <label>
          Gemini API key
          <input
            type="password"
            autoComplete="off"
            value={gemini}
            onChange={(event) => setGemini(event.target.value)}
            placeholder="Leave blank to keep current key"
          />
        </label>
        <label>
          Deepgram API key
          <input
            type="password"
            autoComplete="off"
            value={deepgram}
            onChange={(event) => setDeepgram(event.target.value)}
            placeholder="Leave blank to keep current key"
          />
        </label>
        <button className="primary-button" disabled={busy}>
          Save keys
        </button>
      </form>
      <div className="settings-group">
        <label>
          <input type="checkbox" checked={autoLock} onChange={(event) => onAutoLock(event.target.checked)} /> Auto-lock
          after an answer finishes
        </label>
        <button
          disabled={busy}
          onClick={() => {
            if (!window.copilotAPI) {
              onNotice('Provider testing requires the desktop app.')
              return
            }
            setBusy(true)
            void window.copilotAPI
              .testProviders()
              .then(setDiagnostics)
              .catch((error: unknown) => {
                onNotice(error instanceof Error ? error.message : 'Unable to test providers.')
              })
              .finally(() => setBusy(false))
          }}
        >
          Test Keys &amp; Latency
        </button>
        <p className="settings-help">
          Sends a generic question and synthetic image; no profile, audio, or screenshot is sent.
        </p>
        {diagnostics?.map((result) => (
          <p key={result.provider} role="status">
            {result.provider}: {result.ok ? `${result.latencyMs} ms` : result.message}
          </p>
        ))}
      </div>
      <div className="settings-group">
        <h3>PERSONAL CONTEXT</h3>
        <button className="secondary-button" onClick={() => void loadContext('resume')}>
          Choose resume
        </button>
        <small>{resume || 'No resume selected'}</small>
        <button className="secondary-button" onClick={() => void loadContext('jobDescription')}>
          Choose job description
        </button>
        <small>{job || 'No job description selected'}</small>
      </div>
      <ProfileSettings onNotice={onNotice} data={profileData} onDataChange={onProfileData} />
      <form onSubmit={(event) => void saveHotkeys(event)}>
        <h3>GLOBAL HOTKEYS</h3>
        <p className="settings-help">
          Use Electron accelerators, for example CommandOrControl+Shift+A. Arrow-key movement remains fixed.
        </p>
        {hotkeys ? (
          labels.map(([key, label]) => (
            <label key={key}>
              {label}
              <input value={hotkeys[key]} onChange={(event) => setHotkeys({ ...hotkeys, [key]: event.target.value })} />
            </label>
          ))
        ) : (
          <p className="settings-help">{window.copilotAPI ? 'Loading hotkeys…' : 'Hotkeys require the desktop app.'}</p>
        )}
        <button className="primary-button" disabled={busy || !hotkeys}>
          Save hotkeys
        </button>
      </form>
    </aside>
  )
}
