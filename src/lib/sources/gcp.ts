import { productOf } from '../config.ts'
import { mapLimit, request } from '../http.ts'
import { googleToken } from '../tokens.ts'
import type { DatabaseHealth, EndpointCheck, HourBucket, ProductId, ServiceHealth, TaskHealth } from '../types.ts'

const HOURS = 24
const HOUR = 3_600_000
const STREAK_PAGE = 100
const STREAK_PAGES = 5

const get = async <T>(url: string): Promise<T> => request<T>('Google Cloud', url, { token: await googleToken() })
const lastPart = (name: string) => name.split('/').at(-1) as string
const shortName = (name: string, suffix: string) => name.slice(0, name.length - suffix.length)

export async function loadEndpoints(id: ProductId): Promise<EndpointCheck[]> {
  return Promise.all(
    productOf(id).endpoints.map(async ({ name, url }): Promise<EndpointCheck> => {
      const started = performance.now()
      const base = { product: id, name, url }
      try {
        const response = await fetch(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(10_000) })
        await response.arrayBuffer()
        const ms = Math.round(performance.now() - started)
        return { ...base, up: response.ok, status: response.status, ms, note: response.ok ? null : `Answered ${response.status}` }
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError'
        const ms = Math.round(performance.now() - started)
        return { ...base, up: false, status: null, ms, note: timedOut ? 'No answer in 10 seconds' : 'Could not connect' }
      }
    }),
  )
}

interface TimeSeries {
  resource: { labels: Record<string, string> }
  metric: { labels?: Record<string, string> }
  points: { interval: { endTime: string }; value: { int64Value?: string; doubleValue?: number } }[]
}

async function timeSeries(project: string, params: Record<string, string>, groupBy: string[] = []): Promise<TimeSeries[]> {
  const query = new URLSearchParams(params)
  for (const field of groupBy) query.append('aggregation.groupByFields', field)
  query.set('pageSize', '2000')
  const answer = await get<{ timeSeries?: TimeSeries[] }>(
    `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${query}`,
  )
  return answer.timeSeries ?? []
}

interface CloudRunService {
  name: string
  updateTime: string
  terminalCondition?: { state?: string }
}

/** A service that is starting a new version still answers with the one before, so it is not a problem. */
const WORKING = new Set<string | undefined>(['CONDITION_SUCCEEDED', 'CONDITION_PENDING', 'CONDITION_RECONCILING'])

export async function loadServices(id: ProductId): Promise<ServiceHealth[] | null> {
  const { googleCloud } = productOf(id)
  if (!googleCloud) return null
  const { project, region, productionSuffix } = googleCloud
  const end = Math.floor(Date.now() / 60_000) * 60_000
  const start = end - HOURS * HOUR
  const [{ services = [] }, series] = await Promise.all([
    get<{ services?: CloudRunService[] }>(
      `https://run.googleapis.com/v2/projects/${project}/locations/${region}/services?pageSize=200`,
    ),
    timeSeries(
      project,
      {
        filter: 'metric.type="run.googleapis.com/request_count" AND resource.type="cloud_run_revision"',
        'interval.startTime': new Date(start).toISOString(),
        'interval.endTime': new Date(end).toISOString(),
        'aggregation.alignmentPeriod': '3600s',
        'aggregation.perSeriesAligner': 'ALIGN_DELTA',
        'aggregation.crossSeriesReducer': 'REDUCE_SUM',
      },
      ['resource.labels.service_name', 'metric.labels.response_code_class'],
    ),
  ])
  return services
    .filter((service) => service.name.endsWith(productionSuffix))
    .map((service): ServiceHealth => {
      const name = lastPart(service.name)
      const hours: HourBucket[] = Array.from({ length: HOURS }, (_, index) => ({
        start: new Date(start + index * HOUR).toISOString(),
        requests: 0,
        errors: 0,
      }))
      for (const item of series.filter((candidate) => candidate.resource.labels.service_name === name)) {
        for (const point of item.points) {
          const bucket = hours[Math.round((Date.parse(point.interval.endTime) - start) / HOUR) - 1]
          if (!bucket) continue
          const value = Number(point.value.int64Value ?? 0)
          bucket.requests += value
          if (item.metric.labels?.response_code_class === '5xx') bucket.errors += value
        }
      }
      return {
        product: id,
        name: shortName(name, productionSuffix),
        ready: WORKING.has(service.terminalCondition?.state),
        deployedAt: service.updateTime ?? null,
        requests: hours.reduce((sum, hour) => sum + hour.requests, 0),
        errors: hours.reduce((sum, hour) => sum + hour.errors, 0),
        hours,
        url: `https://console.cloud.google.com/run/detail/${region}/${name}/logs?project=${project}`,
      }
    })
    .sort((a, b) => b.errors - a.errors || b.requests - a.requests || a.name.localeCompare(b.name))
}

interface CloudRunJob {
  name: string
  latestCreatedExecution?: { createTime?: string; completionStatus?: string }
}

interface Execution {
  createTime: string
  completionTime?: string
  failedCount?: number
  succeededCount?: number
}

interface SchedulerJob {
  name: string
  schedule: string
  timeZone?: string
  state: string
  lastAttemptTime?: string
  status?: { code?: number }
  httpTarget?: { uri?: string }
}

export function failingStreak(executions: Execution[]) {
  const finished = executions.filter((execution) => execution.completionTime)
  const success = finished.find((execution) => (execution.succeededCount ?? 0) > 0 && !execution.failedCount)
  const failures = success ? finished.slice(0, finished.indexOf(success)) : finished
  return {
    streak: failures.length,
    since: failures.at(-1)?.createTime ?? null,
    lastSuccessAt: success?.createTime ?? null,
  }
}

async function recentExecutions(job: string): Promise<{ executions: Execution[]; more: boolean }> {
  const executions: Execution[] = []
  let token = ''
  for (let page = 0; page < STREAK_PAGES; page++) {
    const answer: { executions?: Execution[]; nextPageToken?: string } = await get(
      `https://run.googleapis.com/v2/${job}/executions?pageSize=${STREAK_PAGE}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`,
    )
    executions.push(...(answer.executions ?? []))
    token = answer.nextPageToken ?? ''
    if (!token || failingStreak(executions).lastSuccessAt) break
  }
  return { executions, more: Boolean(token) }
}

const RESULT: Record<string, TaskHealth['lastResult']> = {
  EXECUTION_SUCCEEDED: 'success',
  EXECUTION_FAILED: 'failure',
  EXECUTION_CANCELLED: 'failure',
  EXECUTION_RUNNING: 'running',
  EXECUTION_PENDING: 'running',
}

export async function loadTasks(id: ProductId): Promise<TaskHealth[] | null> {
  const { googleCloud } = productOf(id)
  if (!googleCloud) return null
  const { project, region, productionSuffix } = googleCloud
  const [{ jobs = [] }, scheduler] = await Promise.all([
    get<{ jobs?: CloudRunJob[] }>(`https://run.googleapis.com/v2/projects/${project}/locations/${region}/jobs?pageSize=200`),
    get<{ jobs?: SchedulerJob[] }>(
      `https://cloudscheduler.googleapis.com/v1/projects/${project}/locations/${region}/jobs?pageSize=200`,
    ),
  ])
  const schedules = scheduler.jobs ?? []
  const targetOf = (item: SchedulerJob) => item.httpTarget?.uri?.match(/\/jobs\/([^/:]+):run/)?.[1] ?? null

  const fromJobs = await mapLimit(
    jobs.filter((job) => job.name.endsWith(productionSuffix) && job.latestCreatedExecution),
    6,
    async (job): Promise<TaskHealth> => {
      const name = lastPart(job.name)
      const plans = schedules.filter((item) => targetOf(item) === name)
      const latest = job.latestCreatedExecution
      const { executions, more } = await recentExecutions(job.name)
      const { streak, since, lastSuccessAt } = failingStreak(executions)
      return {
        product: id,
        name: shortName(name, productionSuffix),
        schedule: plans.map((plan) => plan.schedule).join(' | ') || null,
        scheduleZone: plans[0]?.timeZone ?? null,
        paused: plans.length > 0 && plans.every((plan) => plan.state === 'PAUSED'),
        lastRunAt: latest?.createTime ?? null,
        lastResult: RESULT[latest?.completionStatus ?? ''] ?? 'unknown',
        failingStreak: streak,
        streakCapped: more && !lastSuccessAt,
        streakSince: since,
        lastSuccessAt,
        url: `https://console.cloud.google.com/run/jobs/details/${region}/${name}/executions?project=${project}`,
      }
    },
  )
  const fromScheduler = schedules
    .filter((item) => item.name.endsWith(productionSuffix) && !targetOf(item))
    .map((item): TaskHealth => {
      const failed = Boolean(item.status?.code)
      return {
        product: id,
        name: shortName(lastPart(item.name), productionSuffix),
        schedule: item.schedule,
        scheduleZone: item.timeZone ?? null,
        paused: item.state === 'PAUSED',
        lastRunAt: item.lastAttemptTime ?? null,
        lastResult: item.lastAttemptTime ? (failed ? 'failure' : 'success') : 'unknown',
        failingStreak: failed ? 1 : 0,
        streakCapped: false,
        streakSince: failed ? (item.lastAttemptTime ?? null) : null,
        lastSuccessAt: failed ? null : (item.lastAttemptTime ?? null),
        url: `https://console.cloud.google.com/cloudscheduler?project=${project}`,
      }
    })
  return [...fromJobs, ...fromScheduler].sort((a, b) => b.failingStreak - a.failingStreak || a.name.localeCompare(b.name))
}

interface SqlInstance {
  name: string
  state: string
  databaseVersion: string
}

async function latestUtilization(project: string, metric: string): Promise<Map<string, number>> {
  const end = Date.now()
  const series = await timeSeries(project, {
    filter: `metric.type="cloudsql.googleapis.com/database/${metric}/utilization"`,
    'interval.startTime': new Date(end - 30 * 60_000).toISOString(),
    'interval.endTime': new Date(end).toISOString(),
    'aggregation.alignmentPeriod': '1800s',
    'aggregation.perSeriesAligner': 'ALIGN_MEAN',
  })
  return new Map(
    series.flatMap((item) => {
      const value = item.points[0]?.value.doubleValue
      return value === undefined ? [] : [[(item.resource.labels.database_id ?? '').split(':').at(-1) as string, value] as const]
    }),
  )
}

export async function loadDatabases(id: ProductId): Promise<DatabaseHealth[]> {
  const { databases } = productOf(id)
  if (!databases) return []
  const { project, instances } = databases
  const [{ items = [] }, cpu, disk] = await Promise.all([
    get<{ items?: SqlInstance[] }>(`https://sqladmin.googleapis.com/v1/projects/${project}/instances`),
    latestUtilization(project, 'cpu'),
    latestUtilization(project, 'disk'),
  ])
  return instances.map((name): DatabaseHealth => {
    const instance = items.find((item) => item.name === name)
    return {
      product: id,
      name,
      engine: (instance?.databaseVersion ?? 'Unknown')
        .replace(/^MYSQL_(\d+)_(\d+).*/, 'MySQL $1.$2')
        .replace(/^POSTGRES_/, 'PostgreSQL '),
      running: instance?.state === 'RUNNABLE',
      cpu: cpu.get(name) ?? null,
      disk: disk.get(name) ?? null,
      url: `https://console.cloud.google.com/sql/instances/${name}/overview?project=${project}`,
    }
  })
}
