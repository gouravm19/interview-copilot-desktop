import { app, globalShortcut } from 'electron'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { HotkeyAction, HotkeyBindings } from '../../src/types/ipc'

export const DEFAULT_HOTKEYS: HotkeyBindings = {
  answer: 'CommandOrControl+Shift+A',
  screenshot: 'CommandOrControl+Shift+S',
  abort: 'CommandOrControl+Shift+X',
  visibility: 'CommandOrControl+Shift+H',
  'click-through': 'CommandOrControl+Shift+M',
  condense: 'CommandOrControl+Shift+R',
}
const actions = Object.keys(DEFAULT_HOTKEYS) as HotkeyAction[]

function isBindings(value: unknown): value is HotkeyBindings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (
    !actions.every(
      (action) =>
        typeof record[action] === 'string' && record[action].trim().length > 0 && record[action].length <= 100,
    )
  )
    return false
  const shortcuts = actions.map((action) => String(record[action]).trim().toLowerCase())
  return new Set(shortcuts).size === shortcuts.length
}

export class ShortcutManager {
  private bindings: HotkeyBindings = { ...DEFAULT_HOTKEYS }
  private registered: string[] = []
  readonly errors: string[] = []
  private readonly callbacks: Record<HotkeyAction, () => void>

  constructor(callbacks: Record<HotkeyAction, () => void>) {
    this.callbacks = callbacks
  }

  async initialize(): Promise<void> {
    try {
      const contents = await readFile(join(app.getPath('userData'), 'hotkeys.json'), 'utf8')
      const value: unknown = JSON.parse(contents)
      if (isBindings(value)) {
        this.bindings = { ...value }
      } else if (value && typeof value === 'object' && !Array.isArray(value) && !('condense' in value)) {
        const migrated = { ...DEFAULT_HOTKEYS, ...value }
        const record = value as Record<string, unknown>
        const legacyActions = actions.filter((action) => action !== 'condense')
        if (
          !legacyActions.every((action) => typeof record[action] === 'string') ||
          !isBindings({ ...migrated, condense: '__legacy_condense__' })
        )
          throw new Error('Invalid saved hotkeys.')
        this.bindings = migrated
      } else {
        throw new Error('Invalid saved hotkeys.')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Unable to load saved hotkeys.', error)
        this.errors.push('Saved hotkeys could not be loaded; defaults were used.')
      }
    }
    this.errors.push(...this.registerBindings(this.bindings))
  }

  getBindings(): HotkeyBindings {
    return { ...this.bindings }
  }

  isRegistered(action: HotkeyAction): boolean {
    return this.registered.includes(this.bindings[action]) && globalShortcut.isRegistered(this.bindings[action])
  }

  async update(value: unknown): Promise<void> {
    if (!isBindings(value)) throw new Error('Each hotkey must be a nonempty Electron accelerator.')
    const next = Object.fromEntries(actions.map((action) => [action, value[action].trim()])) as HotkeyBindings
    const previous = this.bindings
    this.unregister()
    const failures = this.registerBindings(next)
    if (failures.length) {
      this.unregister()
      const restoreFailures = this.registerBindings(previous)
      throw new Error(
        `Hotkey update failed: ${failures.join(', ')}.${restoreFailures.length ? ` Could not restore: ${restoreFailures.join(', ')}.` : ''}`,
      )
    }
    const directory = app.getPath('userData')
    const path = join(directory, 'hotkeys.json')
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await mkdir(directory, { recursive: true })
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600 })
      await rename(temporary, path)
      this.bindings = next
    } catch (error) {
      try {
        await unlink(temporary)
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT')
          console.error('Unable to remove temporary hotkey file.', cleanupError)
      }
      this.unregister()
      const restoreFailures = this.registerBindings(previous)
      if (restoreFailures.length)
        throw new Error(`Unable to save hotkeys and restore: ${restoreFailures.join(', ')}.`, { cause: error })
      throw error
    }
  }

  private registerBindings(bindings: HotkeyBindings): string[] {
    const failures: string[] = []
    for (const action of actions) {
      const accelerator = bindings[action]
      try {
        if (globalShortcut.register(accelerator, this.callbacks[action])) {
          this.registered.push(accelerator)
        } else {
          failures.push(accelerator)
        }
      } catch {
        failures.push(accelerator)
      }
    }
    if (failures.length) console.error('Unable to register shortcuts:', failures.join(', '))
    return failures
  }

  private unregister(): void {
    for (const shortcut of this.registered) globalShortcut.unregister(shortcut)
    this.registered = []
  }
}
