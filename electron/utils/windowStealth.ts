import type { BrowserWindow } from 'electron'
import type { HudState } from '../../src/types/ipc'

export const HUD_SIZES: Record<HudState, { width: number; height: number }> = {
  pill: { width: 580, height: 56 },
  expanded: { width: 700, height: 540 },
  drawer: { width: 780, height: 620 },
}

export function setHudState(window: BrowserWindow, state: HudState, workArea: Electron.Rectangle): void {
  const bounds = window.getBounds()
  const size = HUD_SIZES[state]
  const width = Math.min(size.width, workArea.width)
  const height = Math.min(size.height, workArea.height)
  const x = Math.max(
    workArea.x,
    Math.min(Math.round(bounds.x + bounds.width / 2 - width / 2), workArea.x + workArea.width - width),
  )
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height))
  window.setBounds({ x, y, width, height })
}

export function configureOverlay(window: BrowserWindow, skipTaskbar: boolean): void {
  window.setAlwaysOnTop(true, 'screen-saver')
  window.setContentProtection(true)
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  window.setSkipTaskbar(skipTaskbar)
}

export function setClickThrough(window: BrowserWindow, enabled: boolean): void {
  window.setIgnoreMouseEvents(enabled, { forward: true })
}

export function setOverlayOpacity(window: BrowserWindow, opacity: number): void {
  if (!Number.isFinite(opacity) || opacity < 0.4 || opacity > 1) {
    throw new RangeError('Opacity must be between 0.4 and 1.')
  }
  window.setOpacity(opacity)
}

export function moveOverlay(window: BrowserWindow, dx: number, dy: number): void {
  const [x, y] = window.getPosition()
  window.setPosition(x + dx, y + dy)
}
