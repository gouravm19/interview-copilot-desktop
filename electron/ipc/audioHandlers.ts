import { desktopCapturer, screen, session, type BrowserWindow } from 'electron'

export function registerAudioHandler(getWindow: () => BrowserWindow | null): void {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const window = getWindow()
    if (
      process.platform !== 'win32' ||
      !window ||
      window.isDestroyed() ||
      request.frame !== window.webContents.mainFrame ||
      !request.userGesture ||
      !request.audioRequested ||
      !request.videoRequested
    ) {
      callback({})
      return
    }

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    void desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const source = sources.find((item) => item.display_id === String(display.id))
        if (!source || window.isDestroyed() || request.frame !== window.webContents.mainFrame) {
          console.error('Unable to select the active screen for system audio.')
          callback({})
          return
        }
        callback({ video: source, audio: 'loopback' })
      })
      .catch((error: unknown) => {
        console.error('Unable to start system audio capture.', error)
        callback({})
      })
  })
}
