import Link from 'next/link'
import { isCurrent } from '../components/alerts.tsx'
import { FindingList } from '../components/findings.tsx'
import { Team } from '../components/on-call.tsx'
import { NobodyHas, SignalGaps } from '../components/signals.tsx'
import { Ago, GapList, PageHead, Section, StateBadge, StatusIcon } from '../components/ui.tsx'
import { productOf } from '../lib/config.ts'
import { formatDayClock, plural } from '../lib/format.ts'
import { whoAmI } from '../lib/on-call/session.ts'
import { triage } from '../lib/on-call/signals.ts'
import { readOnCall } from '../lib/on-call/store.ts'
import { loadOverview } from '../lib/overview.ts'
import { readScope, type SearchParams } from '../lib/scope.ts'
import { inPlainWords, verdict } from '../lib/status.ts'
import type { ReleaseInfo, ReleaseStage, Snapshot } from '../lib/types.ts'

function nextRelease(stage: ReleaseStage): string {
  if (stage.state !== 'idle') return stage.badge
  return stage.opensAt ? formatDayClock(stage.opensAt) : 'With the next merge'
}

function LiveRelease({
  releases,
  stage: stageSnapshot,
  query,
  now,
}: {
  releases: Snapshot<ReleaseInfo>
  stage: Snapshot<ReleaseStage>
  query: string
  now: number
}) {
  const stage = stageSnapshot.state === 'ok' ? stageSnapshot.data : null
  if (releases.state === 'error') return <p className="muted">No release data</p>
  const { data } = releases
  const live = data.releases.find((release) => release.result === 'success')
  return (
    <dl className="facts">
      <div>
        <dt>Last release</dt>
        <dd>{live?.finishedAt ? <Ago time={live.finishedAt} now={now} /> : 'No data'}</dd>
      </div>
      <div>
        <dt>Next release</dt>
        <dd>
          {stage ? (
            <Link href={`/releases${query}`} className="link">
              {nextRelease(stage)}
            </Link>
          ) : (
            'No data'
          )}
        </dd>
      </div>
      <div>
        <dt>Waiting to ship</dt>
        <dd>{data.waiting.total === 0 ? 'Nothing' : plural(data.waiting.total, 'change')}</dd>
      </div>
      {data.lock.locked || stage?.pausesMerges ? (
        <div>
          <dt>Merges</dt>
          <dd>Paused</dd>
        </div>
      ) : null}
    </dl>
  )
}

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const { selected, products, query } = await readScope(searchParams)
  const [state, { now, slack, errors, monitors, results, open, recovered, gaps, fresh }] = await Promise.all([
    readOnCall(),
    loadOverview(products),
  ])
  const { person: me } = await whoAmI(state)
  const { first } = triage({ slack, errors, monitors, findings: open, state, now, product: selected })
  const allRead = gaps.length === 0 && isCurrent(errors, now) && isCurrent(monitors, now)

  return (
    <>
      <PageHead title={verdict(results)} scope="status" fresh={fresh} now={now} />

      <div className={`bed products products-${results.length}`}>
        {results.map((result) => {
          const { product, state: standing, onlyMonitors, releases, stage, missing } = result
          return (
            <article className="product" key={product.id}>
              <header>
                <h2>
                  <Link href={`/health?product=${product.id}`}>{product.name}</Link>
                </h2>
                <StateBadge
                  state={standing}
                  product={product.id}
                  name={product.name}
                  href={onlyMonitors ? '/on-call#slack' : undefined}
                />
              </header>
              <p className="product-plain">{inPlainWords(result)}</p>
              <LiveRelease releases={releases} stage={stage} query={`?product=${product.id}`} now={now} />
              {missing ? <p className="product-note">Server errors and workers are not checked</p> : null}
            </article>
          )
        })}
      </div>

      <Section
        title="Who is on it this week"
        aside={
          <Link href="/on-call" className="link">
            See on call
          </Link>
        }
      >
        <Team state={state} me={me} now={now} short />
      </Section>

      <Section title="Needs attention">
        {open.length > 0 ? <FindingList findings={open} state={state} slack={slack} now={now} /> : null}
        {open.length === 0 && first.length === 0 ? (
          <div className="notice">
            <StatusIcon tone={allRead ? 'ok' : 'neutral'} />
            <div>
              <strong>{allRead ? 'Nothing needs attention' : 'No problems in what was checked'}</strong>
              <p>
                {allRead
                  ? 'Health checks, services, scheduled tasks, databases and releases all look fine.'
                  : 'Some parts were not checked now. They are listed below.'}
              </p>
            </div>
          </div>
        ) : null}
        <NobodyHas first={first} more={open.length > 0} readsSlack={slack.state === 'ok'} now={now} />
        <SignalGaps slack={slack} errors={errors} monitors={monitors} now={now} />
      </Section>

      {recovered.length > 0 ? (
        <Section title="Recovered in the last 24 hours">
          <FindingList findings={recovered} state={state} slack={slack} now={now} />
        </Section>
      ) : null}

      {gaps.length > 0 ? (
        <Section title="Not checked" note="Problems here would not show up above.">
          <GapList gaps={gaps} nameOf={(gap) => productOf(gap.product).name} />
        </Section>
      ) : null}

      <p className="page-foot">
        See everything that was checked in <Link href={`/health${query}`}>Health</Link>.
      </p>
    </>
  )
}
