import { Suspense, type ReactNode } from 'react'
import { PULL_WINDOW_DAYS, type ProductConfig } from '../lib/config.ts'
import { getReleases, getStage } from '../lib/data.ts'
import { formatNumber, plural } from '../lib/format.ts'
import { pauseOf } from '../lib/merge-queue.ts'
import { getMergeQueue } from '../lib/sources/merge-queue.ts'
import { getRepairs } from '../lib/sources/repairs.ts'
import type { MergeQueue, QueuedPull, Repairs, Snapshot } from '../lib/types.ts'
import { Ago, Badge, Out, Section, StatusIcon, Unavailable } from './ui.tsx'

/** The rest stays folded, so that the queue does not push the page down. */
const SHOWN = 5

function Pull({ pull, children }: { pull: QueuedPull; children: ReactNode }) {
  return (
    <div className="queue-pull">
      <Out href={pull.url}>{pull.title}</Out>
      <p className="sub">
        #{pull.number}
        {pull.author ? `, by ${pull.author}` : ''}. {children}
      </p>
    </div>
  )
}

const Pulls = ({ pulls, from }: { pulls: QueuedPull[]; from: number }) => (
  <ol className="queue-list" start={from}>
    {pulls.map((pull, index) => (
      <li key={pull.number}>
        <span className="queue-place">{from + index}</span>
        <Pull pull={pull}>{pull.reason}</Pull>
      </li>
    ))}
  </ol>
)

function InOrder({ queue: { merging, next, skipped }, now }: { queue: MergeQueue; now: number }) {
  const rest = next.slice(SHOWN)
  return (
    <>
      {merging ? (
        <div className="queue-now">
          <Badge tone="info">Has the turn</Badge>
          <Pull pull={merging}>
            {merging.since ? (
              <>
                Started <Ago time={merging.since} now={now} />
              </>
            ) : null}
          </Pull>
        </div>
      ) : (
        <p className="muted">{next.length > 0 ? 'Nobody has the turn right now.' : 'Nothing is waiting to merge.'}</p>
      )}
      {next.length > 0 ? <Pulls pulls={next.slice(0, SHOWN)} from={1} /> : null}
      {rest.length > 0 ? (
        <details className="fold">
          <summary>{formatNumber(rest.length)} more after these</summary>
          <Pulls pulls={rest} from={SHOWN + 1} />
        </details>
      ) : null}
      {skipped.length > 0 ? (
        <details className="fold">
          <summary>{plural(skipped.length, 'pull request')} marked as ready but passed over</summary>
          <ul className="queue-list">
            {skipped.map((pull) => (
              <li key={pull.number}>
                <Pull pull={pull}>{pull.reason}</Pull>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  )
}

function Results({ recent: { repaired, merged, closed } }: Pick<Repairs, 'recent'>) {
  if (repaired === 0) return null
  const parts = [`${plural(repaired, 'pull request')} repaired`, `${formatNumber(merged)} merged`]
  if (closed > 0) parts.push(`${formatNumber(closed)} closed`)
  return (
    <p className="sub">
      Last {PULL_WINDOW_DAYS} days: {parts.join(', ')}.
    </p>
  )
}

/** The ones that a bot fixed. The queue does not have them until somebody does what is missing, so it does not show them either. */
function Repaired({ repairs: { waiting, recent }, now }: { repairs: Repairs; now: number }) {
  if (waiting.length === 0) return <Results recent={recent} />
  return (
    <details className="fold">
      <summary>
        {plural(waiting.length, 'repaired pull request')} {waiting.length === 1 ? 'waits' : 'wait'} for a person
      </summary>
      <ul className="queue-list">
        {waiting.map((pull) => (
          <li key={pull.number}>
            <Pull pull={pull}>
              {pull.repairedAt ? (
                <>
                  Repaired <Ago time={pull.repairedAt} now={now} />.{' '}
                </>
              ) : null}
              {pull.reason}
            </Pull>
          </li>
        ))}
      </ul>
      <Results recent={recent} />
    </details>
  )
}

const dataOf = <T,>(snapshot: Snapshot<T>): T | null => (snapshot.state === 'ok' ? snapshot.data : null)

async function Queue({ product: { id, name }, now }: { product: ProductConfig; now: number }) {
  const [queue, repairs, releases, stage] = await Promise.all([
    getMergeQueue(id) as Promise<Snapshot<MergeQueue>>,
    getRepairs(id),
    getReleases(id),
    getStage(id),
  ])
  if (queue.state === 'error') return <Unavailable what={`the merge queue of ${name}`} detail={queue.error} />
  const pause = pauseOf(dataOf(releases), dataOf(stage))
  const repaired = repairs && dataOf(repairs)
  // One that was repaired is told once, with what it needs.
  const apart = new Set(repaired?.waiting.map((pull) => pull.number))
  const skipped = queue.data.skipped.filter((pull) => !apart.has(pull.number))
  return (
    <article className="card queue">
      <header>
        <h3>{name}</h3>
        <span className="updated">
          Updated <Ago time={queue.at} now={now} />
        </span>
      </header>
      {pause ? (
        <p className="paused">
          <StatusIcon tone="info" />
          <span>
            {pause.detail}. {pause.url ? <Out href={pause.url}>See why</Out> : null}
          </span>
        </p>
      ) : null}
      <InOrder queue={{ ...queue.data, skipped }} now={now} />
      {repaired ? <Repaired repairs={repaired} now={now} /> : null}
      {repairs?.state === 'error' ? <p className="muted">The repaired pull requests could not be read.</p> : null}
    </article>
  )
}

/** Which one has the turn and what goes in after it. A long queue takes a while to read, so nothing else waits for it. */
export function MergeQueues({ products, now }: { products: ProductConfig[]; now: number }) {
  const queues = products.filter((product) => product.mergeQueue)
  if (queues.length === 0) return null
  return (
    <Section id="queue" title="Merge queue" note="One at a time: the most urgent first, and then the oldest.">
      <div className="queues">
        {queues.map((product) => (
          <Suspense
            key={product.id}
            fallback={
              <div className="card queue" role="status">
                <h3>{product.name}</h3>
                <p className="muted">Reading the queue. A long one takes about 15 seconds.</p>
              </div>
            }
          >
            <Queue product={product} now={now} />
          </Suspense>
        ))}
      </div>
    </Section>
  )
}
