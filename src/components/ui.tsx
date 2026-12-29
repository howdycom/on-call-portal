import type { ReactNode } from 'react'
import { TIME_ZONE_LABEL } from '../lib/config.ts'
import type { Scope } from '../lib/data.ts'
import { formatAgo, formatDayClock } from '../lib/format.ts'
import type { Freshness } from '../lib/scope.ts'
import type { Gap, ProductId, ProductState, ReleaseResult, Severity } from '../lib/types.ts'
import { StatusIcon, type Tone } from './icon.tsx'
import { RefreshForm } from './live.tsx'

export { StatusIcon, type Tone }

export const SEVERITY_TONE: Record<Severity, Tone> = { critical: 'danger', warning: 'warn', recovered: 'ok' }
export const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Problem', warning: 'Needs a look', recovered: 'Recovered' }

/** Where in the page each state is explained: the first problem of the product, or what was not checked of it. */
type Anchor = 'problem' | 'gap'
export const anchorOf = (anchor: Anchor, product: ProductId) => `${anchor}-${product}`

const STATES: Record<ProductState, { tone: Tone; label: string; anchor?: Anchor }> = {
  problem: { tone: 'danger', label: 'Problem', anchor: 'problem' },
  check: { tone: 'warn', label: 'Needs a look', anchor: 'problem' },
  clear: { tone: 'ok', label: 'No problems found' },
  partial: { tone: 'neutral', label: 'Partly checked', anchor: 'gap' },
  unknown: { tone: 'neutral', label: 'Partly checked', anchor: 'gap' },
}

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`badge badge-${tone}`}>
      <StatusIcon tone={tone} size={13} />
      {children}
    </span>
  )
}

/** The state of a product. When there is something to see about it, it goes there. */
export function StateBadge({
  state,
  product,
  name,
  href,
}: {
  state: ProductState
  product: ProductId
  name: string
  /** When what there is to see is in another page. */
  href?: string
}) {
  const { tone, label, anchor } = STATES[state]
  if (!anchor) return <Badge tone={tone}>{label}</Badge>
  return (
    <a href={href ?? `#${anchorOf(anchor, product)}`} className="badge-link">
      <Badge tone={tone}>
        {label}
        <span className="sr-only"> in {name}: go to it</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true" transform={href && 'rotate(-90)'}>
          <path d="M5 1.5v7M2 5.7l3 2.8 3-2.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Badge>
    </a>
  )
}

const RESULTS: Record<ReleaseResult, { tone: Tone; label: string }> = {
  success: { tone: 'ok', label: 'Released' },
  failure: { tone: 'danger', label: 'Failed' },
  running: { tone: 'info', label: 'In progress' },
  cancelled: { tone: 'neutral', label: 'Cancelled' },
}

export const ResultBadge = ({ result }: { result: ReleaseResult }) => (
  <Badge tone={RESULTS[result].tone}>{RESULTS[result].label}</Badge>
)

export function Ago({ time, now }: { time: string | number; now: number }) {
  return (
    <time dateTime={new Date(time).toISOString()} title={`${formatDayClock(time)}, ${TIME_ZONE_LABEL}`} suppressHydrationWarning>
      {formatAgo(time, now)}
    </time>
  )
}

export function Out({
  href,
  children,
  className,
  label,
}: {
  href: string
  children: ReactNode
  className?: string
  /** For who hears the page, when several links say the same. */
  label?: string
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className ?? 'link'} aria-label={label}>
      {children}
    </a>
  )
}

export const Updated = ({ scope, fresh, now }: { scope: Scope; fresh: Freshness; now: number }) => (
  <div className="page-tools">
    <span className="updated">
      {fresh.read ? 'Updated' : 'Tried'} <Ago time={fresh.at} now={now} />
    </span>
    <RefreshForm scope={scope} />
  </div>
)

export const StaleNotice = ({ fresh }: { fresh: Freshness }) =>
  fresh.stale.length > 0 ? (
    <div className="notice notice-stale" role="status">
      <StatusIcon tone="warn" />
      <div>
        <strong>Some of this is out of date</strong>
        <p>
          The oldest part is from {formatDayClock(fresh.at)}. {fresh.stale.join(' ')}
        </p>
      </div>
    </div>
  ) : null

export function PageHead({
  title,
  children,
  scope,
  fresh,
  now,
}: {
  title: ReactNode
  children?: ReactNode
  scope: Scope
  fresh: Freshness
  now: number
}) {
  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>{title}</h1>
          {children ? <p>{children}</p> : null}
        </div>
        <Updated scope={scope} fresh={fresh} now={now} />
      </div>
      <StaleNotice fresh={fresh} />
    </>
  )
}

/** One line that says what is inside, and the detail only for whoever opens it. Panels with the same group open one at a time. */
export function Panel({
  title,
  hint,
  aside,
  group,
  children,
}: {
  title: ReactNode
  hint: ReactNode
  aside?: ReactNode
  group?: string
  children: ReactNode
}) {
  return (
    <details className="panel" name={group}>
      <summary>
        <span className="panel-title">{title}</span>
        {aside}
        {hint ? <span className="panel-hint">{hint}</span> : null}
      </summary>
      <div className="panel-body">{children}</div>
    </details>
  )
}

export function Section({
  id,
  title,
  note,
  aside,
  children,
}: {
  id?: string
  title: ReactNode
  note?: ReactNode
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="section" id={id}>
      <div className="section-head">
        <div>
          <h2>{title}</h2>
          {note ? <p>{note}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function Unavailable({ what, detail }: { what: string; detail: string }) {
  return (
    <div className="notice">
      <StatusIcon tone="neutral" />
      <div>
        <strong>No data for {what}</strong>
        <p>{detail}</p>
      </div>
    </div>
  )
}

export function GapList({ gaps, nameOf }: { gaps: Gap[]; nameOf: (gap: Gap) => string }) {
  return (
    <ul className="gaps">
      {gaps.map((gap) => (
        <li
          key={`${gap.product}-${gap.source}`}
          id={gaps.find(({ product }) => product === gap.product) === gap ? anchorOf('gap', gap.product) : undefined}
        >
          <StatusIcon tone="neutral" />
          <div>
            <strong>
              {nameOf(gap)}: {gap.source}
            </strong>
            <p>{gap.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}
