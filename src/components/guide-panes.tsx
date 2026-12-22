'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useRef, type MouseEvent, type ReactNode } from 'react'
import { StatusIcon } from './icon.tsx'

export interface Topic {
  id: string
  title: string
  urgent?: boolean
  body: ReactNode
}

export interface TopicGroup {
  id: string
  title?: ReactNode
  topics: Topic[]
}

const GUIDE = '/on-call/guide'
const PHONE = '(max-width: 700px)'

/**
 * A list on the left and one topic on the right. On a phone it shows one or the other. The topic is in the address, so
 * it can be shared, and changing it does not ask the server for anything.
 */
export function GuidePanes({ groups }: { groups: TopicGroup[] }) {
  const asked = useSearchParams().get('topic')
  const box = useRef<HTMLDivElement>(null)
  const topics = groups.flatMap((group) => group.topics)
  const chosen = topics.find((item) => item.id === asked)
  const topic = chosen ?? topics[0]
  const go = (event: MouseEvent, href: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    window.history.pushState(null, '', href)
    if (window.matchMedia(PHONE).matches) requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start' }))
  }
  if (!topic) return null
  return (
    <div className={chosen ? 'panes panes-chosen' : 'panes'} ref={box}>
      <nav className="panes-list" aria-label="Topics">
        {groups.map((group) => (
          <div key={group.id}>
            {group.title ? <h2>{group.title}</h2> : null}
            {group.topics.map((item) => {
              const href = `${GUIDE}?topic=${item.id}`
              return (
                <Link
                  key={item.id}
                  href={href}
                  prefetch={false}
                  aria-current={item.id === topic.id ? 'true' : undefined}
                  onClick={(event) => go(event, href)}
                >
                  {item.title}
                  {item.urgent ? (
                    <>
                      <span className="sr-only">, urgent</span>
                      <StatusIcon tone="danger" size={15} />
                    </>
                  ) : null}
                </Link>
              )
            })}
          </div>
        ))}
      </nav>
      <div className="pane" aria-live="polite">
        <Link href={GUIDE} prefetch={false} className="link pane-back" onClick={(event) => go(event, GUIDE)}>
          All topics
        </Link>
        <h2>{topic.title}</h2>
        {topic.body}
      </div>
    </div>
  )
}
