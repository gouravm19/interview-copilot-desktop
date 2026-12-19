import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  configureOverlay,
  moveOverlay,
  setClickThrough,
  setHudState,
  setOverlayOpacity,
} from '../../electron/utils/windowStealth'

function fakeWindow() {
  const methods = {
    setAlwaysOnTop: vi.fn(),
    setContentProtection: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    setSkipTaskbar: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    setOpacity: vi.fn(),
    getPosition: vi.fn(() => [100, 200]),
    setPosition: vi.fn(),
    getBounds: vi.fn(() => ({ x: 710, y: 14, width: 580, height: 56 })),
    setBounds: vi.fn(),
  }
  return { methods, window: methods as unknown as BrowserWindow }
}

describe('overlay window controls', () => {
  it('configures protection and click-through without changing focus', () => {
    const { methods, window } = fakeWindow()
    configureOverlay(window, true)
    setClickThrough(window, true)
    expect(methods.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(methods.setContentProtection).toHaveBeenCalledWith(true)
    expect(methods.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true })
    expect(methods.setSkipTaskbar).toHaveBeenCalledWith(true)
    expect(methods.setIgnoreMouseEvents).toHaveBeenCalledWith(true, { forward: true })
    moveOverlay(window, -20, 20)
    expect(methods.setPosition).toHaveBeenCalledWith(80, 220)
  })

  it('keeps taskbar access when the visibility shortcut is unavailable', () => {
    const { methods, window } = fakeWindow()
    configureOverlay(window, false)
    expect(methods.setSkipTaskbar).toHaveBeenCalledWith(false)
  })

  it('rejects invalid opacity without changing the window', () => {
    const { methods, window } = fakeWindow()
    for (const value of [0.39, 1.01, NaN, Infinity]) {
      expect(() => setOverlayOpacity(window, value)).toThrow(RangeError)
    }
    expect(methods.setOpacity).not.toHaveBeenCalled()
    setOverlayOpacity(window, 0.4)
    setOverlayOpacity(window, 1)
    expect(methods.setOpacity).toHaveBeenNthCalledWith(1, 0.4)
    expect(methods.setOpacity).toHaveBeenNthCalledWith(2, 1)
  })

  it('resizes around the existing center and fits within the work area', () => {
    const { methods, window } = fakeWindow()
    setHudState(window, 'expanded', { x: 0, y: 0, width: 2000, height: 1000 })
    expect(methods.setBounds).toHaveBeenCalledWith({ x: 650, y: 14, width: 700, height: 540 })
    setHudState(window, 'drawer', { x: 0, y: 0, width: 500, height: 400 })
    expect(methods.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 500, height: 400 })
  })
})
