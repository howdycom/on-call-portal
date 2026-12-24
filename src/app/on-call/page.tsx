import type { Metadata } from 'next'
import Link from 'next/link'
import { isCurrent } from '../../components/alerts.tsx'
import { FindingList } from '../../components/findings.tsx'
import { OnCallViews, onDuty, Team } from '../../components/on-call.tsx'
import { StageList } from '../../components/releases.tsx'
import { NobodyHas, SignalList } from '../../components/signals.tsx'
import { GapList, Out, Section, StaleNotice, StatusIcon, Updated } from '../../components/ui.tsx'
import { DIRECT_SOURCES, productOf, PRODUCTS, TIME_ZONE_LABEL } from '../../lib/config.ts'
import { formatDayClock, list } from '../../lib/format.ts'
import { ALERT_CHANNELS } from '../../lib/on-call/alerts.ts'
import { GUIDE } from '../../lib/on-call/guide.ts'
import { current } from '../../lib/on-call/schedule.ts'
import { whoAmI } from '../../lib/on-call/session.ts'
import { triage } from '../../lib/on-call/signals.ts'
import { readOnCall } from '../../lib/on-call/store.ts'
import { loadOverview } from '../../lib/overview.ts'

export const metadata: Metadata = { title: 'On call' }
export const dynamic = 'force-dynamic'

export default async function OnCallPage() {
  const [state, { now, slack, errors, monitors, results, open, gaps, fresh }] = await Promise.all([
    readOnCall(),
    loadOverview(PRODUCTS),
  ])
  const { person: me } = await whoAmI(state)
  const onCall = onDuty(state, 'onCall', now)
  const releases = onDuty(state, 'releases', now)
  const { first } = triage({ slack, errors, monitors, findings: open, state, now })
  const allRead = gaps.length === 0 && isCurrent(errors, now) && isCurrent(monitors, now)
  const nothing = first.length === 0 ? 'Nothing to look at now' : 'Look at the other alerts'
  const readsSlack = slack.state === 'ok' && !slack.refreshError
  const unread = GUIDE.channels.filter(({ name, href }) => href && !(readsSlack && ALERT_CHANNELS.some((read) => read.name === name)))

  return (
    <>
      <div className="page-head">
        <div className="page-title">
          <h1>On call and releases</h1>
          <p>
            One team for {list(PRODUCTS.map((product) => product.name))}
            {onCall ? `, until ${formatDayClock(current(state, 'onCall', now).until)}, ${TIME_ZONE_LABEL}` : ''}.
          </p>
        </div>
        <OnCallViews current="now" />
      </div>
      <StaleNotice fresh={fresh} />

      <Team state={state} me={me} now={now} />

      <Section
        title={open.length === 0 ? nothing : `${open.length} to look at now`}
        note={onCall ? `${onCall.name} looks first.` : undefined}
        aside={<Updated scope="status" fresh={fresh} now={now} />}
      >
        <NobodyHas first={first} more={open.length > 0} readsSlack={slack.state === 'ok'} now={now} />
        {open.length > 0 ? <FindingList findings={open} state={state} slack={slack} now={now} steps /> : null}
        {open.length === 0 && first.length === 0 ? (
          <div className="notice">
            <StatusIcon tone={allRead ? 'ok' : 'neutral'} />
            <div>
              <strong>No problems in what was checked</strong>
              <p>Keep an eye on the alerts and channels below.</p>
            </div>
          </div>
        ) : null}
        {gaps.length > 0 ? (
          <div className="gaps-after">
            <GapList gaps={gaps} nameOf={(gap) => `${productOf(gap.product).name}, not checked`} />
          </div>
        ) : null}
      </Section>

      <Section
        id="slack"
        title={
          errors || monitors ? (
            <>
              Other alerts <span className="you">Beta</span>
            </>
          ) : (
            'Other alerts in Slack'
          )
        }
        note={
          <>
            {errors || monitors ? `What ${list(DIRECT_SOURCES)} say now, and who took it in Slack.` : 'Last 3 days.'}{' '}
            <span className="emoji">👀</span> from who is on call means “on it”, and <span className="emoji">✅</span> means
            closed.
            {errors || monitors ? ' Nobody gets a message or a call from this list.' : ''}
          </>
        }
      >
        <SignalList slack={slack} errors={errors} monitors={monitors} findings={open} state={state} now={now} />
      </Section>

      <Section title="Next releases" note={releases ? `${releases.name} runs them.` : undefined}>
        <StageList items={results} now={now} />
      </Section>

      <Section title="Is it something else?" note="Choose what happened to see what to do.">
        <div className="chips">
          {GUIDE.cases.map((item) => (
            <Link key={item.id} href={`/on-call/guide?topic=${item.id}`}>
              {item.title}
            </Link>
          ))}
        </div>
        {unread.length > 0 ? (
          <p className="watch">
            {readsSlack ? 'The portal does not show what people write.' : 'The portal does not read Slack.'} Also watch{' '}
            {unread.map((channel) => (
              <Out key={channel.name} href={channel.href as string}>
                {channel.name}
              </Out>
            ))}
          </p>
        ) : null}
      </Section>
    </>
  )
}
