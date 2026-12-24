import { productOf, THRESHOLDS } from './config.ts'
import type { ProductHealth } from './data.ts'
import { formatDayClock, formatNumber, formatPercent, list, plural } from './format.ts'
import { latestOf, pauseOf } from './merge-queue.ts'
import { partOf } from './parts.ts'
import type {
  DatabaseHealth,
  EndpointCheck,
  Finding,
  FindingKind,
  Gap,
  HourBucket,
  MergeQueue,
  ProductId,
  ProductState,
  ReleaseInfo,
  ReleaseStage,
  ServiceHealth,
  Severity,
  Snapshot,
  TaskHealth,
} from './types.ts'

const HOUR = 3_600_000
const RANK: Record<Severity, number> = { critical: 0, warning: 1, recovered: 2 }

export const endpointFindings = (checks: EndpointCheck[]): Finding[] =>
  checks
    .filter((check) => !check.up)
    .map((check) => ({
      id: `endpoint-${check.product}-${check.name}`,
      kind: 'site',
      product: check.product,
      severity: 'critical',
      title: `${check.name} is not answering`,
      detail: `${check.note ?? 'The health check failed'}.`,
      since: null,
      url: check.url,
      linkLabel: 'Open the address',
    }))

export function errorFinding(service: ServiceHealth): Finding | null {
  const { hours, errors, requests } = service
  const last = hours.at(-1) as HourBucket | undefined
  if (!last || errors === 0) return null
  const { label, does, part } = partOf(service.name)
  const base = {
    id: `errors-${service.product}-${service.name}`,
    kind: 'errors' as const,
    part,
    does,
    product: service.product,
    url: service.url,
    linkLabel: 'Open logs',
  }
  const nowFailing =
    last.errors >= THRESHOLDS.hourErrorMin && last.errors / Math.max(1, last.requests) >= THRESHOLDS.hourErrorRateCritical
  if (nowFailing) {
    return {
      ...base,
      severity: 'critical',
      title: `${label} is returning errors`,
      detail: `${formatNumber(last.errors)} of ${plural(last.requests, 'request')} failed in the last hour.`,
      since: (hours.find((hour) => hour.errors > 0) as HourBucket).start,
    }
  }
  if (errors < THRESHOLDS.dayErrorMin || errors / Math.max(1, requests) < THRESHOLDS.dayErrorRateWarning) return null
  const quietHours = hours.length - 1 - hours.findLastIndex((hour) => hour.errors > 0)
  const share = `${plural(errors, 'server error')} in 24 hours, ${formatPercent(errors / requests)} of requests`
  if (quietHours >= THRESHOLDS.recoveredAfterHours) {
    const stopped = Date.parse((hours[hours.length - quietHours] as HourBucket).start)
    return {
      ...base,
      severity: 'recovered',
      title: `${label} stopped returning errors`,
      detail: `${share}. None since ${formatDayClock(stopped)}.`,
      since: new Date(stopped).toISOString(),
    }
  }
  return { ...base, severity: 'warning', title: `${label} returned errors today`, detail: `${share}.`, since: null }
}

export const serviceFindings = (services: ServiceHealth[]): Finding[] =>
  services.flatMap((service) => {
    const errors = errorFinding(service)
    const { label, does, part } = partOf(service.name)
    const notReady: Finding[] = service.ready
      ? []
      : [
          {
            id: `service-${service.product}-${service.name}`,
            kind: 'service',
            part,
            does,
            product: service.product,
            severity: 'critical',
            title: `${label} is not ready`,
            detail: 'Google Cloud reports that its latest version could not start.',
            since: null,
            url: service.url,
            linkLabel: 'Open logs',
          },
        ]
    return errors ? [...notReady, errors] : notReady
  })

export function taskFinding(task: TaskHealth, now: number): Finding | null {
  if (task.paused || task.failingStreak === 0) return null
  const ranRecently = task.lastRunAt !== null && now - Date.parse(task.lastRunAt) < THRESHOLDS.manualTaskHours * HOUR
  if (!task.schedule && !ranRecently) return null
  const repeated = task.failingStreak >= THRESHOLDS.streakCritical
  const { label, does, part } = partOf(task.name)
  return {
    id: `task-${task.product}-${task.name}`,
    kind: 'task',
    part,
    does,
    product: task.product,
    severity: repeated && task.schedule ? 'critical' : 'warning',
    title: repeated ? `${label} keeps failing` : `${label} failed its last ${task.failingStreak === 1 ? 'run' : 'runs'}`,
    detail: repeated
      ? task.streakCapped
        ? `At least ${formatNumber(Math.floor(task.failingStreak / 10) * 10)} runs in a row have failed.`
        : `Its last ${formatNumber(task.failingStreak)} runs failed.`
      : task.schedule
        ? 'It will try again on schedule.'
        : 'It was started by hand.',
    since: task.streakSince,
    sinceAtLeast: task.streakCapped,
    url: task.url,
    linkLabel: 'Open runs',
  }
}

export const databaseFindings = (databases: DatabaseHealth[]): Finding[] =>
  databases.flatMap((database) => {
    const { label, part } = partOf(database.name)
    const base = {
      kind: 'database' as const,
      part,
      product: database.product,
      since: null,
      url: database.url,
      linkLabel: 'Open database',
    }
    const findings: Finding[] = []
    if (!database.running) {
      findings.push({
        ...base,
        id: `database-${database.name}`,
        severity: 'critical',
        title: `${label} is not running`,
        detail: 'Google Cloud does not report this database as running.',
      })
    }
    if (database.disk !== null && database.disk >= THRESHOLDS.diskWarning) {
      findings.push({
        ...base,
        id: `disk-${database.name}`,
        severity: 'warning',
        title: `${label} is running out of disk`,
        detail: `${formatPercent(database.disk)} of its disk is in use.`,
      })
    }
    if (database.cpu !== null && database.cpu >= THRESHOLDS.cpuWarning) {
      findings.push({
        ...base,
        id: `cpu-${database.name}`,
        severity: 'warning',
        title: `${label} is short on CPU`,
        detail: `${formatPercent(database.cpu)} CPU over the last 30 minutes.`,
      })
    }
    return findings
  })

export function releaseFindings(info: ReleaseInfo, reason: string | null = null): Finding[] {
  const lastDone = info.releases.find((release) => release.result === 'success' || release.result === 'failure')
  const base = { product: info.product, kind: 'release' as const, linkLabel: 'Open the run' }
  if (lastDone?.result === 'failure') {
    const done = info.releases.filter((release) => release.result === 'success' || release.result === 'failure')
    const liveIndex = done.findIndex((release) => release.result === 'success')
    const live = done[liveIndex]
    const failures = liveIndex < 0 ? done.length : liveIndex
    const firstFailure = done[failures - 1]
    return [
      {
        ...base,
        id: `release-${info.product}`,
        severity: 'critical',
        title: failures === 1 ? 'The last production release failed' : `The last ${failures} production releases failed`,
        detail: `${reason ? `${reason} ` : ''}${
          live?.finishedAt
            ? `Production still runs ${live.label}, released ${formatDayClock(live.finishedAt)}.`
            : 'No successful release was found in the recent history.'
        }`,
        since: firstFailure?.finishedAt ?? null,
        url: lastDone.url,
      },
    ]
  }
  const attempt = info.failedAttempts[0]
  if (attempt?.finishedAt && lastDone?.finishedAt && Date.parse(attempt.finishedAt) > Date.parse(lastDone.finishedAt)) {
    return [
      {
        ...base,
        id: `attempt-${info.product}`,
        severity: 'warning',
        title: 'The latest release attempt failed',
        detail: `${reason ? `${reason} ` : ''}Production stays on ${lastDone.label}.`,
        since: attempt.finishedAt,
        url: attempt.url,
      },
    ]
  }
  return []
}

/** A release that is stopped before its deploy. A failed one is already told by the release history. */
export function stageFindings(stage: ReleaseStage, covered: boolean): Finding[] {
  if (stage.state !== 'blocked' && (stage.state !== 'failed' || covered)) return []
  return [
    {
      id: `stage-${stage.product}`,
      kind: 'stage',
      product: stage.product,
      severity: 'warning',
      title: stage.title,
      detail: stage.detail,
      since: stage.since,
      url: stage.link?.url ?? null,
      linkLabel: stage.link?.label ?? '',
    },
  ]
}

/**
 * A queue where something could go in, and nothing did for hours. While a release holds the merges that is on purpose, so the
 * time counts from the end of it. It is measured when the queue was read, because an old copy says nothing about now.
 */
export function queueFinding(queue: MergeQueue, releases: ReleaseInfo, stage: ReleaseStage, readAt: number): Finding | null {
  if (!queue.waitingSince || pauseOf(releases, stage)) return null
  const released = releases.releases[0]
  const since = latestOf([
    queue.waitingSince,
    queue.lastMergeAt,
    releases.lock.openSince,
    released?.finishedAt ?? released?.startedAt,
  ]) as string
  if (readAt - Date.parse(since) < THRESHOLDS.queueStalledHours * HOUR) return null
  const { merging, next } = queue
  const wait = `${plural(next.length, 'pull request')} ${next.length === 1 ? 'waits' : 'wait'}`
  return {
    id: `queue-${queue.product}`,
    kind: 'queue',
    product: queue.product,
    severity: 'warning',
    title: 'The merge queue is not moving',
    detail: merging
      ? `#${merging.number} has the turn and does not go in${next.length > 0 ? `, and ${wait} behind it` : ''}.`
      : `${wait}, and none of them got the turn.`,
    since,
    url: merging?.url ?? queue.url,
    linkLabel: merging ? `Open #${merging.number}` : 'Open the queue',
  }
}

export const sortFindings = (findings: Finding[]) =>
  [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity] || Date.parse(b.since ?? '') - Date.parse(a.since ?? '') || 0)

/** Why the last try to read something failed, also when an older copy is still shown. */
export const unreadReason = (snapshot: Snapshot<unknown>): string | null | undefined =>
  snapshot.state === 'error' ? snapshot.error : snapshot.refreshError

const dataOf = <T>(snapshot: Snapshot<T>): T | null => (snapshot.state === 'ok' ? snapshot.data : null)

export function assess(
  product: ProductId,
  health: ProductHealth,
  releases: Snapshot<ReleaseInfo>,
  stage: Snapshot<ReleaseStage>,
  queue: Snapshot<MergeQueue> | null,
  now: number,
) {
  const releaseInfo = dataOf(releases)
  const stageInfo = dataOf(stage)
  const fromReleases = releaseInfo ? releaseFindings(releaseInfo, stageInfo?.state === 'failed' ? stageInfo.detail : null) : []
  const stalled =
    queue?.state === 'ok' && releaseInfo && stageInfo ? queueFinding(queue.data, releaseInfo, stageInfo, queue.at) : null
  const findings = sortFindings([
    ...endpointFindings(dataOf(health.endpoints) ?? []),
    ...serviceFindings(dataOf(health.services) ?? []),
    ...(dataOf(health.tasks) ?? []).flatMap((task) => taskFinding(task, now) ?? []),
    ...databaseFindings(dataOf(health.databases) ?? []),
    ...fromReleases,
    ...(stageInfo ? stageFindings(stageInfo, fromReleases.length > 0) : []),
    ...(stalled ? [stalled] : []),
  ])
  const sources: [string, Snapshot<unknown>][] = [
    ['health checks', health.endpoints],
    ['services', health.services],
    ['scheduled tasks', health.tasks],
    ['databases', health.databases],
    ['releases', releases],
    ['the next release', stage],
  ]
  const gapsOf = (list: [string, Snapshot<unknown>][]): Gap[] =>
    list.flatMap(([source, snapshot]) => {
      const detail = unreadReason(snapshot)
      return detail ? [{ product, source, detail }] : []
    })
  const unread = gapsOf(sources)
  const { missing, name } = productOf(product)
  const sites = dataOf(health.endpoints)
  // The queue says nothing about production, so a product whose queue could not be read is still fully checked.
  const gaps = [...unread, ...gapsOf(queue ? [['the merge queue', queue]] : [])]
  return { name, sites, findings, gaps, state: productState(findings, unread, missing !== null), missing }
}

export function productState(findings: Finding[], gaps: Gap[], partlyCovered = false): ProductState {
  if (findings.some((finding) => finding.severity === 'critical')) return 'problem'
  if (findings.some((finding) => finding.severity === 'warning')) return 'check'
  if (gaps.length > 0) return 'unknown'
  return partlyCovered ? 'partial' : 'clear'
}

export interface Standing {
  name: string
  /** The public addresses of the product, or null when they could not be checked. */
  sites: EndpointCheck[] | null
  state: ProductState
  findings: Finding[]
  /** How many monitors of Datadog fail and are not in the findings. */
  failingMonitors?: number
}

/** A monitor that fails counts for its product, also when the checks of the portal find nothing. */
export function withMonitors<T extends Standing>(standing: T, failing: number) {
  const onlyMonitors = failing > 0 && standing.state !== 'problem' && standing.state !== 'check'
  const state: ProductState = onlyMonitors ? 'check' : standing.state
  return { ...standing, failingMonitors: failing, onlyMonitors, state }
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The state of production in one sentence, for whoever reads nothing else. */
export function verdict(products: Standing[]): string {
  const down = products.flatMap(({ name, sites }) =>
    sites?.some((site) => !site.up) ? [sites.some((site) => site.up) ? `part of ${name}` : name] : [],
  )
  if (down.length > 0) return `${upper(list(down))} ${down.length === 1 ? 'is' : 'are'} not answering`
  const findings = products.flatMap((product) => product.findings)
  const problems = findings.filter((finding) => finding.severity === 'critical').length
  const monitors = products.reduce((total, { failingMonitors = 0 }) => total + failingMonitors, 0)
  const checks = findings.filter((finding) => finding.severity === 'warning').length
  if (products.some((product) => !product.sites || product.sites.length === 0)) {
    return problems > 0 ? `${plural(problems, 'problem')} in production` : 'Part of production could not be checked'
  }
  const up = `${products.length === 1 ? `${products[0]?.name} is` : 'The products are'} up`
  if (problems > 0) return `${up}, with ${plural(problems, 'problem')} to fix`
  if (checks > 0) return `${up}, with ${plural(checks + monitors, 'thing')} to look at`
  if (monitors > 0) return `${up}, with ${plural(monitors, 'failing monitor')}`
  if (products.some((product) => product.state === 'unknown')) return 'Part of production could not be checked'
  return products.some((product) => product.state === 'partial')
    ? `${up}. No problems in what was checked`
    : `${up}, with no problems`
}

const KIND_TEXT: Record<Exclude<FindingKind, 'site'>, (count: number) => string> = {
  task: (count) => `${plural(count, 'background task')} ${count === 1 ? 'is' : 'are'} failing.`,
  service: (count) => `${plural(count, 'background service')} cannot start.`,
  errors: () => 'Some requests are failing.',
  database: () => 'Its database needs attention.',
  release: () => 'Its last release failed.',
  stage: () => 'Its next release is stopped.',
  queue: () => 'Its merge queue is not moving.',
}

/** What works and what does not in one product, without technical names. */
export function inPlainWords({ sites, state, findings, failingMonitors = 0 }: Standing): string {
  const open = findings.filter((finding) => finding.severity !== 'recovered')
  const failing = Object.entries(KIND_TEXT).flatMap(([kind, text]) => {
    const count = open.filter((finding) => finding.kind === kind).length
    return count > 0 ? [text(count)] : []
  })
  if (failingMonitors > 0) {
    failing.push(`${plural(failingMonitors, 'monitor')} ${failingMonitors === 1 ? 'is' : 'are'} failing in Datadog.`)
  }
  const down = sites?.filter((site) => !site.up) ?? []
  const reach =
    !sites || sites.length === 0
      ? 'It could not be checked.'
      : down.length > 0
        ? `Not answering: ${list(down.map((site) => site.name))}.`
        : 'It is up.'
  if (failing.length > 0 || down.length > 0) return [reach, ...failing].join(' ')
  return state === 'clear' ? 'It is up, and nothing is failing.' : `${reach} No problems in what was checked.`
}

/** Parts of a product that failed for the same reason read as one line. */
export function groupGaps(gaps: Gap[]): Gap[] {
  const grouped = new Map<string, Gap>()
  for (const gap of gaps) {
    const key = `${gap.product} ${gap.detail}`
    const known = grouped.get(key)
    grouped.set(key, known ? { ...known, source: `${known.source}, ${gap.source}` } : gap)
  }
  return [...grouped.values()]
}
