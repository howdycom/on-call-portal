import type { Metadata } from 'next'
import { MomentBars, RouteBar, TrendLine } from '../../../components/charts.tsx'
import { Pull, PullsHead } from '../../../components/pulls.tsx'
import { Ago, Badge, Panel, Section, StaleNotice, Unavailable, Updated } from '../../../components/ui.tsx'
import { productOf, PULL_WINDOW_DAYS, TIME_ZONE_LABEL, TREND_WEEKS, type ProductConfig } from '../../../lib/config.ts'
import { getMergedPulls, getOpenPulls, getReleases } from '../../../lib/data.ts'
import { formatDuration, formatNumber, list, plural } from '../../../lib/format.ts'
import {
  approvedOf,
  ENOUGH,
  groupsOf,
  timesOf,
  WHAT_TO_DO,
  type ApprovedPull,
  type Moment,
  type Moments,
  type Times,
  type TodoGroup,
  type Week,
} from '../../../lib/pull-times.ts'
import { freshness, readScope, type SearchParams } from '../../../lib/scope.ts'

export const metadata: Metadata = { title: 'How long changes take' }

/** What to know before looking at anything else. */
function headline(stuck: ApprovedPull[], slower: string[]): string {
  const needed = stuck.filter(({ approved }) => approved.todo !== 'queued').length
  const said = [
    stuck.length > 0 && `${plural(stuck.length, 'approved change has', 'approved changes have')} waited for over a day.`,
    needed > 0 && `${formatNumber(needed)} ${needed === 1 ? 'needs' : 'need'} somebody to do something.`,
    slower.length > 0 && `${list(slower)} ${slower.length === 1 ? 'takes' : 'take'} longer than before to reach production.`,
  ].filter(Boolean)
  return said.join(' ') || 'How long a change takes from review to production.'
}

/** How many of them each product has. */
const inEach = (pulls: ApprovedPull[], products: ProductConfig[]) =>
  products
    .map(({ id, name }) => ({ name, count: pulls.filter(({ product }) => product === id).length }))
    .filter(({ count }) => count > 0)
    .map(({ name, count }) => `${name} ${formatNumber(count)}`)
    .join(', ')

function StuckGroup({ group: { todo, pulls }, products, now }: { group: TodoGroup; products: ProductConfig[]; now: number }) {
  // Which label it is, or what holds it, is not in the title of the group.
  const says = todo === 'label' || todo === 'held'
  return (
    <Panel
      title={todo === 'queued' ? <span className="muted">{WHAT_TO_DO[todo]}</span> : WHAT_TO_DO[todo]}
      hint={products.length > 1 ? inEach(pulls, products) : null}
      aside={<span className="count">{formatNumber(pulls.length)}</span>}
    >
      <ul className="queue-list">
        {pulls.map((pull) => (
          <li key={pull.url}>
            <Pull pull={pull} product={productOf(pull.product).name}>
              Approved <Ago time={pull.approved.at} now={now} />.{says ? ` ${pull.approved.why}.` : ''}
            </Pull>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/** Only what got worse has a color. */
const CHANGE = {
  slower: <Badge tone="warn">Slower</Badge>,
  faster: <span className="muted">Faster</span>,
  same: null,
}

function ProductRow({ name, error, times, longest }: { name: string; error: string | null; times: Times | null; longest: number }) {
  if (!times) {
    return (
      <tr>
        <td>
          <strong>{name}</strong>
        </td>
        <td colSpan={3} className="muted">
          {error ? `No data. ${error}` : 'No approved change reached production in these days.'}
        </td>
      </tr>
    )
  }
  const { total, change, route, trend } = times
  const { median: latest } = trend.at(-1) as Week
  return (
    <tr>
      <td>
        <strong>{name}</strong>
      </td>
      <td data-label="Typical change">
        <strong className="typical">{formatDuration(total.median)}</strong>
      </td>
      {total.count < ENOUGH ? (
        <td colSpan={2} className="muted">
          Only {plural(total.count, 'change')}, too few to say more.
        </td>
      ) : (
        <>
          <td data-label="Where it goes">
            <RouteBar route={route} longest={longest} />
          </td>
          <td data-label={`Last ${TREND_WEEKS} weeks`}>
            <div className="trend">
              <TrendLine name={name} trend={trend} />
              {latest === null ? null : (
                <div className="nowrap">
                  {formatDuration(latest)}
                  <div className="sub">Last 7 days</div>
                </div>
              )}
              {change ? CHANGE[change] : null}
            </div>
          </td>
        </>
      )}
    </tr>
  )
}

const slowOnes = (moments: Moment[]) => moments.filter(({ slow }) => slow).map(({ name }) => name)

/** When only one is good and the slow ones are many, it is shorter to name the good one. */
function onlyGoodOne(moments: Moment[]): string | null {
  const good = moments.filter(({ median, slow }) => median !== null && !slow)
  return good.length === 1 && slowOnes(moments).length > 1 ? (good[0] as Moment).name : null
}

function slowDays(ready: Moment[]): string {
  const slow = slowOnes(ready)
  const best = onlyGoodOne(ready)
  if (best) return `${best} is the best day. The others take at least twice as long.`
  if (slow.length === 0) return 'No day makes a clear difference.'
  return `${list(slow)} ${slow.length === 1 ? 'takes' : 'take'} at least twice as long as the best day.`
}

function slowHours(merged: Moment[]): string {
  const slow = slowOnes(merged)
  if (merged.filter(({ median }) => median !== null).length < 2) return 'Too few changes to compare the hours.'
  const best = onlyGoodOne(merged)
  if (best) return `${best} is the best time. The others take at least twice as long.`
  if (slow.length === 0) return 'No hour makes a clear difference.'
  return `${list(slow).replaceAll(' After', ' after')}, at least twice as long as the best time.`
}

const MomentsCard = ({ name, moments: { ready, merged } }: { name: string; moments: Moments }) => (
  <article className="card moments">
    <h3>{name}</h3>
    <div>
      <h4>From ready to production, by the day when it was ready</h4>
      <p className="sub">{slowDays(ready)}</p>
      <MomentBars moments={ready} labelOf={(day) => day.slice(0, 3)} />
    </div>
    <div>
      <h4>Wait for a release, by the hour of the merge</h4>
      <p className="sub">{slowHours(merged)} Monday to Thursday.</p>
      <MomentBars moments={merged} />
    </div>
  </article>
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
  const fresh = freshness(loaded.flatMap(({ merged, open, releases }) => [merged, open, releases]))
  const stuck = loaded.flatMap(({ open }) => (open.state === 'ok' ? approvedOf(open.data, now).stuck : []))
  const unread = loaded.flatMap(({ product, open }) => (open.state === 'error' ? [{ ...product, error: open.error }] : []))
  const rows = loaded.map(({ product: { id, name }, merged, releases }) => {
    if (merged.state === 'error') return { id, name, error: merged.error, times: null }
    if (releases.state === 'error') return { id, name, error: releases.error, times: null }
    return { id, name, error: null, times: timesOf(merged.data, releases.data.releases, now) }
  })
  const longest = Math.max(0, ...rows.flatMap(({ times }) => (times && times.total.count >= ENOUGH ? [times.total.median] : [])))
  const told = rows.flatMap(({ id, name, times }) => (times?.moments ? [{ id, name, moments: times.moments }] : []))
  const untold = rows.filter(({ times }) => times && !times.moments).map(({ name }) => name)

  return (
    <>
      <PullsHead current="times" scope={scope}>
        {headline(
          stuck,
          rows.filter(({ times }) => times?.change === 'slower').map(({ name }) => name),
        )}
      </PullsHead>
      <StaleNotice fresh={fresh} />

      <Section
        title="Approved and stuck"
        note="Approved over a day ago and still open, by what to do with them."
        aside={<Updated scope="pulls" fresh={fresh} now={now} />}
      >
        {unread.map(({ id, name, error }) => (
          <Unavailable key={id} what={name} detail={error} />
        ))}
        {stuck.length > 0 ? (
          <div className="panels">
            {groupsOf(stuck).map((group) => (
              <StuckGroup key={group.todo} group={group} products={scope.products} now={now} />
            ))}
          </div>
        ) : unread.length === 0 ? (
          <p className="muted">Nothing approved has waited for a day.</p>
        ) : null}
      </Section>

      <Section
        title="From ready for review to production"
        note={`Approved changes that reached production in the last ${PULL_WINDOW_DAYS} days. Bots are left out.`}
      >
        <div className="bed bed-table">
          <table className="table times">
            <thead>
              <tr>
                <th>Product</th>
                <th>Typical change</th>
                <th>Where the time goes</th>
                <th>Last {TREND_WEEKS} weeks</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, ...row }) => (
                <ProductRow key={id} {...row} longest={longest} />
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {told.length > 0 ? (
        <Section title="When to have it ready" note={`Typical waits of the last ${TREND_WEEKS} weeks. ${TIME_ZONE_LABEL}.`}>
          {told.map(({ id, ...card }) => (
            <MomentsCard key={id} {...card} />
          ))}
          {untold.length > 0 ? <p className="sub moments-untold">Too few changes to tell for {list(untold)}.</p> : null}
        </Section>
      ) : null}
    </>
  )
}
