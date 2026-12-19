import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HotkeyAction } from '../../src/types/ipc'

const mocks = vi.hoisted(() => ({
  folder: '',
  registered: new Map<string, () => void>(),
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.folder },
  globalShortcut: {
    register: (shortcut: string, callback: () => void) => {
      if (shortcut === 'reserved' || mocks.registered.has(shortcut)) return false
      mocks.registered.set(shortcut, callback)
      return true
    },
    unregister: (shortcut: string) => mocks.registered.delete(shortcut),
    isRegistered: (shortcut: string) => mocks.registered.has(shortcut),
  },
}))

import { DEFAULT_HOTKEYS, ShortcutManager } from '../../electron/services/shortcutManager'

describe('hotkey configuration', () => {
  beforeEach(async () => {
    mocks.folder = await mkdtemp(join(tmpdir(), 'interview-hotkeys-'))
    mocks.registered.clear()
  })
  afterEach(async () => {
    await rm(join(mocks.folder, 'hotkeys.json'), { force: true })
    await rmdir(mocks.folder)
  })

  function manager() {
    const callbacks: Record<HotkeyAction, () => void> = {
      answer: vi.fn(),
      screenshot: vi.fn(),
      abort: vi.fn(),
      visibility: vi.fn(),
      'click-through': vi.fn(),
      condense: vi.fn(),
    }
    return new ShortcutManager(callbacks)
  }

  it('updates and persists shortcuts', async () => {
    const shortcuts = manager()
    await shortcuts.initialize()
    const next = { ...DEFAULT_HOTKEYS, answer: 'CommandOrControl+Alt+A' }
    await shortcuts.update(next)
    expect(shortcuts.getBindings()).toEqual(next)
    expect(mocks.registered.has(next.answer)).toBe(true)
    expect(mocks.registered.has(DEFAULT_HOTKEYS.answer)).toBe(false)
    expect(JSON.parse(await readFile(join(mocks.folder, 'hotkeys.json'), 'utf8'))).toEqual(next)
  })

  it('restores previous shortcuts if a new shortcut cannot register', async () => {
    const shortcuts = manager()
    await shortcuts.initialize()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(shortcuts.update({ ...DEFAULT_HOTKEYS, answer: 'reserved' })).rejects.toThrow('Hotkey update failed')
    expect(shortcuts.getBindings()).toEqual(DEFAULT_HOTKEYS)
    expect(mocks.registered.has(DEFAULT_HOTKEYS.answer)).toBe(true)
    await expect(shortcuts.update({ ...DEFAULT_HOTKEYS, answer: DEFAULT_HOTKEYS.abort })).rejects.toThrow('Each hotkey')
    log.mockRestore()
  })

  it('preserves existing user shortcuts when adding the condenser shortcut', async () => {
    const { condense: _condense, ...legacy } = DEFAULT_HOTKEYS
    await writeFile(join(mocks.folder, 'hotkeys.json'), JSON.stringify({ ...legacy, answer: 'CommandOrControl+Alt+A' }))
    const shortcuts = manager()
    await shortcuts.initialize()
    expect(shortcuts.getBindings().answer).toBe('CommandOrControl+Alt+A')
    expect(shortcuts.getBindings().condense).toBe('CommandOrControl+Shift+R')
    expect(mocks.registered.has('CommandOrControl+Shift+R')).toBe(true)
  })
})
