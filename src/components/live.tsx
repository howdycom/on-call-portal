'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'
import { refreshPage } from '../app/actions.ts'
import type { Scope } from '../lib/data.ts'

const REFRESH_EVERY_MS = 30_000

export function AutoRefresh() {
  const router = useRouter()
  useEffect(() => {
    const update = () => {
      if (document.visibilityState === 'visible') router.refresh()
    }
    const timer = setInterval(update, REFRESH_EVERY_MS)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [router])
  return null
}

function RefreshButton() {
  const { pending } = useFormStatus()
  return (
    <button className="btn" type="submit" disabled={pending}>
      <svg className={pending ? 'spin' : undefined} width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 1.5v3h-3"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {pending ? 'Refreshing' : 'Refresh'}
    </button>
  )
}

export function RefreshForm({ scope }: { scope: Scope }) {
  return (
    <form action={refreshPage}>
      <input type="hidden" name="scope" value={scope} />
      <RefreshButton />
    </form>
  )
}

interface Tip {
  value: string
  label: string
  x: number
  y: number
}

const TIP_MARGIN = 8

/** One tooltip for every mark: any element with data-tip shows it on hover and on keyboard focus. */
export function TipLayer() {
  const [tip, setTip] = useState<Tip | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const show = (event: Event) => {
      const mark = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null
      if (!mark) return setTip(null)
      const { left, top, width } = mark.getBoundingClientRect()
      setTip({ value: mark.dataset.tip as string, label: mark.dataset.tipLabel ?? '', x: left + width / 2, y: top })
    }
    const hide = () => setTip(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide()
    }
    document.addEventListener('pointerover', show)
    document.addEventListener('focusin', show)
    document.addEventListener('focusout', hide)
    document.addEventListener('scroll', hide, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerover', show)
      document.removeEventListener('focusin', show)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('scroll', hide, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    const element = box.current
    if (!element || !tip) return
    const { width, height } = element.getBoundingClientRect()
    const left = Math.min(Math.max(TIP_MARGIN, tip.x - width / 2), window.innerWidth - width - TIP_MARGIN)
    const above = tip.y - height - TIP_MARGIN
    element.style.left = `${left}px`
    element.style.top = `${above > TIP_MARGIN ? above : tip.y + 28}px`
    element.style.opacity = '1'
  }, [tip])

  if (!tip) return null
  return (
    <div className="tip" ref={box} role="tooltip" key={`${tip.x}-${tip.y}-${tip.value}`}>
      <strong>{tip.value}</strong>
      <span>{tip.label}</span>
    </div>
  )
}
