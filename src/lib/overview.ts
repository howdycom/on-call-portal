import { type ProductConfig } from './config.ts'
import { getAlerts, getHealth, getReleases, getStage } from './data.ts'
import { freshness } from './scope.ts'
import { failingMonitors } from './on-call/signals.ts'
import { getMonitors } from './sources/datadog.ts'
import { glanceAtMergeQueue } from './sources/merge-queue.ts'
import { getErrors } from './sources/sentry.ts'
import { assess, groupGaps, sortFindings, withMonitors } from './status.ts'

/** Everything the pages that say how production is have in common. */
export async function loadOverview(products: ProductConfig[]) {
  const [slack, errors, monitors, ...loaded] = await Promise.all([
    getAlerts(),
    getErrors(),
    getMonitors(),
    ...products.map(async (product) => {
      const [health, releases, stage, queue] = await Promise.all([
        getHealth(product.id),
        getReleases(product.id),
        getStage(product.id),
        glanceAtMergeQueue(product.id),
      ])
      return { product, health, releases, stage, queue }
    }),
  ])
  const now = Date.now()
  const results = loaded.map((item) => {
    const { id } = item.product
    const standing = assess(id, item.health, item.releases, item.stage, item.queue, now)
    const failing = failingMonitors({ slack, monitors, findings: standing.findings }).filter(({ product }) => product === id)
    return { ...item, ...withMonitors(standing, failing.length) }
  })
  const findings = sortFindings(results.flatMap((result) => result.findings))
  return {
    now,
    slack,
    errors,
    monitors,
    results,
    open: findings.filter((finding) => finding.severity !== 'recovered'),
    recovered: findings.filter((finding) => finding.severity === 'recovered'),
    gaps: [
      ...groupGaps(results.flatMap((result) => result.gaps)),
      ...results.flatMap(({ product, missing }) =>
        missing ? [{ product: product.id, source: 'server errors and workers', detail: missing }] : [],
      ),
    ],
    fresh: freshness(loaded.flatMap(({ health }) => Object.values(health))),
  }
}
