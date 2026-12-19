import type { AnswerMode } from '../types/ipc'

const modes: { value: AnswerMode; label: string }[] = [
  { value: 'concise', label: 'Concise' },
  { value: 'star', label: 'STAR' },
  { value: 'technical', label: 'Deep Tech' },
  { value: 'coding', label: 'Screen Solve' },
]

export function ModeSelector({ mode, onChange }: { mode: AnswerMode; onChange(mode: AnswerMode): void }) {
  return (
    <div className="mode-row" role="group" aria-label="Answer style">
      {modes.map((item) => (
        <button
          key={item.value}
          className={mode === item.value ? 'mode active' : 'mode'}
          aria-pressed={mode === item.value}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
