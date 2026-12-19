import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getSources: vi.fn(),
  getDisplayNearestPoint: vi.fn(),
  getCursorScreenPoint: vi.fn(),
  readImage: vi.fn(),
  createFromDataURL: vi.fn(),
}))

vi.mock('electron', () => ({
  desktopCapturer: { getSources: mocks.getSources },
  clipboard: { readImage: mocks.readImage },
  nativeImage: { createFromDataURL: mocks.createFromDataURL },
  screen: {
    getDisplayNearestPoint: mocks.getDisplayNearestPoint,
    getCursorScreenPoint: mocks.getCursorScreenPoint,
  },
}))

import {
  captureActiveDisplay,
  captureClipboard,
  captureWindow,
  listCaptureWindows,
  prepareScreenshot,
} from '../../electron/utils/screenCapture'

describe('active display capture', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getCursorScreenPoint.mockReturnValue({ x: 2000, y: 30 })
    mocks.getDisplayNearestPoint.mockReturnValue({
      id: 8,
      size: { width: 2560, height: 1440 },
      scaleFactor: 1.5,
    })
  })

  it('captures the active display at the bounded aspect ratio', async () => {
    mocks.getSources.mockResolvedValue([
      { display_id: '7', thumbnail: { isEmpty: () => false, toDataURL: () => 'wrong' } },
      { display_id: '8', thumbnail: { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,abc' } },
    ])
    await expect(captureActiveDisplay()).resolves.toBe('data:image/png;base64,abc')
    expect(mocks.getSources).toHaveBeenCalledWith({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 },
    })
    expect(mocks.getDisplayNearestPoint).toHaveBeenCalledWith({ x: 2000, y: 30 })
  })

  it('reports an unavailable or empty active-display capture', async () => {
    mocks.getSources.mockResolvedValue([{ display_id: '7' }])
    await expect(captureActiveDisplay()).rejects.toThrow('Unable to capture the active display.')
    mocks.getSources.mockResolvedValue([{ display_id: '8', thumbnail: { isEmpty: () => true } }])
    await expect(captureActiveDisplay()).rejects.toThrow('Unable to capture the active display.')
  })

  it('only captures the selected window and reports a missing window', async () => {
    mocks.getSources.mockResolvedValue([
      { id: 'window:1:0', name: 'First', thumbnail: { isEmpty: () => false, toDataURL: () => 'first' } },
      { id: 'window:2:0', name: 'Second', thumbnail: { isEmpty: () => false, toDataURL: () => 'second' } },
    ])
    await expect(listCaptureWindows()).resolves.toEqual([
      { id: 'window:1:0', name: 'First' },
      { id: 'window:2:0', name: 'Second' },
    ])
    await expect(captureWindow('window:2:0')).resolves.toBe('second')
    await expect(captureWindow('window:3:0')).rejects.toThrow('no longer available')
  })

  it('rejects an empty clipboard instead of returning a blank image', () => {
    mocks.readImage.mockReturnValue({ isEmpty: () => true })
    expect(() => captureClipboard()).toThrow('does not contain an image')
  })

  it('resizes a screenshot preserving aspect ratio and encodes JPEG at quality 80', () => {
    const toJPEG = vi.fn(() => Buffer.from('image'))
    const resize = vi.fn(() => ({ toJPEG }))
    mocks.createFromDataURL.mockReturnValue({
      isEmpty: () => false,
      getSize: () => ({ width: 2560, height: 1440 }),
      resize,
    })
    expect(prepareScreenshot('data:image/png;base64,YQ==')).toBe('data:image/jpeg;base64,aW1hZ2U=')
    expect(resize).toHaveBeenCalledWith({ width: 1280, height: 720, quality: 'best' })
    expect(toJPEG).toHaveBeenCalledWith(80)
  })
})
