import type { FailingMonitor, MonitorState, Watched } from '../types.ts'
import { ruleOf, type AlertGroup } from './alerts.ts'

const WORST_FIRST: MonitorState[] = ['failing', 'warning', 'noData']

/** A monitor is as bad as the worst of what it watches, and it has been so since the first one that is like that. */
export function monitorWith(
  { key, product, title, url }: Pick<FailingMonitor, 'key' | 'product' | 'title' | 'url'>,
  watched: Watched[],
): FailingMonitor {
  const state = WORST_FIRST.find((one) => watched.some((item) => item.state === one)) as MonitorState
  const those = watched.filter((item) => item.state === state)
  const [since = null] = those.flatMap((item) => item.since ?? []).sort()
  return { key, product, title, state, parts: those.flatMap(({ part }) => part ?? []), since, url, watched }
}

/** Datadog ends the title of an alert with “on app:web”, or the name of the monitor already has the “web”. */
function isNamed(part: string, title: string): boolean {
  const words = title.split(/[\s,]+/).map((word) => word.replace(/^[("'[]+|[)"'\].:;]+$/g, ''))
  return part.split(',').every((tag) => {
    const value = tag.indexOf(':') + 1
    const says = words.filter((word) => word.startsWith(tag.slice(0, value)))
    return words.includes(tag) || (says.length === 0 && words.includes(tag.slice(value)))
  })
}

/** What an alert is about, of the things that are not well. None when it is about another one, which is well by now. */
function watchedBy({ latest }: AlertGroup, { title, watched }: FailingMonitor): Watched[] {
  if (latest.title === title) return watched
  // Two that look the same without what is private cannot be told apart.
  const isOnly = ({ part }: Watched) => watched.filter((item) => item.part === part).length === 1
  const named = watched.filter((item) => item.part !== null && isOnly(item) && isNamed(item.part, latest.title))
  if (named.length > 0) return named
  return watched.some(({ part }) => part === null) ? watched : []
}

/**
 * A monitor can watch several things, and each one has an alert of its own, with its own 👀. What has no alert goes apart, so
 * that nobody takes it for something that somebody already has.
 */
export function splitMonitor(monitor: FailingMonitor, alerts: AlertGroup[]) {
  const about = alerts
    .filter(({ key }) => ruleOf(key) === monitor.key)
    .sort((a, b) => Number(a.latest.recovered) - Number(b.latest.recovered))
  const left = new Set(monitor.watched)
  const rows: { monitor: FailingMonitor; alert: AlertGroup | null }[] = []
  for (const alert of about) {
    // One that recovered in Slack only counts for what has no open alert.
    const own = watchedBy(alert, monitor).filter((item) => !alert.latest.recovered || left.has(item))
    if (own.length === 0) continue
    for (const item of own) left.delete(item)
    rows.push({ monitor: monitorWith(monitor, own), alert })
  }
  return left.size > 0 ? [...rows, { monitor: monitorWith(monitor, [...left]), alert: null }] : rows
}
