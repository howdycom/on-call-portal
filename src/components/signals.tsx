import Link from 'next/link'
import type { ReactNode } from 'react'
import { productOf } from '../lib/config.ts'
import { formatAgo, formatDay, formatDayClock, formatDuration, formatNumber, list, plural } from '../lib/format.ts'
import { channelFor, type AlertGroup } from '../lib/on-call/alerts.ts'
import { triage, volumeOf, type Signal } from '../lib/on-call/signals.ts'
import type { OnCallState } from '../lib/on-call/types.ts'
import type { FailingMonitor, Finding, Snapshot, TrackedError } from '../lib/types.ts'
import { CareBadge, isCurrent, oldCopy } from './alerts.tsx'
import { DayStrip } from './charts.tsx'
import { ExplainButton } from './copilot.tsx'
import { Ago, Badge, Out, StatusIcon, type Tone } from './ui.tsx'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const LISTED = 8
const LISTED_PARTS = 3

interface SignalsProps {
  slack: Snapshot<AlertGroup[]>
  errors: Snapshot<TrackedError[]> | null
  monitors: Snapshot<FailingMonitor[]> | null
  findings: Finding[]
  state: OnCallState
  now: number
}

const TONE_LABEL: Partial<Record<Tone, string>> = {
  danger: 'Problem',
  warn: 'Needs a look',
  info: 'Good to know',
  neutral: 'No data',
}

function toneOf({ monitor }: Signal): Tone {
  if (monitor?.state === 'failing') return 'danger'
  return monitor?.state === 'noData' ? 'neutral' : 'warn'
}

const times = (count: number) => plural(count, 'time')
const lasting = (since: string, now: number) => formatDuration((now - Date.parse(since)) / HOUR)

function ErrorWords({ error, reason, now }: { error: TrackedError; reason: Signal['reason']; now: number }) {
  const { week, usual } = volumeOf(error, now)
  const recent = `${times(error.last24Hours)} in 24 hours, ${formatNumber(week)} in 7 days.`
  if (reason === 'back') {
    return (
      <>
        <strong>It came back</strong> after it was resolved in Sentry. {recent}
      </>
    )
  }
  if (reason === 'new') {
    return (
      <>
        <strong>New.</strong>{' '}
        {error.total === 1
          ? `It happened once, ${formatAgo(error.firstSeen, now)}.`
          : `First time ${formatAgo(error.firstSeen, now)}, and ${times(error.total)} since then.`}
      </>
    )
  }
  if (reason === 'growing') {
    const against = usual < 1 ? 'less than 1' : formatNumber(Math.round(usual))
    return (
      <>
        <strong>It is growing.</strong> {times(error.last24Hours)} in 24 hours, against {against} on a usual day.
      </>
    )
  }
  if (reason === 'often') {
    return (
      <>
        <strong>It happens a lot, and it goes on.</strong> {times(week)} in 7 days, {formatNumber(error.last24Hours)} of them in
        the last 24 hours.
      </>
    )
  }
  return error.last24Hours === 0 ? `Not in the last 24 hours. ${times(week)} in 7 days.` : recent
}

const MONITOR_WORDS = { failing: 'Failing', warning: 'Close to failing', noData: 'No data' }

function MonitorWords({ monitor, now }: { monitor: FailingMonitor; now: number }) {
  const { state, since, parts } = monitor
  return (
    <>
      <strong>
        {MONITOR_WORDS[state]} {since ? `for ${lasting(since, now)}` : 'now'}
      </strong>
      {parts.length > 1 ? ` in ${parts.length} places` : ''}.
    </>
  )
}

/** What the row of an error does not have, which the portal writes and not the copilot. */
function ErrorFacts({ signal, error, now }: { signal: Signal; error: TrackedError; now: number }) {
  const { week, before } = volumeOf(error, now)
  const facts = {
    'Last 7 days': `${times(week)}, ${before === 0 ? 'none' : formatNumber(before)} in the 7 before`,
    'First time': formatAgo(error.firstSeen, now),
  }
  return (
    <div className="copilot-facts">
      <DayStrip days={error.days} name={signal.title} />
      <div className="copilot-axis">
        <span>{formatDay(now - (error.days.length - 1) * DAY)}</span>
        <span>Times per day</span>
        <span>Today so far, in UTC</span>
      </div>
      <dl className="facts">
        {Object.entries(facts).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function Facts({ signal, now }: { signal: Signal; now: number }) {
  const { product, source, title, error, monitor, alert } = signal
  const about = `“${title}”, in ${productOf(product).name}, from ${source}.`
  const parts = monitor?.parts ?? []
  return (
    <p className="finding-facts">
      <span>{productOf(product).name}</span>
      <span>{source}</span>
      {error ? <span className="mono">{error.name}</span> : null}
      {parts.length > 0 ? (
        <span className="mono">
          {parts.slice(0, LISTED_PARTS).join(', ')}
          {parts.length > LISTED_PARTS ? ` and ${parts.length - LISTED_PARTS} more` : ''}
        </span>
      ) : null}
      {error && error.people > 0 ? <span>{plural(error.people, 'person', 'people')} affected</span> : null}
      {error ? (
        <span>
          Last time <Ago time={error.lastSeen} now={now} />
        </span>
      ) : null}
      {alert && !error && !monitor ? <Ago time={alert.latest.at} now={now} /> : null}
      {alert && !error && !monitor && alert.times > 1 ? <span>{alert.times} times</span> : null}
      {alert && alert.latest.replies > 0 ? <span>{plural(alert.latest.replies, 'reply', 'replies')}</span> : null}
      <ExplainButton
        question={`Explain this ${error ? 'error' : 'alert'} to me: ${about}`}
        alert={alert?.latest.id ?? signal.id}
        facts={error ? <ErrorFacts signal={signal} error={error} now={now} /> : undefined}
      />
    </p>
  )
}

/** Who has it. With nothing in Slack to react to, where to say it. */
function InSlack({ signal, readsSlack, now }: { signal: Signal; readsSlack: boolean; now: number }) {
  const { care, alert, product, recoveredInSlack } = signal
  if (care?.state === 'done' && now - (alert as AlertGroup).latest.at > DAY) return <Badge tone="warn">Closed, but it goes on</Badge>
  if (care) return <CareBadge care={care} />
  if (!readsSlack) return <span className="muted">Not known who has it</span>
  const { name, url } = channelFor(product)
  return (
    <div className="signal-care">
      <span>{recoveredInSlack ? 'Recovered in Slack' : 'No alert in Slack'}</span>
      <span>
        On it? Say so in{' '}
        {url ? (
          <Out href={url} className="link nowrap" label={`${name}: ${signal.title}`}>
            {name}
          </Out>
        ) : (
          name
        )}
      </span>
    </div>
  )
}

const OpenIn = ({ tool, href, title }: { tool: string; href: string; title: string }) => (
  <Out href={href} label={`Open in ${tool}: ${title}`}>
    Open in {tool}
  </Out>
)

function SignalRow({
  signal,
  now,
  readsSlack,
  withDays,
}: {
  signal: Signal
  now: number
  readsSlack: boolean
  withDays: boolean
}) {
  const { error, monitor, alert } = signal
  const tone = toneOf(signal)
  return (
    <li className={withDays ? 'finding signal signal-wide' : 'finding signal'}>
      <StatusIcon tone={tone} size={20} />
      <div className="finding-main">
        <h4>
          <span className="sr-only">{TONE_LABEL[tone]}: </span>
          {signal.title}
        </h4>
        {error ? (
          <p>
            <ErrorWords error={error} reason={signal.reason} now={now} />
          </p>
        ) : monitor ? (
          <p>
            <MonitorWords monitor={monitor} now={now} />
          </p>
        ) : null}
        <Facts signal={signal} now={now} />
      </div>
      {withDays ? (
        <div className="signal-days">
          {error ? (
            <>
              <DayStrip days={error.days} name={signal.title} />
              <span className="sub">Last 14 days</span>
            </>
          ) : null}
        </div>
      ) : null}
      <InSlack signal={signal} readsSlack={readsSlack} now={now} />
      <div className="signal-links">
        {alert ? <OpenIn tool="Slack" href={alert.latest.url} title={signal.title} /> : null}
        {error ? <OpenIn tool="Sentry" href={error.url} title={signal.title} /> : null}
        {monitor ? <OpenIn tool="Datadog" href={monitor.url} title={signal.title} /> : null}
      </div>
    </li>
  )
}

function Notice({ tone, title, children }: { tone: Tone; title: string; children?: ReactNode }) {
  return (
    <div className={tone === 'warn' ? 'notice notice-stale' : 'notice'} role={tone === 'warn' ? 'status' : undefined}>
      <StatusIcon tone={tone} />
      <div>
        <strong>{title}</strong>
        {children ? <p>{children}</p> : null}
      </div>
    </div>
  )
}

/** What could not be read of Sentry or Datadog, or from when it is. */
function SourceNotice({
  what,
  snapshot,
  readsSlack,
  now,
}: {
  what: string
  snapshot: Snapshot<unknown> | null
  readsSlack: boolean
  now: number
}) {
  if (!snapshot) return null
  if (snapshot.state === 'error') {
    return (
      <Notice tone="neutral" title={`The portal cannot see the ${what}`}>
        {snapshot.error} {readsSlack ? 'Only the ones that arrive in Slack are here.' : 'None of them is here.'}
      </Notice>
    )
  }
  return <OldNotice what={`The ${what} are`} snapshot={snapshot} now={now} />
}

function OldNotice({
  what,
  snapshot,
  now,
}: {
  what: string
  snapshot: Extract<Snapshot<unknown>, { state: 'ok' }>
  now: number
}) {
  const from = oldCopy(snapshot, now)
  return from ? (
    <Notice tone="warn" title={`${what} a copy from ${formatDayClock(from)}`}>
      {snapshot.refreshError ?? 'The portal is bringing it up to date.'}
    </Notice>
  ) : null
}

function Waiting({ later, now }: { later: ReturnType<typeof triage>['later']; now: number }) {
  const { errors, monitors } = later
  const silent = monitors.filter(({ state }) => state === 'noData').length
  const warnings = monitors.length - silent
  const counts = [
    ...(errors.length > 0 ? [`${plural(errors.length, 'error')} that can wait`] : []),
    ...(warnings > 0 ? [plural(warnings, 'old warning')] : []),
    ...(silent > 0 ? [`${plural(silent, 'monitor')} with no data for days`] : []),
  ]
  if (counts.length === 0) return null
  return (
    <details className="fold fold-more">
      <summary>See {list(counts)}</summary>
      <p className="fold-note">
        {errors.length > 0
          ? 'An error is here when it stopped a day ago or more, or when it is not new, does not grow and does not happen a lot. To take one out, archive it in Sentry. '
          : ''}
        {monitors.length > 0 ? 'A monitor is here after a week with a warning or without data. One that fails never is. To take one out, mute it in Datadog.' : ''}
      </p>
      <ul className="changes">
        {errors.map((error) => (
          <li key={error.key}>
            <span>
              <Out href={error.url}>{error.title}</Out>
            </span>
            <span className="sub">
              {productOf(error.product).name}, {error.name}, {times(error.week)} in 7 days
            </span>
          </li>
        ))}
        {monitors.map((monitor) => (
          <li key={monitor.key}>
            <span>
              <Out href={monitor.url}>{monitor.title}</Out>
            </span>
            <span className="sub">
              {productOf(monitor.product).name}, {MONITOR_WORDS[monitor.state].toLowerCase()} for{' '}
              {lasting(monitor.since as string, now)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

/** Each problem once, with what Sentry, Datadog and Slack say about it, and first what nobody has. */
export function SignalList(props: SignalsProps) {
  const { slack, errors, monitors, now } = props
  const { first, taken, noData, later, closed } = triage(props)
  const direct = errors !== null || monitors !== null
  const readsSlack = slack.state === 'ok'
  const allRead = [slack, errors, monitors].every((snapshot) => isCurrent(snapshot, now))
  const rows = (signals: Signal[]) => (
    <ul className="findings">
      {signals.map((signal) => (
        <SignalRow key={signal.id} signal={signal} now={now} readsSlack={readsSlack} withDays={errors !== null} />
      ))}
    </ul>
  )
  return (
    <>
      {slack.state === 'error' ? (
        <Notice tone="neutral" title="The portal cannot see who is on each alert">
          {slack.error}
        </Notice>
      ) : (
        <OldNotice what={direct ? 'What is in Slack is' : 'This is'} snapshot={slack} now={now} />
      )}
      <SourceNotice what="errors in Sentry" snapshot={errors} readsSlack={readsSlack} now={now} />
      <SourceNotice what="monitors in Datadog" snapshot={monitors} readsSlack={readsSlack} now={now} />

      {first.length + taken.length + noData.length === 0 && (readsSlack || direct) ? (
        <Notice
          tone={allRead ? 'ok' : 'neutral'}
          title={allRead ? 'No other alerts are open' : 'No other alerts are open in what was read'}
        />
      ) : null}
      {first.length > 0 ? (
        <>
          {readsSlack ? <h3 className="findings-label">Nobody said they are on these</h3> : null}
          {rows(first.slice(0, LISTED))}
          {first.length > LISTED ? (
            <details className="fold">
              <summary>See {first.length - LISTED} more that nobody said they are on</summary>
              {rows(first.slice(LISTED))}
            </details>
          ) : null}
        </>
      ) : null}
      {taken.length > 0 ? (
        <>
          <h3 className="findings-label">Somebody is on these</h3>
          {rows(taken)}
        </>
      ) : null}
      {noData.length > 0 ? (
        <>
          <h3 className="findings-label">No data, so nobody knows</h3>
          <ul className="gaps">
            {noData.map(({ id, product, title, monitor }) => (
              <li key={id}>
                <StatusIcon tone="neutral" />
                <div>
                  <strong>
                    {productOf(product).name}, no data from “{title}”
                  </strong>
                  <NoData monitor={monitor as FailingMonitor} now={now} />
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <Waiting later={later} now={now} />
      {closed > 0 ? <p className="team-note">{plural(closed, 'more alert is', 'more alerts are')} closed.</p> : null}
    </>
  )
}

const NoData = ({ monitor, now }: { monitor: FailingMonitor; now: number }) => (
  <p>
    Nothing {monitor.since ? `arrived in Datadog for ${lasting(monitor.since, now)}` : 'arrives in Datadog'}, so this may be well
    or not. <Out href={monitor.url}>Open in Datadog</Out>
  </p>
)

const WHY: Record<NonNullable<Signal['reason']>, string> = {
  back: 'it came back',
  new: 'it is new',
  growing: 'it is growing',
  often: 'it happens a lot, and it goes on',
}

function whyOf({ monitor, reason }: Signal, now: number): string {
  if (monitor) {
    return `: ${MONITOR_WORDS[monitor.state].toLowerCase()} ${monitor.since ? `for ${lasting(monitor.since, now)}` : 'now'}`
  }
  return reason ? `: ${WHY[reason]}` : ''
}

/** What nobody has, for who does not get to the list. It goes next to what the checks of the portal found, if they did. */
export function NobodyHas({ first, more, readsSlack, now }: { first: Signal[]; more: boolean; readsSlack: boolean; now: number }) {
  const [worst] = first
  if (!worst) return null
  const one = first.length === 1
  return (
    <div className="notice notice-next">
      <StatusIcon tone={toneOf(worst)} />
      <div>
        <strong>
          {first.length} {more ? 'more ' : ''}to look at{readsSlack ? `, and nobody said they are on ${one ? 'it' : 'them'}` : ''}
        </strong>
        <p>
          {one ? '' : 'First, '}“{worst.title}”, in {productOf(worst.product).name}
          {whyOf(worst, now)}.{' '}
          <Link href="/on-call#slack" className="link">
            {one ? 'See it' : `See the ${first.length}`}
          </Link>
        </p>
      </div>
    </div>
  )
}

/** What the front page could not read, or from when it is. */
export function SignalGaps({ slack, errors, monitors, now }: Pick<SignalsProps, 'slack' | 'errors' | 'monitors' | 'now'>) {
  const unread = [
    ...(errors?.state === 'error' ? ['the errors in Sentry'] : []),
    ...(monitors?.state === 'error' ? ['the monitors in Datadog'] : []),
  ]
  const copies = Object.entries({ Slack: slack, Sentry: errors, Datadog: monitors }).flatMap(([name, snapshot]) => {
    const from = snapshot && oldCopy(snapshot, now)
    return from ? [`What is in ${name} is a copy from ${formatDayClock(from)}.`] : []
  })
  const words = [
    ...(slack.state === 'error' ? [`It is not known who is already on each problem. ${slack.error}`] : []),
    ...(unread.length > 0 ? [`The portal cannot see ${list(unread)}.`] : []),
    ...copies,
  ]
  return words.length > 0 ? <p className="team-note">{words.join(' ')}</p> : null
}
