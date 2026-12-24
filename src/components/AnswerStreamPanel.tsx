import { useEffect, useRef, useState, type ComponentProps } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import hljs from 'highlight.js/lib/common'
import 'highlight.js/styles/github-dark.css'
import { Copy, Sparkles } from 'lucide-react'

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const code = useRef<HTMLPreElement>(null)
  const [message, setMessage] = useState('')
  return (
    <div className="code-block">
      <button
        className="copy-code"
        onClick={() => {
          const text = code.current?.textContent
          if (!text) return
          void navigator.clipboard
            .writeText(text)
            .then(() => setMessage('Copied'))
            .catch((error: unknown) => {
              console.error('Unable to copy code.', error)
              setMessage('Copy failed')
            })
        }}
      >
        <Copy size={12} /> {message || 'Copy code'}
      </button>
      <pre ref={code}>{children}</pre>
    </div>
  )
}

interface Props {
  answer: string
  status: string
  streaming: boolean
  onStop(): void
  onExport(): void
  onCondense(): void
  canCondense: boolean
  onAnother(): void
  onDeepen(): void
  onToggle(): void
  hasShort: boolean
  showShort: boolean
  canDeepen: boolean
  outputLimited: boolean
  canContinue: boolean
  onContinue(): void
}

export function AnswerStreamPanel(props: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [exceedsFourLines, setExceedsFourLines] = useState(false)
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = panel.current.scrollHeight
  }, [props.answer])
  useEffect(() => {
    const element = content.current
    if (!element) {
      setExceedsFourLines(false)
      return
    }
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight)
      const last = element.lastElementChild
      const margin = last ? Number.parseFloat(getComputedStyle(last).marginBottom) : 0
      setExceedsFourLines(
        Number.isFinite(lineHeight) &&
          element.getBoundingClientRect().height > lineHeight * 4 + (Number.isFinite(margin) ? margin : 0),
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [props.answer])
  return (
    <section className="answer-section">
      <div className="section-title">
        <span>
          <Sparkles size={15} /> ANSWER <small>{props.status.toUpperCase()}</small>
        </span>
        <div className="answer-actions">
          <button onClick={props.onExport}>Export</button>
          {props.streaming && <button onClick={props.onStop}>Stop</button>}
        </div>
      </div>
      <div className="answer-scroll" ref={panel} aria-live="polite">
        {props.answer ? (
          <div ref={content} className="answer-content">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                pre: CodeBlock,
                code: ({ children, className }) => {
                  const language = /(?:^|\s)language-([^\s]+)/.exec(className ?? '')?.[1]
                  if (!language || !hljs.getLanguage(language)) return <code className={className}>{children}</code>
                  const html = hljs.highlight(String(children), { language, ignoreIllegals: true }).value
                  return <code className={`${className} hljs`} dangerouslySetInnerHTML={{ __html: html }} />
                },
              }}
            >
              {props.answer}
            </ReactMarkdown>
          </div>
        ) : props.outputLimited ? (
          <div className="answer-placeholder">
            <span>No detailed section was returned.</span>
          </div>
        ) : (
          <div className="answer-placeholder">
            <Sparkles size={26} />
            <strong>Your next great answer starts here.</strong>
            <span>{props.streaming ? 'Waiting for the first token…' : 'Ask a question or capture your screen.'}</span>
          </div>
        )}
      </div>
      {props.outputLimited && (
        <div className="notice" role="status">
          <span>Answer may be incomplete. Continue to request the remaining text.</span>
          <button
            type="button"
            onClick={props.onContinue}
            disabled={!props.canContinue}
            title="Makes another provider request; screenshot answers resend the image."
          >
            Continue answer
          </button>
        </div>
      )}
      {props.answer && (!props.streaming || exceedsFourLines) && (
        <div className="rewrite-toolbar">
          <button className="rewrite-primary" onClick={props.onCondense} disabled={!props.canCondense}>
            ⚡ Short &amp; Precise + Work Example
          </button>
          <button onClick={props.onAnother} disabled={!props.canCondense}>
            💼 Add Another Project Example
          </button>
          <button onClick={props.onDeepen} disabled={!props.canDeepen}>
            📐 Deepen Trade-offs
          </button>
          <button onClick={props.onToggle} disabled={!props.hasShort}>
            {props.showShort ? 'Show Original' : 'Show Short'}
          </button>
        </div>
      )}
    </section>
  )
}
