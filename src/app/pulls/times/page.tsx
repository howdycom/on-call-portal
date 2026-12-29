import type { Metadata } from 'next'
import { WeekLine } from '../../../components/charts.tsx'
import { Pull, PullsHead } from '../../../components/pulls.tsx'
import { Ago, Badge, Panel, Section, StaleNotice, Unavailable, Updated } from '../../../components/ui.tsx'
import { productOf, PULL_WINDOW_DAYS, TREND_WEEKS, type ProductConfig } from '../../../lib/config.ts'
import { getMergedPulls, getOpenPulls, getReleases } from '../../../lib/data.ts'
import { formatDuration, formatNumber, list, plural } from '../../../lib/format.ts'
import {
  approvedOf,
  ENOUGH,
  groupsOf,
  longestOf,
  STEPS,
  timesOf,
  WHAT_TO_DO,
  type ApprovedPull,
  type Step,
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

const inChanges = ({ name, longestIn }: Step) => `${name.toLowerCase()}, in ${formatNumber(longestIn)}`

function ProductRow({ name, error, times }: { name: string; error: string | null; times: Times | null }) {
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
  const { total, change, steps, weeks } = times
  const [longest, close] = longestOf(steps) as [Step, Step?]
  const { median: latest } = weeks.at(-1) as Week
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
          <td data-label="Waits the most for">
            <span>{longest.name}</span>
            <div className="sub">
              In {formatNumber(longest.longestIn)} of {plural(total.count, 'change')}
              {close ? `; ${inChanges(close)}` : ''}
            </div>
          </td>
          <td data-label={`Last ${TREND_WEEKS} weeks`}>
            <div className="week-trend">
              <WeekLine name={name} weeks={weeks} />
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

/** What most changes skip has no time worth telling. */
const typicalOf = ({ name, median }: Step) => (name === 'Another approval' && median < 1 / 60 ? 'Most skip it' : formatDuration(median))

const StepsTable = ({ rows }: { rows: { id: string; name: string; steps: Step[] }[] }) => (
  <details className="fold">
    <summary>See each step</summary>
    <p className="sub">The typical wait in each one. They do not add up to the typical change.</p>
    <div className="bed bed-table">
      <table className="table">
        <thead>
          <tr>
            <th>Product</th>
            {STEPS.map((step) => (
              <th key={step}>{step}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, name, steps }) => (
            <tr key={id}>
              <td>
                <strong>{name}</strong>
              </td>
              {steps.map((step) => (
                <td key={step.name} data-label={step.name}>
                  {typicalOf(step)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>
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
  const known = rows.flatMap(({ id, name, times }) => (times && times.total.count >= ENOUGH ? [{ id, name, steps: times.steps }] : []))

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
                <th>Waits the most for</th>
                <th>Last {TREND_WEEKS} weeks</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, ...row }) => (
                <ProductRow key={id} {...row} />
              ))}
            </tbody>
          </table>
        </div>
        {known.length > 0 ? <StepsTable rows={known} /> : null}
      </Section>
    </>
  )
}
