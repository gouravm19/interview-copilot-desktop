import { clipboard, desktopCapturer, nativeImage, screen } from 'electron'
import type { CaptureWindow } from '../../src/types/ipc'

export async function captureActiveDisplay(): Promise<string> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const width = display.size.width * display.scaleFactor
  const height = display.size.height * display.scaleFactor
  const scale = Math.min(1, 1920 / width, 1080 / height)
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    },
  })
  const source = sources.find((item) => item.display_id === String(display.id))
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error('Unable to capture the active display.')
  }
  return source.thumbnail.toDataURL()
}

export async function listCaptureWindows(): Promise<CaptureWindow[]> {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
  return sources.filter((source) => source.name.trim()).map((source) => ({ id: source.id, name: source.name }))
}

export async function captureWindow(sourceId: string): Promise<string> {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1920, height: 1080 } })
  const source = sources.find((item) => item.id === sourceId)
  if (!source || source.thumbnail.isEmpty()) throw new Error('The selected window is no longer available for capture.')
  return source.thumbnail.toDataURL()
}

export function captureClipboard(): string {
  const image = clipboard.readImage()
  if (image.isEmpty()) throw new Error('The clipboard does not contain an image.')
  const size = image.getSize()
  const scale = Math.min(1, 1920 / size.width, 1080 / size.height)
  return scale < 1
    ? image
        .resize({
          width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)),
        })
        .toDataURL()
    : image.toDataURL()
}

export function prepareScreenshot(dataUrl: string): string {
  const image = nativeImage.createFromDataURL(dataUrl)
  if (image.isEmpty()) throw new Error('Unable to decode the screenshot.')
  const size = image.getSize()
  const resized =
    size.width > 1280
      ? image.resize({
          width: 1280,
          height: Math.max(1, Math.round((size.height * 1280) / size.width)),
          quality: 'best',
        })
      : image
  return `data:image/jpeg;base64,${resized.toJPEG(80).toString('base64')}`
}
