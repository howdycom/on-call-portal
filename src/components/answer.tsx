import Link from 'next/link'
import { Fragment, type ReactNode } from 'react'
import { LINK } from '../lib/copilot/links.ts'

const MARKS = new RegExp(`\\*\\*(.+?)\\*\\*|\`([^\`]+)\`|${LINK.source}`, 'g')
const plain = (text: string) => text.replaceAll('\\[', '[')

function mark([, bold, code, label, href]: RegExpMatchArray): ReactNode {
  if (bold) return <strong>{styled(bold)}</strong>
  if (code) return <code>{plain(code)}</code>
  const content = styled(label as string)
  if ((href as string).startsWith('/')) {
    return (
      <Link href={href as string} className="link">
        {content}
      </Link>
    )
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className="link">
      {content}
    </a>
  )
}

/** Bold, code and links. Everything else stays as text, and nothing becomes HTML. */
function styled(text: string): ReactNode {
  const parts: ReactNode[] = []
  let read = 0
  for (const found of text.matchAll(MARKS)) {
    parts.push(plain(text.slice(read, found.index)), mark(found))
    read = found.index + found[0].length
  }
  parts.push(plain(text.slice(read)))
  return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)
}

const ITEM = /^\s*(?:[-*]|(\d+)[.)])\s+(.*)$/

interface Block {
  kind: 'ul' | 'ol' | 'p'
  /** The number of its first item, because a list goes on after a paragraph in the middle. */
  start?: number
  lines: string[]
}

/** The paragraphs and lists of an answer, in order. A blank line ends a paragraph, but not a list. */
function blocksOf(text: string): Block[] {
  const blocks: Block[] = []
  let blank = true
  for (const line of text.split('\n')) {
    const [, number, content = line] = ITEM.exec(line) ?? []
    const kind = content === line ? 'p' : number ? 'ol' : 'ul'
    const last = blocks.at(-1)
    if (line.trim()) {
      if (last?.kind === kind && !(blank && kind === 'p')) last.lines.push(content)
      else blocks.push({ kind, start: number ? Number(number) : undefined, lines: [content] })
    }
    blank = !line.trim()
  }
  return blocks
}

/** What Claude writes, in the few shapes that it was asked to use. */
export const Answer = ({ text }: { text: string }) =>
  blocksOf(text).map(({ kind, start, lines }, index) => {
    if (kind === 'p') return <p key={index}>{styled(lines.join(' '))}</p>
    const items = lines.map((line, position) => <li key={position}>{styled(line)}</li>)
    return kind === 'ol' ? (
      <ol key={index} start={start}>
        {items}
      </ol>
    ) : (
      <ul key={index}>{items}</ul>
    )
  })
