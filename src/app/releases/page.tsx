import type { Metadata } from 'next'
import Form from 'next/form'
import Link from 'next/link'
import { ReleaseTimeline } from '../../components/charts.tsx'
import { Holder, onDuty } from '../../components/on-call.tsx'
import { PullAnswerCard, StageList } from '../../components/releases.tsx'
import { Ago, Badge, Out, PageHead, ResultBadge, Section, Unavailable } from '../../components/ui.tsx'
import { PULL_WINDOW_DAYS, TIME_ZONE_LABEL, type ProductConfig } from '../../lib/config.ts'
import { findPull, getReleases, getStage } from '../../lib/data.ts'
import { formatDayClock, formatDuration, plural } from '../../lib/format.ts'
import { readOnCall } from '../../lib/on-call/store.ts'
import { readPullQuery } from '../../lib/pull-answer.ts'
import { distribution } from '../../lib/pull-math.ts'
import { freshness, readScope, type SearchParams } from '../../lib/scope.ts'
import { recentDays } from '../../lib/sources/github.ts'
import type { Release, ReleaseInfo, ReleaseStage } from '../../lib/types.ts'

export const metadata: Metadata = { title: 'Releases' }

const HOUR = 3_600_000
const RECENT = 8

const tookHours = (release: Release) =>
  release.finishedAt && release.startKnown ? (Date.parse(release.finishedAt) - Date.parse(release.startedAt)) / HOUR : null

function ReleaseRows({ releases, now }: { releases: Release[]; now: number }) {
  return (
    <div className="bed bed-table">
      <table className="table">
        <thead>
          <tr>
            <th>Version</th>
            <th>Result</th>
            <th>Started</th>
            <th>Took</th>
            <th>Started by</th>
          </tr>
        </thead>
        <tbody>
          {releases.map((release) => {
            const took = tookHours(release)
            return (
              <tr key={release.id}>
                <td>
                  <Out href={release.url} className="link mono">
                    {release.label}
                  </Out>
                </td>
                <td data-label="Result">
                  <ResultBadge result={release.result} />
                </td>
                <td className="nowrap" data-label="Started">
                  <Ago time={release.startedAt} now={now} />
                </td>
                <td className="num" data-label="Took">
                  {took !== null ? formatDuration(took) : release.finishedAt ? 'Not known' : 'Not finished'}
                </td>
                <td data-label="Started by">{release.by ?? 'Automatic'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function MergesBadge({ info, stage }: { info: ReleaseInfo; stage: ReleaseStage | null }) {
  const paused = stage?.pausesMerges || info.lock.locked
  const url = info.lock.url ?? stage?.link?.url
  if (!paused) return <Badge tone="ok">Merges open</Badge>
  return <Badge tone="info">{url ? <Out href={url}>Merges paused</Out> : 'Merges paused'}</Badge>
}

function ProductReleases({
  product,
  info,
  stage,
  now,
}: {
  product: ProductConfig
  info: ReleaseInfo
  stage: ReleaseStage | null
  now: number
}) {
  const live = info.releases.find((release) => release.result === 'success')
  const running = info.releases.find((release) => release.result === 'running')
  const since = now - PULL_WINDOW_DAYS * 24 * HOUR
  const recent = info.releases.filter((release) => Date.parse(release.startedAt) >= since)
  const failed = [
    ...recent.filter((release) => release.result === 'failure'),
    ...info.failedAttempts.filter((release) => Date.parse(release.startedAt) >= since),
  ]
  const took = distribution(recent.flatMap((release) => (release.result === 'success' ? (tookHours(release) ?? []) : [])))
  const { waiting } = info
  const history = [...info.releases, ...info.failedAttempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
  return (
    <Section title={product.name} aside={<MergesBadge info={info} stage={stage} />}>
      <div className="bed stats">
        <dl className="stat">
          <dt>In production</dt>
          <dd>
            {live ? (
              <Out href={live.url} className="link-quiet mono">
                {live.label}
              </Out>
            ) : (
              'No data'
            )}
          </dd>
          <dd className="stat-note">{live?.finishedAt ? <>Since {formatDayClock(live.finishedAt)}</> : null}</dd>
        </dl>
        <dl className="stat">
          <dt>Waiting to ship</dt>
          <dd>{waiting.total === 0 ? 'Nothing' : plural(waiting.total, 'change')}</dd>
          <dd className="stat-note">
            {running ? (
              'A release is in progress'
            ) : waiting.oldestAt ? (
              <>
                Oldest merged <Ago time={waiting.oldestAt} now={now} />
              </>
            ) : (
              'Production is up to date'
            )}
          </dd>
        </dl>
        <dl className="stat">
          <dt>Releases, {PULL_WINDOW_DAYS} days</dt>
          <dd>{recent.filter((release) => release.result === 'success').length}</dd>
          <dd className="stat-note">{failed.length === 0 ? 'None failed' : `${failed.length} failed`}</dd>
        </dl>
        <dl className="stat">
          <dt>Release duration</dt>
          <dd>{took ? formatDuration(took.median) : 'No data'}</dd>
          <dd className="stat-note">{took ? `From start to live. 9 in 10 within ${formatDuration(took.p90)}` : null}</dd>
        </dl>
      </div>

      {waiting.total > 0 ? (
        <details className="fold">
          <summary>
            {waiting.total === 1 ? 'See the change waiting to ship' : `See the ${waiting.total} changes waiting to ship`}
          </summary>
          <ul className="changes">
            {waiting.changes.map((change) => (
              <li key={change.sha}>
                <Out href={change.url}>{change.title}</Out>
                <span className="muted nowrap">
                  <Ago time={change.at} now={now} />
                </span>
              </li>
            ))}
          </ul>
          {waiting.total > waiting.changes.length ? (
            <p className="fold-more">
              <Out href={waiting.url}>See all {waiting.total} on GitHub</Out>
            </p>
          ) : null}
        </details>
      ) : null}

      <ReleaseRows releases={history.slice(0, RECENT)} now={now} />
    </Section>
  )
}

async function PullLookup({ text, products, selected }: { text: string; products: ProductConfig[]; selected: string | null }) {
  const query = readPullQuery(text)
  const searched = products.filter((product) => !query?.product || product.id === query.product)
  const found = query
    ? await Promise.all(searched.map(async (product) => ({ product, answer: await findPull(product.id, query.number) })))
    : []
  const answers = found
    .flatMap(({ answer }) => (answer.state === 'ok' && answer.data ? [answer.data] : []))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  const failed = found.flatMap(({ product, answer }) => (answer.state === 'error' ? [{ product, error: answer.error }] : []))
  return (
    <Section title="Find a pull request" note="See if it is in production, in this release or still waiting.">
      <Form action="/releases" scroll={false} className="lookup" key={text}>
        {selected ? <input type="hidden" name="product" value={selected} /> : null}
        <label className="sr-only" htmlFor="pr">
          Pull request number or link
        </label>
        <input
          id="pr"
          name="pr"
          className="input"
          defaultValue={text}
          placeholder="Number or GitHub link"
          autoComplete="off"
          required
        />
        <button className="btn" type="submit">
          Find
        </button>
        {text ? (
          <Link href={selected ? `/releases?product=${selected}` : '/releases'} scroll={false} className="link">
            Clear
          </Link>
        ) : null}
      </Form>
      <div aria-live="polite">
        {text && !query ? (
          <p className="lookup-note">
            Type a pull request number, such as 1234, or paste its link from GitHub.
          </p>
        ) : null}
        {query && searched.length === 0 ? (
          <p className="lookup-note">That link is from another product. Choose All to look it up.</p>
        ) : null}
        {query && searched.length > 0 && answers.length === 0 && failed.length === 0 ? (
          <p className="lookup-note">
            There is no pull request #{query.number} in {searched.map((product) => product.name).join(', ')}.
          </p>
        ) : null}
        {answers.length > 0 ? (
          <ul className="answers">
            {answers.map((answer) => (
              <PullAnswerCard key={`${answer.product}-${answer.number}`} answer={answer} />
            ))}
          </ul>
        ) : null}
        {failed.map(({ product, error }) => (
          <Unavailable key={product.id} what={`pull requests in ${product.name}`} detail={error} />
        ))}
      </div>
    </Section>
  )
}

export default async function ReleasesPage({ searchParams }: { searchParams: SearchParams }) {
  const { products, selected } = await readScope(searchParams)
  const { pr } = await searchParams
  const text = typeof pr === 'string' ? pr.trim().slice(0, 200) : ''
  const loaded = await Promise.all(
    products.map(async (product) => {
      const [releases, stage] = await Promise.all([getReleases(product.id), getStage(product.id)])
      return { product, releases, stage }
    }),
  )
  const now = Date.now()
  const onCall = await readOnCall()
  return (
    <>
      <PageHead
        title="Releases"
        scope="releases"
        fresh={freshness(loaded.flatMap((item) => [item.releases, item.stage]))}
        now={now}
      >
        What is in production, what is on its way and what stops it.
      </PageHead>

      <Section
        title={loaded.length === 1 ? 'Next release' : 'Next releases'}
        aside={
          onCall.rotations.length > 0 ? (
            <Link href="/on-call/guide?topic=releases" className="holder-link">
              <Holder person={onDuty(onCall, 'releases', now)} slot="releases" note="Runs them this week" />
            </Link>
          ) : null
        }
      >
        <StageList items={loaded} now={now} />
      </Section>

      <PullLookup text={text} products={products} selected={selected} />

      <Section
        title={`Last ${PULL_WINDOW_DAYS} days`}
        note={`Production releases. A number means that many close together. ${TIME_ZONE_LABEL}.`}
      >
        <div className="card">
          <ReleaseTimeline
            now={now}
            days={recentDays(PULL_WINDOW_DAYS, now)}
            lanes={loaded.map(({ product, releases }) => ({
              product: product.id,
              releases: releases.state === 'ok' ? [...releases.data.releases, ...releases.data.failedAttempts] : null,
            }))}
          />
        </div>
      </Section>

      {loaded.map(({ product, releases, stage }) =>
        releases.state === 'ok' ? (
          <ProductReleases
            key={product.id}
            product={product}
            info={releases.data}
            stage={stage.state === 'ok' ? stage.data : null}
            now={now}
          />
        ) : (
          <Section key={product.id} title={product.name}>
            <Unavailable what="releases" detail={releases.error} />
          </Section>
        ),
      )}
    </>
  )
}
