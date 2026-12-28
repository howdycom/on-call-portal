import type { Metadata } from 'next'
import { StepBar, WeekTrend } from '../../../components/charts.tsx'
import { PullList, PullsHead } from '../../../components/pulls.tsx'
import { Ago, Badge, Section, StaleNotice, Unavailable, Updated } from '../../../components/ui.tsx'
import { PULL_WINDOW_DAYS, TREND_WEEKS } from '../../../lib/config.ts'
import { getMergedPulls, getOpenPulls, getReleases } from '../../../lib/data.ts'
import { formatDuration, formatNumber, list, plural } from '../../../lib/format.ts'
import { approvedOf, journeyOf, recentOnes, trendOf, type Approved, type ApprovedPull, type Trend } from '../../../lib/pull-times.ts'
import { freshness, readScope, type SearchParams } from '../../../lib/scope.ts'
import type { MergedPull, Release } from '../../../lib/types.ts'

export const metadata: Metadata = { title: 'How long changes take' }

const WEEKS_BEFORE = TREND_WEEKS - PULL_WINDOW_DAYS / 7
/** With fewer, one slow change moves all the numbers. */
const FEW = 20

/** What to know before looking at anything else. */
function headline(trends: { name: string; trend: Trend }[], stuck: number): string {
  const named = (change: Trend['change']) => trends.filter(({ trend }) => trend.change === change).map(({ name }) => name)
  const [slower, faster, same] = [named('slower'), named('faster'), named('same')]
  const than = `than in the ${WEEKS_BEFORE} weeks before`
  const said = [
    slower.length > 0 && `${list(slower)} ${slower.length === 1 ? 'takes' : 'take'} longer to merge what is approved ${than}.`,
    faster.length > 0 && `${list(faster)} ${faster.length === 1 ? 'takes' : 'take'} less ${slower.length > 0 ? 'than before' : `to merge what is approved ${than}`}.`,
    slower.length + faster.length === 0 && same.length > 0 && `What is approved takes about as long to merge as in the ${WEEKS_BEFORE} weeks before.`,
    stuck > 0 && `${plural(stuck, 'approved change has', 'approved changes have')} waited for over a day.`,
  ].filter(Boolean)
  return said.join(' ') || 'How long a change takes from review to production.'
}

function Steps({ name, pulls, releases }: { name: string; pulls: MergedPull[]; releases: Release[] }) {
  const journey = journeyOf(pulls, releases)
  if (!journey) {
    return (
      <li>
        <h3>{name}</h3>
        <p className="muted">Nothing that was approved in these days is known to be in production.</p>
      </li>
    )
  }
  const { total, steps } = journey
  const others = pulls.length - total.count
  return (
    <li>
      <header>
        <h3>{name}</h3>
        <span>
          <strong>{formatDuration(total.median)}</strong> in all, 9 in 10 within {formatDuration(total.p90)}
        </span>
      </header>
      <StepBar name={name} steps={steps} />
      <p className="sub">
        {plural(total.count, 'change')}
        {total.count < FEW ? ', so few that a slow one moves all of this' : ''}.
        {others > 0 ? ` ${formatNumber(others)} more ${others === 1 ? 'is' : 'are'} not in production yet or had no approval.` : ''}
      </p>
    </li>
  )
}

/** Only what got worse has a color. */
const CHANGE = {
  slower: <Badge tone="warn">Slower</Badge>,
  faster: <span className="muted">Faster</span>,
  same: <span className="muted">About the same</span>,
}

function TrendCard({ name, trend: { weeks, now, before, change } }: { name: string; trend: Trend }) {
  return (
    <article className="card trend">
      <header>
        <h3>{name}</h3>
        {change ? CHANGE[change] : null}
      </header>
      {change && now && before ? (
        <>
          <p>
            <strong>{formatDuration(now.median)}</strong> in the last {PULL_WINDOW_DAYS} days, {formatDuration(before.median)} in the{' '}
            {WEEKS_BEFORE} weeks before
          </p>
          <WeekTrend name={name} weeks={weeks} />
        </>
      ) : (
        <p className="muted">Too few changes to see a trend: {formatNumber(now?.count ?? 0)} in the last {PULL_WINDOW_DAYS} days.</p>
      )}
    </article>
  )
}

const Stuck = ({ name, approved: { total, stuck, reasons }, now }: { name: string; approved: Approved; now: number }) => (
  <PullList<ApprovedPull>
    title={name}
    count={total > 0 ? `${formatNumber(stuck.length)} of ${formatNumber(total)} approved` : null}
    pulls={stuck}
    none={total > 0 ? 'Nothing approved has waited for a day.' : 'Nothing approved is open.'}
    end={reasons.length > 1 ? `${reasons.map(({ why, count }) => `${why}: ${formatNumber(count)}`).join('. ')}.` : null}
  >
    {({ approved: { at, why } }) => (
      <>
        Approved <Ago time={at} now={now} />. {why}
      </>
    )}
  </PullList>
)

export default async function TimesPage({ searchParams }: { searchParams: SearchParams }) {
  const scope = await readScope(searchParams)
  const loaded = await Promise.all(
    scope.products.map(async (product) => {
      const [merged, open, releases] = await Promise.all([getMergedPulls(product.id), getOpenPulls(product.id), getReleases(product.id)])
      return { product, merged, open, releases }
    }),
  )
  const now = Date.now()
  const fresh = freshness(loaded.flatMap(({ merged, open }) => [merged, open]))
  const trends = loaded.map(({ product: { id, name }, merged }) => ({
    id,
    name,
    error: merged.state === 'error' ? merged.error : null,
    trend: trendOf(merged.state === 'ok' ? merged.data : [], now),
  }))
  const approved = loaded.map(({ product: { id, name }, open }) => ({
    id,
    name,
    error: open.state === 'error' ? open.error : null,
    pulls: approvedOf(open.state === 'ok' ? open.data : [], now),
  }))

  return (
    <>
      <PullsHead current="times" scope={scope}>
        {headline(
          trends,
          approved.reduce((sum, { pulls }) => sum + pulls.stuck.length, 0),
        )}
      </PullsHead>
      <StaleNotice fresh={fresh} />

      <Section
        title="Where the time goes"
        note={`From ready for review to production, over the last ${PULL_WINDOW_DAYS} days. Bots are left out.`}
        aside={<Updated scope="pulls" fresh={fresh} now={now} />}
      >
        <ul className="card journeys">
          {loaded.map(({ product: { id, name }, merged, releases }) =>
            merged.state === 'ok' && releases.state === 'ok' ? (
              <Steps key={id} name={name} pulls={recentOnes(merged.data, now)} releases={releases.data.releases} />
            ) : (
              <li key={id}>
                <h3>{name}</h3>
                <p className="muted">No data. {[merged, releases].find((part) => part.state === 'error')?.error}</p>
              </li>
            ),
          )}
        </ul>
      </Section>

      <Section title="From approved to merged" note="Median by week, from the last approval. Each product has its own scale.">
        <div className="queues">
          {trends.map(({ id, name, error, trend }) =>
            error ? <Unavailable key={id} what={name} detail={error} /> : <TrendCard key={id} name={name} trend={trend} />,
          )}
        </div>
      </Section>

      <Section title="Approved over a day ago and still open" note="The oldest approval first.">
        <div className="queues">
          {approved.map(({ id, name, error, pulls }) =>
            error ? <Unavailable key={id} what={name} detail={error} /> : <Stuck key={id} name={name} approved={pulls} now={now} />,
          )}
        </div>
      </Section>
    </>
  )
}
