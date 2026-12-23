import { type ProductConfig } from './config.ts'
import { getAlerts, getHealth, getReleases, getStage } from './data.ts'
import { freshness } from './scope.ts'
import { glanceAtMergeQueue } from './sources/merge-queue.ts'
import { assess, groupGaps, sortFindings } from './status.ts'

/** Everything the pages that say how production is have in common. */
export async function loadOverview(products: ProductConfig[]) {
  const [slack, ...loaded] = await Promise.all([
    getAlerts(),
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
  const results = loaded.map((item) => ({
    ...item,
    ...assess(item.product.id, item.health, item.releases, item.stage, item.queue, now),
  }))
  const findings = sortFindings(results.flatMap((result) => result.findings))
  return {
    now,
    slack,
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
