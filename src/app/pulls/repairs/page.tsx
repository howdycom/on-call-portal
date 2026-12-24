import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { Pull, PullsHead } from '../../../components/pulls.tsx'
import { Ago, Section, StaleNotice, Unavailable, Updated } from '../../../components/ui.tsx'
import { PULL_WINDOW_DAYS } from '../../../lib/config.ts'
import { formatDuration, formatNumber, list, plural } from '../../../lib/format.ts'
import { distribution } from '../../../lib/pull-math.ts'
import { freshness, readScope, type SearchParams } from '../../../lib/scope.ts'
import { getRepairs } from '../../../lib/sources/repairs.ts'
import type { MergedRepair, RepairedPull } from '../../../lib/types.ts'

export const metadata: Metadata = { title: 'Repaired pull requests' }

/** The rest stays folded. */
const SHOWN = 5
const HOUR = 3_600_000

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const hoursToMerge = ({ repairedAt, mergedAt }: MergedRepair) => Math.max(0, Date.parse(mergedAt) - Date.parse(repairedAt)) / HOUR

type Of<T> = T & { product: string }

function List<T extends RepairedPull | MergedRepair>({
  title,
  pulls,
  none,
  end,
  children,
}: {
  title: string
  pulls: Of<T>[]
  none: string
  end?: string | null
  children: (pull: T) => ReactNode
}) {
  const items = (some: Of<T>[]) => (
    <ul className="queue-list">
      {some.map((pull) => (
        <li key={pull.url}>
          <Pull pull={pull} product={pull.product}>
            {children(pull)}
          </Pull>
        </li>
      ))}
    </ul>
  )
  return (
    <article className="card queue">
      <header>
        <h3>{title}</h3>
        <span className="updated">{formatNumber(pulls.length)}</span>
      </header>
      {pulls.length > 0 ? items(pulls.slice(0, SHOWN)) : <p className="muted">{none}</p>}
      {pulls.length > SHOWN ? (
        <details className="fold">
          <summary>{formatNumber(pulls.length - SHOWN)} more</summary>
          {items(pulls.slice(SHOWN))}
        </details>
      ) : null}
      {end ? <p className="sub">{end}</p> : null}
    </article>
  )
}

const Stat = ({ title, value, children }: { title: string; value: string; children: ReactNode }) => (
  <dl className="stat">
    <dt>{title}</dt>
    <dd>{value}</dd>
    <dd className="stat-note">{children}</dd>
  </dl>
)

export default async function RepairsPage({ searchParams }: { searchParams: SearchParams }) {
  const scope = await readScope(searchParams)
  const every = await Promise.all(scope.products.map(async (product) => ({ product, repairs: await getRepairs(product.id) })))
  const now = Date.now()
  const loaded = every.flatMap(({ product, repairs }) => (repairs ? [{ product, repairs }] : []))
  if (loaded.length === 0) {
    return (
      <>
        <PullsHead current="repairs" scope={scope}>
          The ones that a bot repaired so that the queue can take them.
        </PullsHead>
        <div className="notice">
          <div>
            <strong>No bot repairs the pull requests of {list(scope.products.map(({ name }) => name))}</strong>
          </div>
        </div>
      </>
    )
  }

  const fresh = freshness(loaded.map(({ repairs }) => repairs))
  const read = loaded.flatMap(({ product, repairs }) => (repairs.state === 'ok' ? [{ ...repairs.data, product: product.name }] : []))
  const repaired = sum(read.map((data) => data.repaired))
  const failed = sum(read.map((data) => data.failed))
  const closed = sum(read.map((data) => data.closed))
  const tried = repaired + failed
  // One that nobody knows when it was repaired goes first.
  const since = ({ repairedAt }: RepairedPull) => (repairedAt ? Date.parse(repairedAt) : 0)
  const waiting = read
    .flatMap(({ product, waiting: pulls }) => pulls.map((pull) => ({ ...pull, product })))
    .sort((a, b) => since(a) - since(b))
  const merged = read
    .flatMap(({ product, merged: pulls }) => pulls.map((pull) => ({ ...pull, product })))
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
  const oldest = waiting.find(({ repairedAt }) => repairedAt)?.repairedAt
  const free = merged.filter(({ held }) => !held).length
  const took = distribution(merged.map(hoursToMerge))
  const days = `the last ${PULL_WINDOW_DAYS} days`

  return (
    <>
      <PullsHead current="repairs" scope={scope}>
        {read.length === 0
          ? 'The repaired pull requests could not be read.'
          : tried === 0
            ? `The bot did not try to repair any in ${days}.`
            : `The bot repaired ${formatNumber(repaired)} of ${formatNumber(tried)} in ${days}, and ${formatNumber(merged.length)} of them ${merged.length === 1 ? 'is' : 'are'} merged.`}
      </PullsHead>
      <StaleNotice fresh={fresh} />

      <Section title={`Last ${PULL_WINDOW_DAYS} days`} aside={<Updated scope="pulls" fresh={fresh} now={now} />}>
        {loaded.map(({ product, repairs }) =>
          repairs.state === 'error' ? (
            <Unavailable key={product.id} what={`the repaired pull requests of ${product.name}`} detail={repairs.error} />
          ) : null,
        )}
        {read.length > 0 ? (
          <div className="stats">
            <Stat title="Repaired" value={tried === 0 ? 'None' : `${formatNumber(repaired)} of ${formatNumber(tried)}`}>
              {failed > 0 ? `${formatNumber(failed)} it could not repair` : null}
            </Stat>
            <Stat title="Merged" value={merged.length === 0 ? 'None' : formatNumber(merged.length)}>
              {free > 0 ? `${formatNumber(free)} without being held` : null}
            </Stat>
            <Stat title="Wait for a person" value={waiting.length === 0 ? 'None' : formatNumber(waiting.length)}>
              {oldest ? (
                <>
                  The oldest, repaired <Ago time={oldest} now={now} />
                </>
              ) : null}
            </Stat>
            <Stat title="Repaired to merged" value={took ? formatDuration(took.median) : 'No data'}>
              {took ? 'Median' : null}
            </Stat>
          </div>
        ) : null}
      </Section>

      {read.length > 0 ? (
        <div className="queues section">
          <List<RepairedPull> title="Wait for a person" pulls={waiting} none="Nothing waits for a person.">
            {({ repairedAt, reason }) => (
              <>
                {repairedAt ? (
                  <>
                    Repaired <Ago time={repairedAt} now={now} />.{' '}
                  </>
                ) : null}
                {reason}
              </>
            )}
          </List>
          <List<MergedRepair>
            title="Merged after a repair"
            pulls={merged}
            none={`None in ${days}.`}
            end={closed > 0 ? `${plural(closed, 'more was', 'more were')} closed without a merge.` : null}
          >
            {(pull) => (
              <>
                Merged <Ago time={pull.mergedAt} now={now} />, {formatDuration(hoursToMerge(pull))} after the repair.{' '}
                {!pull.held ? 'Not held' : pull.approved ? 'Held, then approved' : 'Held for review'}
              </>
            )}
          </List>
        </div>
      ) : null}
    </>
  )
}
