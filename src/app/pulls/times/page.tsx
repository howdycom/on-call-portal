import type { Metadata } from 'next'
import { DailyColumns, DurationCell, sharedCeiling } from '../../../components/charts.tsx'
import { PullsHead } from '../../../components/pulls.tsx'
import { Section, StaleNotice, Unavailable, Updated } from '../../../components/ui.tsx'
import { PULL_WINDOW_DAYS } from '../../../lib/config.ts'
import { getMergedPulls, getReleases } from '../../../lib/data.ts'
import { approvalToMerge, mergeToProduction, readyToMerge } from '../../../lib/pull-math.ts'
import { freshness, readScope, type SearchParams } from '../../../lib/scope.ts'
import { dayKey, recentDays } from '../../../lib/sources/github.ts'
import type { Distribution, MergedPull, Release } from '../../../lib/types.ts'

export const metadata: Metadata = { title: 'How long changes take' }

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

export default async function TimesPage({ searchParams }: { searchParams: SearchParams }) {
  const scope = await readScope(searchParams)
  const loaded = await Promise.all(
    scope.products.map(async (product) => {
      const [merged, releases] = await Promise.all([getMergedPulls(product.id), getReleases(product.id)])
      return { product, merged, releases }
    }),
  )
  const now = Date.now()
  const fresh = freshness(loaded.map(({ merged }) => merged))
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

  return (
    <>
      <PullsHead current="times" scope={scope}>
        How long a change takes from review to production, and how many are merged each day.
      </PullsHead>
      <StaleNotice fresh={fresh} />

      <Section
        title="How long changes take"
        note={`Median over the last ${PULL_WINDOW_DAYS} days, compared with the ${PULL_WINDOW_DAYS} before. Bots are left out.`}
        aside={<Updated scope="pulls" fresh={fresh} now={now} />}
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
