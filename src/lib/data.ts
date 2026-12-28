import { cached } from './cache.ts'
import { PRODUCTS, TTL } from './config.ts'
import { getMonitors } from './sources/datadog.ts'
import { loadDatabases, loadEndpoints, loadServices, loadTasks } from './sources/gcp.ts'
import { loadMergedPulls, loadOpenPulls, loadReleases } from './sources/github.ts'
import { getMergeQueue } from './sources/merge-queue.ts'
import { lookUpPull } from './sources/pull-lookup.ts'
import { getRepairs } from './sources/repairs.ts'
import { getErrors } from './sources/sentry.ts'
import { loadAlerts } from './sources/slack.ts'
import { loadStage } from './sources/stages.ts'
import type { ProductId, PullAnswer, Snapshot } from './types.ts'

type Options = { force?: boolean }

export const getEndpoints = (id: ProductId, options?: Options) =>
  cached(`endpoints-${id}`, TTL.health, () => loadEndpoints(id), options)
export const getServices = (id: ProductId, options?: Options) =>
  cached(`services-${id}`, TTL.health, () => loadServices(id), options)
export const getTasks = (id: ProductId, options?: Options) => cached(`tasks-${id}`, TTL.health, () => loadTasks(id), options)
export const getDatabases = (id: ProductId, options?: Options) =>
  cached(`databases-${id}`, TTL.health, () => loadDatabases(id), options)
export const getReleases = (id: ProductId, options?: Options) =>
  cached(`releases-${id}`, TTL.releases, () => loadReleases(id), options)
export const getStage = (id: ProductId, options?: Options) => cached(`stage-${id}`, TTL.stage, () => loadStage(id), options)
export const getMergedPulls = (id: ProductId, options?: Options) =>
  cached(`merged-approvals-${id}`, TTL.pulls, () => loadMergedPulls(id), options)
export const getOpenPulls = (id: ProductId, options?: Options) =>
  cached(`open-approvals-${id}`, TTL.pulls, () => loadOpenPulls(id), options)

export const getAlerts = (options?: Options) => cached('slack-alerts', TTL.health, () => loadAlerts(), options)

/** Looks a pull request up in one product. Null means that product has no pull request with that number. */
export async function findPull(id: ProductId, number: number): Promise<Snapshot<PullAnswer | null>> {
  const [releases, stage] = await Promise.all([getReleases(id), getStage(id)])
  return cached(`pull-${id}-${number}`, TTL.lookup, () =>
    lookUpPull(id, number, releases.state === 'ok' ? releases.data : null, stage.state === 'ok' ? stage.data : null),
  )
}

export async function getHealth(id: ProductId, options?: Options) {
  const [endpoints, services, tasks, databases] = await Promise.all([
    getEndpoints(id, options),
    getServices(id, options),
    getTasks(id, options),
    getDatabases(id, options),
  ])
  return { endpoints, services, tasks, databases }
}

export type ProductHealth = Awaited<ReturnType<typeof getHealth>>

export const SCOPES = ['status', 'releases', 'health', 'pulls'] as const
export type Scope = (typeof SCOPES)[number]

export async function refreshScope(scope: Scope): Promise<void> {
  const force = { force: true }
  await Promise.all([
    ...(scope === 'status' ? [getAlerts(force), getErrors(force), getMonitors(force)] : []),
    ...PRODUCTS.flatMap(({ id }): Promise<unknown>[] => {
      if (scope === 'health') return [getHealth(id, force)]
      if (scope === 'releases') return [getReleases(id, force), getStage(id, force)]
      if (scope === 'pulls') {
        return [
          getMergeQueue(id, force),
          getRepairs(id, force),
          getOpenPulls(id, force),
          getMergedPulls(id, force),
          getReleases(id, force),
          getStage(id, force),
        ]
      }
      return [getHealth(id, force), getReleases(id, force), getStage(id, force)]
    }),
  ])
}

/** Starts every load when the server boots, so the slow pull request history is ready before someone opens it. */
export async function warmUp(): Promise<void> {
  await Promise.all([
    getAlerts(),
    getErrors(),
    getMonitors(),
    ...PRODUCTS.flatMap(({ id }): Promise<unknown>[] => [
      getHealth(id),
      getReleases(id),
      getStage(id),
      getMergeQueue(id),
      getRepairs(id),
      getOpenPulls(id),
      getMergedPulls(id),
    ]),
  ])
}
