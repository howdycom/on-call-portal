import Link from 'next/link'
import { productOf } from '../lib/config.ts'
import { formatClock, formatDayClock, plural } from '../lib/format.ts'
import { alertAbout, careOf, openAlerts, type AlertGroup, type Care } from '../lib/on-call/alerts.ts'
import { leadOf } from '../lib/on-call/guide.ts'
import { current, nameOf } from '../lib/on-call/schedule.ts'
import type { OnCallState } from '../lib/on-call/types.ts'
import type { Finding, Snapshot } from '../lib/types.ts'
import { ExplainButton } from './copilot.tsx'
import { Ago, Badge, Out, StatusIcon, type Tone } from './ui.tsx'

const OLD_COPY_MS = 10 * 60_000
const HALF_DAY_MS = 12 * 3_600_000

/** The moment a copy of Slack is from, when it is too old to say it as if it were now. */
const oldCopy = (slack: Snapshot<AlertGroup[]>, now: number): number | null =>
  slack.state === 'ok' && (slack.refreshError || now - slack.at > OLD_COPY_MS) ? slack.at : null

const TONES: Record<Care['state'], Tone> = { onIt: 'ok', other: 'info', waiting: 'warn', done: 'neutral' }

function careText({ state, who }: Care, responsible: string | undefined): string {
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

interface AlertsProps {
  slack: Snapshot<AlertGroup[]>
  findings: Finding[]
  state: OnCallState
  now: number
}

/** The alerts of the last days in Slack, with the ones that nobody took first. */
export function AlertList({ slack, findings, state, now }: AlertsProps) {
  if (slack.state === 'error') {
    return (
      <div className="notice">
        <StatusIcon tone="neutral" />
        <div>
          <strong>The portal cannot see who is on each alert</strong>
          <p>{slack.error}</p>
        </div>
      </div>
    )
  }
  const { open, done } = openAlerts(slack.data, findings, state, now)
  const from = oldCopy(slack, now)
  return (
    <>
      {from ? (
        <div className="notice notice-stale" role="status">
          <StatusIcon tone="warn" />
          <div>
            <strong>This is a copy from {formatDayClock(from)}</strong>
            <p>{slack.refreshError ?? 'The portal is bringing it up to date.'}</p>
          </div>
        </div>
      ) : null}
      {open.length === 0 ? (
        <div className="notice">
          <StatusIcon tone={from ? 'neutral' : 'ok'} />
          <div>
            <strong>No other alerts are open</strong>
          </div>
        </div>
      ) : (
        <ul className="findings">
          {open.map(({ group: { key, latest, times }, care }) => (
            <li key={key} className="finding alert">
              <div className="finding-main">
                <h3>{latest.title}</h3>
                <p className="finding-facts">
                  <span>{productOf(latest.product).name}</span>
                  <span>{latest.source}</span>
                  <Ago time={latest.at} now={now} />
                  {times > 1 ? <span>{times} times</span> : null}
                  {latest.replies > 0 ? <span>{plural(latest.replies, 'reply', 'replies')}</span> : null}
                  <ExplainButton
                    question={`Explain this alert to me: “${latest.title}”, in ${productOf(latest.product).name}, from ${latest.source}.`}
                    alert={latest.id}
                  />
                </p>
              </div>
              <CareBadge care={care} />
              <Out href={latest.url}>Open in Slack</Out>
            </li>
          ))}
        </ul>
      )}
      {done.length > 0 ? <p className="team-note">{plural(done.length, 'more alert is', 'more alerts are')} closed.</p> : null}
    </>
  )
}

/** The same alerts in one line, for the front page. */
export function AlertSummary({ slack, findings, state, now }: AlertsProps) {
  if (slack.state === 'error') {
    return <p className="team-note">It is not known who is already on each problem. {slack.error}</p>
  }
  const { open } = openAlerts(slack.data, findings, state, now)
  const waiting = open.filter(({ care }) => care.state === 'waiting').length
  const from = oldCopy(slack, now)
  if (open.length === 0) return null
  const counts = [
    ...(waiting > 0 ? [`${plural(waiting, 'alert')} that nobody took yet`] : []),
    ...(open.length > waiting ? [`${plural(open.length - waiting, 'alert')} already taken`] : []),
  ]
  return (
    <p className="team-note">
      {from ? `In Slack, at ${formatDayClock(from)}` : 'Also in Slack'}: {counts.join(' and ')}.{' '}
      <Link href="/on-call#slack" className="link">
        See them
      </Link>
    </p>
  )
}
