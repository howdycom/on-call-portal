'use client'

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { FAILED, MAX_ANSWER, MAX_EARLIER, MAX_QUESTION, type Question } from '../lib/copilot/limits.ts'
import { Answer } from './answer.tsx'

interface About {
  /** With the id of an alert, the answer also has what the team wrote in its thread. */
  alert?: string
  /** What the portal knows for sure about it, which goes above the answer. */
  facts?: ReactNode
}
type Ask = (question: string, about?: About) => void

const AskContext = createContext<Ask | null>(null)

/** Asks about one thing of the page. Without a copilot in this portal, there is no button. */
export function ExplainButton({ question, ...about }: { question: string } & About) {
  const ask = useContext(AskContext)
  return ask ? (
    <button type="button" className="explain" aria-label={question} onClick={() => ask(question, about)}>
      Explain this
    </button>
  ) : null
}

interface Entry {
  question: string
  about: About
  answer: string
  state: 'writing' | 'done' | 'failed'
  error: string | null
}

const SUGGESTIONS = [
  'What needs attention right now?',
  'Who is on call, and who is next?',
  'What goes out in the next release?',
  'What is not being checked?',
]

/** Reads the answer as it arrives. What the portal says about a failure is thrown as it is. */
async function read(asked: Question, signal: AbortSignal, show: (text: string) => void): Promise<void> {
  const response = await fetch('/api/copilot', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(asked),
    signal,
  })
  if (!response.ok) throw new Error(await reasonOf(response))
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  for (let piece = await reader.read(); !piece.done; piece = await reader.read()) {
    show(decoder.decode(piece.value, { stream: true }))
  }
}

async function reasonOf(response: Response): Promise<string> {
  try {
    return ((await response.json()) as { error: string }).error
  } catch {
    return FAILED
  }
}

/** The conversation. A new question stops the one before, and nothing of it is kept when the page closes. */
function useConversation() {
  const [entries, setEntries] = useState<Entry[]>([])
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])

  const answerTo = async (text: string, about: About) => {
    running.current?.abort()
    const stop = new AbortController()
    running.current = stop
    const question = text.trim().slice(0, MAX_QUESTION)
    const before = entries.filter((entry) => entry.state === 'done')
    const entry: Entry = { question, about, answer: '', state: 'writing', error: null }
    const update = (change: Partial<Entry>) => {
      if (stop.signal.aborted) return
      Object.assign(entry, change)
      setEntries([...before, { ...entry }])
    }
    update({})
    try {
      const asked = {
        page: `${window.location.pathname}${window.location.search}`.slice(0, 300),
        question,
        alert: about.alert,
        earlier: before
          .slice(-MAX_EARLIER)
          .map((item) => ({ question: item.question, answer: item.answer.slice(0, MAX_ANSWER) })),
      }
      await read(asked, stop.signal, (piece) => update({ answer: entry.answer + piece }))
      update({ state: 'done' })
    } catch (error) {
      // The browser has its own words for a connection that failed. Nobody needs them.
      update({ state: 'failed', error: error instanceof TypeError ? FAILED : (error as Error).message })
    }
  }

  const ask: Ask = (question, about = {}) => void answerTo(question, about)
  /** What one writes after an answer is still about the same alert. */
  const goOn: Ask = (question) => ask(question, { alert: entries.at(-1)?.about.alert })
  const clear = () => {
    running.current?.abort()
    setEntries([])
  }
  return { entries, ask, goOn, clear }
}

function Turn({ question, about, answer, state, error, ask }: Entry & { ask: Ask }) {
  return (
    <div className="copilot-turn">
      <p className="copilot-question">
        <span className="sr-only">You asked: </span>
        {question}
      </p>
      {about.facts}
      {answer ? (
        <div className="copilot-answer">
          <Answer text={answer} />
        </div>
      ) : null}
      {state === 'writing' && !answer ? <p className="copilot-wait">Reading the portal</p> : null}
      {error ? (
        <p className="copilot-error" role="alert">
          {error}{' '}
          <button type="button" className="btn-text" onClick={() => ask(question, about)}>
            Ask again
          </button>
        </p>
      ) : null}
    </div>
  )
}

function QuestionForm({ ask, field }: { ask: Ask; field: RefObject<HTMLTextAreaElement | null> }) {
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const box = field.current as HTMLTextAreaElement
    if (!box.value.trim()) return
    ask(box.value)
    box.value = ''
  }
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }
  return (
    <form className="copilot-form" onSubmit={send}>
      <label className="sr-only" htmlFor="copilot-question">
        Your question
      </label>
      <textarea
        id="copilot-question"
        ref={field}
        className="input"
        rows={2}
        maxLength={MAX_QUESTION}
        placeholder="Ask in any language"
        onKeyDown={onKey}
      />
      <button type="submit" className="btn btn-main">
        Ask
      </button>
      <p>It only reads what the portal shows, and it can be wrong. Check its links.</p>
    </form>
  )
}

/** The copilot of every page: its button, its panel, and the way for the page to ask it something. */
export function Copilot({ children }: { children: ReactNode }) {
  const { entries, ask, goOn, clear } = useConversation()
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)

  const show = (focus: () => HTMLElement | null) => {
    if (!open) opener.current = document.activeElement as HTMLElement
    setOpen(true)
    // The panel is drawn after this, and only then it can take the focus.
    requestAnimationFrame(() => focus()?.focus())
  }
  const close = () => {
    setOpen(false)
    requestAnimationFrame(() => opener.current?.focus())
  }
  const askNow: Ask = (question, about) => {
    show(() => panel.current)
    ask(question, about)
  }

  // Each question starts at the top, so that what comes first in its answer is what one reads first.
  const asked = entries.at(-1)?.question
  useEffect(() => {
    const turn = log.current?.lastElementChild as HTMLElement | null | undefined
    if (log.current && turn) log.current.scrollTop = turn.offsetTop - log.current.offsetTop
  }, [entries.length, asked])

  return (
    <AskContext value={askNow}>
      <div className={open ? 'with-copilot' : undefined}>{children}</div>
      <button type="button" className="copilot-open" hidden={open} onClick={() => show(() => field.current)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2.5 3.5h11v7.5H7.5L4.5 13.5V11h-2z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
        Ask the copilot
      </button>
      {open ? (
        <aside
          className="copilot"
          aria-label="Copilot"
          ref={panel}
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === 'Escape') close()
          }}
        >
          <div className="copilot-head">
            <h2>Copilot</h2>
            {entries.length > 0 ? (
              <button type="button" className="btn-text" onClick={clear}>
                Start over
              </button>
            ) : null}
            <button type="button" className="btn-icon" onClick={close}>
              <span className="sr-only">Close the copilot</span>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m3.5 3.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="copilot-log" role="log" aria-busy={entries.at(-1)?.state === 'writing'} ref={log}>
            {entries.length === 0 ? (
              <div className="copilot-start">
                <p>Ask about anything that the portal shows, in your own words.</p>
                {SUGGESTIONS.map((question) => (
                  <button type="button" className="btn" key={question} onClick={() => ask(question)}>
                    {question}
                  </button>
                ))}
              </div>
            ) : (
              entries.map((entry, index) => <Turn key={index} {...entry} ask={ask} />)
            )}
          </div>
          <QuestionForm ask={goOn} field={field} />
        </aside>
      ) : null}
    </AskContext>
  )
}
