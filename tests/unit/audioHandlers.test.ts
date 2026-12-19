import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, DisplayMediaRequestHandlerHandlerRequest, Streams } from 'electron'

const mocks = vi.hoisted(() => ({
  setHandler: vi.fn(),
  getSources: vi.fn(),
  getDisplayNearestPoint: vi.fn(),
  getCursorScreenPoint: vi.fn(),
}))

vi.mock('electron', () => ({
  session: { defaultSession: { setDisplayMediaRequestHandler: mocks.setHandler } },
  desktopCapturer: { getSources: mocks.getSources },
  screen: {
    getDisplayNearestPoint: mocks.getDisplayNearestPoint,
    getCursorScreenPoint: mocks.getCursorScreenPoint,
  },
}))

import { registerAudioHandler } from '../../electron/ipc/audioHandlers'

describe('system audio capture permission', () => {
  const frame = {}
  const window = {
    isDestroyed: () => false,
    webContents: { mainFrame: frame },
  } as unknown as BrowserWindow

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getDisplayNearestPoint.mockReturnValue({ id: 8 })
    mocks.getSources.mockResolvedValue([{ display_id: '8' }])
    registerAudioHandler(() => window)
  })

  function request(overrides: Partial<DisplayMediaRequestHandlerHandlerRequest> = {}) {
    const handler = mocks.setHandler.mock.calls[0][0] as (
      request: Partial<DisplayMediaRequestHandlerHandlerRequest>,
      callback: (streams: Streams) => void,
    ) => void
    const callback = vi.fn()
    handler(
      {
        frame: frame as DisplayMediaRequestHandlerHandlerRequest['frame'],
        audioRequested: true,
        videoRequested: true,
        userGesture: true,
        ...overrides,
      },
      callback,
    )
    return callback
  }

  it('rejects requests from other frames or without a user gesture', () => {
    expect(request({ frame: null })).toHaveBeenCalledWith({})
    expect(request({ userGesture: false })).toHaveBeenCalledWith({})
    expect(request({ audioRequested: false })).toHaveBeenCalledWith({})
    expect(mocks.getSources).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')('grants loopback for the active display', async () => {
    const callback = request()
    await vi.waitFor(() =>
      expect(callback).toHaveBeenCalledWith({
        video: { display_id: '8' },
        audio: 'loopback',
      }),
    )
  })

  it.skipIf(process.platform !== 'win32')('rejects when the active display disappears', async () => {
    mocks.getSources.mockResolvedValue([{ display_id: '7' }])
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const callback = request()
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith({}))
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})
