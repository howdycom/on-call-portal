import { cached } from '../cache.ts'
import { PRODUCTS, SETTINGS, TTL } from '../config.ts'
import { request } from '../http.ts'
import { lineOf, monitorTitle } from '../on-call/alerts.ts'
import { monitorWith } from '../on-call/monitors.ts'
import type { DatadogSettings } from '../settings.ts'
import type { FailingMonitor, MonitorState, ProductId, Snapshot, Watched } from '../types.ts'

export const DAYS_OF_EVENTS = 14
const PAGE_SIZE = 100
/** The most that Datadog gives at once. */
const EVENTS_IN_A_PAGE = 1000
const MAX_PAGES = 5

export const DATADOG_NOT_CONNECTED = 'The portal is not connected to Datadog yet.'

/** One of the things that a monitor watches. https://docs.datadoghq.com/api/latest/monitors/#monitors-group-search */
interface Group {
  monitor_id: number
  monitor_name: string
  group: string
  status: string
  /** In seconds, or 0 when it never happened. */
  last_triggered_ts: number
  last_nodata_ts: number
}

interface Search {
  groups: Group[]
  metadata: { page_count: number }
}

const STATES: Record<string, MonitorState> = { Alert: 'failing', Warn: 'warning', 'No Data': 'noData' }
/** What Datadog calls the whole monitor. */
const WHOLE = new Set(['*', 'total'])

/** The biggest sites have a name before the site, and the others are the site itself. */
const pagesOf = ({ site }: DatadogSettings) => `https://${site.split('.').length > 2 ? '' : 'app.'}${site}`

async function readGroups({ site }: DatadogSettings, token: string, monitors: string): Promise<Group[]> {
  const groups: Group[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({
      query: `muted:false group_status:(alert OR warn OR "no data") (${monitors})`,
      page: String(page),
      per_page: String(PAGE_SIZE),
    })
    const answer = await request<Search>('Datadog', `https://api.${site}/api/v1/monitor/groups/search?${query}`, { token })
    groups.push(...answer.groups)
    if (page + 1 >= answer.metadata.page_count) break
  }
  return groups
}

function watchedIn({ group, status, last_nodata_ts: silent, last_triggered_ts: triggered }: Group): Watched[] {
  const state = STATES[status]
  if (!state) return []
  const time = state === 'noData' ? silent : triggered
  return [{ part: WHOLE.has(group) ? null : lineOf(group), state, since: time > 0 ? new Date(time * 1000).toISOString() : null }]
}

function monitorOf(groups: [Group, ...Group[]], product: ProductId, pages: string): FailingMonitor[] {
  const [{ monitor_id: id, monitor_name: name }] = groups
  const watched = groups.flatMap(watchedIn)
  const about = { key: `datadog-${id}`, product, title: monitorTitle(name), url: `${pages}/monitors/${id}` }
  return watched.length > 0 ? [monitorWith(about, watched)] : []
}

/** What fails, warns or has no data in the monitors of each product. The ones that somebody muted are left out. */
export async function loadMonitors(
  settings: DatadogSettings,
  token = process.env.ON_CALL_DATADOG_TOKEN,
): Promise<FailingMonitor[]> {
  if (!token) throw new Error(DATADOG_NOT_CONNECTED)
  const products = await Promise.all(
    PRODUCTS.map(async ({ id, datadogMonitors }) => {
      const groups = datadogMonitors ? await readGroups(settings, token, datadogMonitors) : []
      const monitors = [...new Set(groups.map((group) => group.monitor_id))]
      return monitors.flatMap((monitor) =>
        monitorOf(groups.filter((group) => group.monitor_id === monitor) as [Group, ...Group[]], id, pagesOf(settings)),
      )
    }),
  )
  // The searches of two products can find the same monitor.
  return [
    ...new Map(
      products
        .flat()
        .toReversed()
        .map((monitor) => [monitor.key, monitor]),
    ).values(),
  ].toReversed()
}

/** Null when the configuration does not have Datadog, and then no page says anything about it. */
export async function getMonitors(options?: { force?: boolean }): Promise<Snapshot<FailingMonitor[]> | null> {
  const { datadog } = SETTINGS
  return datadog && cached('datadog-monitors', TTL.health, () => loadMonitors(datadog), options)
}

interface Events {
  data: { attributes: { timestamp: string; attributes: { status?: string; monitor_groups?: string[] } } }[]
  /** Where the next page starts, if there is one. */
  meta?: { page?: { after?: string } }
}

const CHANGES: Record<string, string> = { error: 'failed', warn: 'warned', ok: 'recovered' }

/** Each time that a monitor failed or recovered in the last days, with the newest first, and whether there are older ones. */
export async function loadMonitorChanges({ site }: DatadogSettings, key: string, token = process.env.ON_CALL_DATADOG_TOKEN) {
  if (!token) throw new Error(DATADOG_NOT_CONNECTED)
  const events: Events['data'] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await request<Events>('Datadog', `https://api.${site}/api/v2/events/search`, {
      token,
      method: 'POST',
      body: {
        filter: { query: `source:alert @monitor.id:${key.replace('datadog-', '')}`, from: `now-${DAYS_OF_EVENTS}d`, to: 'now' },
        sort: '-timestamp',
        page: { limit: EVENTS_IN_A_PAGE, ...(cursor ? { cursor } : {}) },
      },
    })
    events.push(...answer.data)
    cursor = answer.meta?.page?.after
    if (!cursor) break
  }
  const changes = events.flatMap(({ attributes: { timestamp, attributes } }) => {
    const what = CHANGES[attributes.status ?? '']
    return what
      ? [{ what, at: timestamp, parts: (attributes.monitor_groups ?? []).filter((part) => !WHOLE.has(part)).map(lineOf) }]
      : []
  })
  return { changes, more: cursor !== undefined }
}
