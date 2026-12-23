import type { Metadata } from 'next'
import Link from 'next/link'
import { AgeBars, DailyColumns, DurationCell, sharedCeiling, WAITING_LABEL, WAITING_ORDER } from '../../components/charts.tsx'
import { MergeQueues } from '../../components/merge-queue.tsx'
import { Ago, Out, PageHead, Section, StatusIcon, Unavailable } from '../../components/ui.tsx'
import { OLD_PULL_DAYS, productOf, PULL_WINDOW_DAYS } from '../../lib/config.ts'
import { getMergedPulls, getOpenPulls, getReleases } from '../../lib/data.ts'
import { formatNumber, plural } from '../../lib/format.ts'
import { AGE_BUCKETS, ageInDays, approvalToMerge, mergeToProduction, readyToMerge } from '../../lib/pull-math.ts'
import { freshness, readScope, type SearchParams } from '../../lib/scope.ts'
import { dayKey, recentDays } from '../../lib/sources/github.ts'
import type { Distribution, MergedPull, Release, Waiting } from '../../lib/types.ts'

export const metadata: Metadata = { title: 'Pull requests' }

const LISTED = 10

const STAGES: {
  title: string
  note: string
  measure: (pulls: MergedPull[], releases: Release[] | null) => Distribution | null
}[] = [
  { title: 'Ready to merged', note: 'From ready for review', measure: (pulls) => readyToMerge(pulls) },
  { title: 'Approved to merged', note: 'From the last approval', measure: (pulls) => approvalToMerge(pulls) },
  {
    title: 'Merged to production',
    note: 'Until the release finished',
    measure: (pulls, releases) => (releases ? mergeToProduction(pulls, releases) : null),
  },
]

const isWaiting = (value: unknown): value is Waiting => WAITING_ORDER.includes(value as Waiting)

export default async function PullsPage({ searchParams }: { searchParams: SearchParams }) {
  const { products, selected } = await readScope(searchParams)
  const params = await searchParams
  const waitingFilter = isWaiting(params.waiting) ? params.waiting : null
  const showAll = params.all === '1'
  const loaded = await Promise.all(
    products.map(async (product) => {
      const [merged, open, releases] = await Promise.all([
        getMergedPulls(product.id),
        getOpenPulls(product.id),
        getReleases(product.id),
      ])
      return { product, merged, open, releases }
    }),
  )
  const now = Date.now()
  const days = recentDays(PULL_WINDOW_DAYS, now)
  const firstDay = days[0] as string

  const flows = loaded.map(({ product, merged, releases }) => {
    const pulls = merged.state === 'ok' ? merged.data.filter((pull) => !pull.bot) : []
    const current = pulls.filter((pull) => dayKey(pull.mergedAt) >= firstDay)
    const earlier = pulls.filter((pull) => dayKey(pull.mergedAt) < firstDay)
    const history = releases.state === 'ok' ? releases.data.releases : null
    return {
      product,
      error: merged.state === 'error' ? merged.error : null,
      counts: days.map((day) => current.filter((pull) => dayKey(pull.mergedAt) === day).length),
      stages: STAGES.map((stage) => ({ now: stage.measure(current, history), before: stage.measure(earlier, history) })),
    }
  })
  const longest = Math.max(1, ...flows.flatMap((flow) => flow.stages.map((stage) => stage.now?.median ?? 0)))
  const ceiling = sharedCeiling(flows.flatMap((flow) => flow.counts))

  const openRead = loaded.filter(({ open }) => open.state === 'ok')
  const everyOpen = loaded.flatMap(({ open }) => (open.state === 'ok' ? open.data : []))
  const human = everyOpen.filter((pull) => !pull.bot).sort((a, b) => Date.parse(a.readyAt) - Date.parse(b.readyAt))
  const bots = everyOpen.length - human.length
  const old = human.filter((pull) => ageInDays(pull, now) >= OLD_PULL_DAYS)
  const listed = waitingFilter ? human.filter((pull) => pull.waiting === waitingFilter) : human
  const visible = showAll ? listed : listed.slice(0, LISTED)
  const buckets = AGE_BUCKETS.map((bucket, index) => {
    const min = AGE_BUCKETS[index - 1]?.max ?? -Infinity
    return {
      label: bucket.label,
      pulls: human.filter((pull) => {
        const age = ageInDays(pull, now)
        return age >= min && age < bucket.max
      }),
    }
  })
  // The ones with a queue say it there.
  const paused = loaded.flatMap(({ product, releases }) =>
    !product.mergeQueue && releases.state === 'ok' && releases.data.lock.locked ? [{ product, lock: releases.data.lock }] : [],
  )
  const hrefFor = (waiting: Waiting | null, all = false) => {
    const query = new URLSearchParams({
      ...(selected ? { product: selected } : {}),
      ...(waiting ? { waiting } : {}),
      ...(all ? { all: '1' } : {}),
    })
    return query.size > 0 ? `/pulls?${query}` : '/pulls'
  }

  return (
    <>
      <PageHead
        title="Pull requests"
        scope="pulls"
        fresh={freshness(loaded.flatMap(({ merged, open }) => [merged, open]))}
        now={now}
      >
        {openRead.length === 0
          ? 'Open pull requests could not be read.'
          : `${plural(human.length, 'pull request')} ready and still open, ${formatNumber(old.length)} of them for over a week.${openRead.length < loaded.length ? ' Some products could not be read.' : ''}`}
      </PageHead>

      <MergeQueues products={products} now={now} />

      <Section
        title="How long changes take"
        note={`Median over the last ${PULL_WINDOW_DAYS} days, compared with the ${PULL_WINDOW_DAYS} before. Bots are left out.`}
      >
        <div className="bed bed-table">
          <table className="table stages">
            <thead>
              <tr>
                <th>Product</th>
                {STAGES.map((stage) => (
                  <th key={stage.title} className="stage">
                    {stage.title}
                    <span>{stage.note}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {flows.map(({ product, stages, error }) => (
                <tr key={product.id}>
                  <th scope="row">{product.name}</th>
                  {error ? (
                    <td colSpan={STAGES.length} className="muted">
                      No data. {error}
                    </td>
                  ) : (
                    stages.map((stage, index) => (
                      <td key={STAGES[index]?.title} data-label={STAGES[index]?.title}>
                        {stage.now ? (
                          <DurationCell
                            hours={stage.now.median}
                            slow={stage.now.p90}
                            count={stage.now.count}
                            before={stage.before?.median ?? null}
                            longest={longest}
                          />
                        ) : (
                          <span className="muted">No data</span>
                        )}
                      </td>
                    ))
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Open, by time since ready">
        {loaded.map(({ product, open }) =>
          open.state === 'error' ? (
            <Unavailable key={product.id} what={`${product.name} open pull requests`} detail={open.error} />
          ) : null,
        )}
        {openRead.length > 0 ? (
          <div className="card">
            <AgeBars rows={buckets} />
          </div>
        ) : null}
      </Section>

      {openRead.length > 0 ? (
        <Section
          title="Longest open"
          note={bots > 0 ? `${plural(bots, 'pull request')} opened by bots not listed.` : undefined}
          aside={
            <nav className="segments" aria-label="Waiting on">
              <Link href={hrefFor(null)} scroll={false} aria-current={waitingFilter ? undefined : 'true'}>
                All <span>{human.length}</span>
              </Link>
              {WAITING_ORDER.map((waiting) => (
                <Link
                  key={waiting}
                  href={hrefFor(waiting)}
                  scroll={false}
                  aria-current={waiting === waitingFilter ? 'true' : undefined}
                >
                  {WAITING_LABEL[waiting]} <span>{human.filter((pull) => pull.waiting === waiting).length}</span>
                </Link>
              ))}
            </nav>
          }
        >
          {paused.map(({ product, lock }) => (
            <p className="paused" key={product.id}>
              <StatusIcon tone="info" />
              <span>
                {product.name}: {lock.detail}. {lock.url ? <Out href={lock.url}>See why</Out> : null}
              </span>
            </p>
          ))}
          {visible.length === 0 ? (
            <div className="notice">
              <div>
                <strong>No pull requests here</strong>
                <p>{waitingFilter ? 'None are waiting on this right now.' : 'None are ready and open right now.'}</p>
              </div>
            </div>
          ) : (
            <div className="bed bed-table">
              <table className="table">
                <thead>
                  <tr>
                    <th>Pull request</th>
                    <th>Waiting on</th>
                    <th>Ready</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((pull) => (
                    <tr key={`${pull.product}-${pull.number}`}>
                      <td className="wide">
                        <Out href={pull.url}>{pull.title}</Out>
                        <div className="sub">
                          {productOf(pull.product).name} #{pull.number}
                          {pull.author ? `, by ${pull.author}` : ''}
                        </div>
                      </td>
                      <td data-label="Waiting on">
                        <span className="waiting">
                          <i className={`swatch wait-${pull.waiting}`} />
                          {WAITING_LABEL[pull.waiting]}
                        </span>
                        <div className="sub">{pull.reason}</div>
                      </td>
                      <td className="nowrap" data-label="Ready">
                        <Ago time={pull.readyAt} now={now} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {listed.length > visible.length ? (
            <p className="fold-more">
              <Link className="btn" href={hrefFor(waitingFilter, true)} scroll={false}>
                Show all {listed.length}
              </Link>
            </p>
          ) : null}
        </Section>
      ) : null}
      <Section title="Merged per day" note={`Last ${PULL_WINDOW_DAYS} days, same scale.`}>
        <div className={`card dailies dailies-${flows.length}`}>
          {flows.map(({ product, counts, error }) =>
            error ? (
              <Unavailable key={product.id} what={product.name} detail={error} />
            ) : (
              <DailyColumns key={product.id} name={product.name} days={days} counts={counts} ceiling={ceiling} />
            ),
          )}
        </div>
      </Section>
    </>
  )
}
