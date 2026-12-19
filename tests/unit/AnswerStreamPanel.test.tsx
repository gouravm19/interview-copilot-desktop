// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AnswerStreamPanel } from '../../src/components/AnswerStreamPanel'

beforeEach(() => vi.stubGlobal('React', React))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('highlights code safely and copies the original code text', async () => {
  const writeText = vi.fn(async (_text: string) => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const source = 'public class Demo {\n  // <img src=x onerror=alert(1)>\n}'
  const { container } = render(
    <AnswerStreamPanel
      answer={`\`\`\`java\n${source}\n\`\`\``}
      status="Ready"
      streaming={false}
      onStop={vi.fn()}
      onExport={vi.fn()}
      onCondense={vi.fn()}
      canCondense
      onAnother={vi.fn()}
      onDeepen={vi.fn()}
      canDeepen
      onToggle={vi.fn()}
      hasShort={false}
      showShort={false}
    />,
  )
  expect(container.querySelector('.hljs-keyword')?.textContent).toBe('public')
  expect(container.querySelector('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Copy code/ }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${source}\n`))
})

it('shows rewrite actions while streaming once rendered content exceeds four lines', () => {
  let height = 88
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height }) as DOMRect)
  const props = {
    status: 'Generating',
    streaming: true,
    onStop: vi.fn(),
    onExport: vi.fn(),
    onCondense: vi.fn(),
    canCondense: true,
    onAnother: vi.fn(),
    onDeepen: vi.fn(),
    canDeepen: true,
    onToggle: vi.fn(),
    hasShort: false,
    showShort: false,
  }
  const view = (answer: string) => (
    <>
      <style>{'.answer-content { line-height: 20px; } .answer-content > p { margin-bottom: 8px; }'}</style>
      <AnswerStreamPanel {...props} answer={answer} />
    </>
  )
  const { rerender } = render(view('Four rendered lines'))
  expect(screen.queryByRole('button', { name: /Short & Precise/ })).toBeNull()
  height = 89
  rerender(view('Five rendered lines'))
  expect(screen.getByRole('button', { name: /Short & Precise/ })).toBeTruthy()
})
