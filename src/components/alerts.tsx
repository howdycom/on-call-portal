import { formatClock, formatDayClock } from '../lib/format.ts'
import { alertAbout, careOf, type AlertGroup, type Care } from '../lib/on-call/alerts.ts'
import { leadOf } from '../lib/on-call/guide.ts'
import { current, nameOf } from '../lib/on-call/schedule.ts'
import type { OnCallState } from '../lib/on-call/types.ts'
import type { Finding, Snapshot } from '../lib/types.ts'
import { Badge, type Tone } from './ui.tsx'

const OLD_COPY_MS = 10 * 60_000
const HALF_DAY_MS = 12 * 3_600_000

/** The moment a copy is from, when it is too old to say it as if it were now. */
export const oldCopy = (copy: Snapshot<unknown>, now: number): number | null =>
  copy.state === 'ok' && (copy.refreshError || now - copy.at > OLD_COPY_MS) ? copy.at : null

/** Whether something was read now. What the configuration does not have is not missing. */
export const isCurrent = (copy: Snapshot<unknown> | null, now: number): boolean =>
  copy === null || (copy.state === 'ok' && oldCopy(copy, now) === null)

const TONES: Record<Care['state'], Tone> = { onIt: 'ok', other: 'info', waiting: 'warn', done: 'neutral' }

export function careText({ state, who }: Care, responsible?: string): string {
  if (state === 'onIt') return who && who !== responsible ? `${who} is on it` : 'On it'
  if (state === 'other') return `${who ?? 'Somebody else'} is looking`
  return state === 'done' ? 'Closed in Slack' : 'Not taken yet'
}

export const CareBadge = ({ care, responsible, from }: { care: Care; responsible?: string; from?: string | null }) => (
  <Badge tone={TONES[care.state]}>
    <span>
      {careText(care, responsible)}
      {from ? <span className="care-from"> at {from}</span> : null}
    </span>
  </Badge>
)

/** Whether who is responsible for a problem already took its alert, next to the name of that person. */
export function FindingCare({
  finding,
  slack,
  state,
  now,
  sayMissing,
}: {
  finding: Finding
  slack: Snapshot<AlertGroup[]>
  state: OnCallState
  now: number
  sayMissing?: boolean
}) {
  if (slack.state === 'error') return null
  const alert = alertAbout(finding, slack.data)
  if (!alert) return sayMissing ? <span className="muted">No alert in Slack</span> : null
  const slot = leadOf(finding)
  const from = oldCopy(slack, now)
  return (
    <CareBadge
      care={careOf(alert, state, slot, now)}
      responsible={nameOf(state, current(state, slot, now).personId)}
      from={from ? (now - from < HALF_DAY_MS ? formatClock(from) : formatDayClock(from)) : null}
    />
  )
}
