import { useState, type PointerEvent } from 'react'
import type { CaptureWindow, ScreenshotRequest } from '../types/ipc'

interface Props {
  onChoose(capture?: ScreenshotRequest['capture']): void
  onClose(): void
  onError(message: string): void
}

export function CaptureChooser({ onChoose, onClose, onError }: Props) {
  const [windows, setWindows] = useState<CaptureWindow[] | null>(null)
  const [preview, setPreview] = useState('')
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)

  const selectWindows = async () => {
    try {
      if (!window.copilotAPI) throw new Error('Window capture requires the desktop app.')
      setWindows(await window.copilotAPI.listCaptureWindows())
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to list windows.')
    }
  }
  const selectRegion = async () => {
    try {
      if (!window.copilotAPI) throw new Error('Region capture requires the desktop app.')
      setPreview(await window.copilotAPI.captureScreen())
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to capture display.')
    }
  }
  const point = (event: PointerEvent<HTMLImageElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(
        0,
        Math.min(
          event.currentTarget.naturalWidth,
          ((event.clientX - rect.left) * event.currentTarget.naturalWidth) / rect.width,
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          event.currentTarget.naturalHeight,
          ((event.clientY - rect.top) * event.currentTarget.naturalHeight) / rect.height,
        ),
      ),
    }
  }
  const finish = (event: PointerEvent<HTMLImageElement>) => {
    if (!start) return
    const end = point(event)
    const x = Math.floor(Math.min(start.x, end.x))
    const y = Math.floor(Math.min(start.y, end.y))
    const width = Math.floor(Math.abs(start.x - end.x))
    const height = Math.floor(Math.abs(start.y - end.y))
    setStart(null)
    if (width < 2 || height < 2) {
      onError('Drag to select a larger region.')
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) {
      onError('Unable to crop the selected region.')
      return
    }
    context.drawImage(event.currentTarget, x, y, width, height, 0, 0, width, height)
    onChoose({ kind: 'region', imageDataUrl: canvas.toDataURL('image/png') })
  }
  return (
    <section className="capture-chooser" role="dialog" aria-label="Choose what to capture">
      <h3>Choose what to send to Gemini</h3>
      <p>Capture only material you intend to share.</p>
      <div className="capture-buttons">
        <button onClick={() => onChoose()}>Full display</button>
        <button onClick={() => void selectWindows()}>Choose window</button>
        <button onClick={() => void selectRegion()}>Select region</button>
        <button onClick={() => onChoose({ kind: 'clipboard' })}>Clipboard image</button>
        <button onClick={onClose}>Cancel</button>
      </div>
      {windows && (
        <label>
          Window to share
          <select
            aria-label="Window to share"
            defaultValue=""
            onChange={(event) => {
              if (event.target.value) onChoose({ kind: 'window', sourceId: event.target.value })
            }}
          >
            <option value="">Select a window</option>
            {windows.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {!windows.length && <span>No windows are available.</span>}
        </label>
      )}
      {preview && (
        <div>
          <p>Drag across the preview to select a region.</p>
          <img
            className="capture-preview"
            src={preview}
            alt="Display preview for region selection"
            draggable={false}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              setStart(point(event))
            }}
            onPointerUp={finish}
            onPointerCancel={() => setStart(null)}
          />
        </div>
      )}
    </section>
  )
}
