import type { Metadata } from 'next'
import Link from 'next/link'
import { AgeBars, WAITING_LABEL, WAITING_ORDER } from '../../../components/charts.tsx'
import { PullsHead } from '../../../components/pulls.tsx'
import { Ago, Out, Section, StaleNotice, StatusIcon, Unavailable, Updated } from '../../../components/ui.tsx'
import { OLD_PULL_DAYS, productOf } from '../../../lib/config.ts'
import { getOpenPulls, getReleases } from '../../../lib/data.ts'
import { formatNumber, plural } from '../../../lib/format.ts'
import { AGE_BUCKETS, ageInDays } from '../../../lib/pull-math.ts'
import { freshness, readScope, type SearchParams } from '../../../lib/scope.ts'
import type { Waiting } from '../../../lib/types.ts'

export const metadata: Metadata = { title: 'Open pull requests' }

const LISTED = 10

const isWaiting = (value: unknown): value is Waiting => WAITING_ORDER.includes(value as Waiting)

export default async function OpenPage({ searchParams }: { searchParams: SearchParams }) {
  const scope = await readScope(searchParams)
  const params = await searchParams
  const waitingFilter = isWaiting(params.waiting) ? params.waiting : null
  const showAll = params.all === '1'
  const loaded = await Promise.all(
    scope.products.map(async (product) => {
      const [open, releases] = await Promise.all([getOpenPulls(product.id), getReleases(product.id)])
      return { product, open, releases }
    }),
  )
  const now = Date.now()
  const fresh = freshness(loaded.map(({ open }) => open))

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
      ...(scope.selected ? { product: scope.selected } : {}),
      ...(waiting ? { waiting } : {}),
      ...(all ? { all: '1' } : {}),
    })
    return query.size > 0 ? `/pulls/open?${query}` : '/pulls/open'
  }

  return (
    <>
      <PullsHead current="open" scope={scope}>
        {openRead.length === 0
          ? 'Open pull requests could not be read.'
          : `${plural(human.length, 'pull request')} ready and still open, ${formatNumber(old.length)} of them for over a week.${openRead.length < loaded.length ? ' Some products could not be read.' : ''}`}
      </PullsHead>
      <StaleNotice fresh={fresh} />

      <Section title="By time since ready" aside={<Updated scope="pulls" fresh={fresh} now={now} />}>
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
    </>
  )
}
