import { productOf, TIME_ZONE } from '../lib/config.ts'
import {
  formatClock,
  formatDay,
  formatDayClock,
  formatDuration,
  formatNumber,
  formatPercent,
  plural,
} from '../lib/format.ts'
import { clusterReleases } from '../lib/pull-math.ts'
import type { Week } from '../lib/pull-times.ts'
import { momentOf } from '../lib/zone.ts'
import type { HourBucket, OpenPull, ProductId, Release, Waiting } from '../lib/types.ts'

const DAY = 86_400_000
const CLUSTER_REACH = 1.3
const STRIP_FULL_HEIGHT_ERRORS = 10
const AXIS_END = 95
const RESULT_WORD = { success: 'released', failure: 'failed', running: 'in progress', cancelled: 'cancelled' } as const

export function ErrorStrip({ hours, name }: { hours: HourBucket[]; name: string }) {
  const peak = hours.reduce((top, hour) => (hour.errors > top.errors ? hour : top), { start: '', requests: 0, errors: 0 })
  const summary =
    peak.errors === 0
      ? `${name}: no server errors in the last 24 hours`
      : `${name}: server errors per hour over 24 hours, highest ${formatNumber(peak.errors)} at ${formatClock(peak.start)}`
  return (
    <div className="strip" role="img" aria-label={summary}>
      {hours.map((hour) => (
        <span
          key={hour.start}
          className="strip-hour"
          data-tip={plural(hour.errors, 'error')}
          data-tip-label={`${formatClock(hour.start)} to ${formatClock(Date.parse(hour.start) + 3_600_000)}, ${plural(hour.requests, 'request')}`}
        >
          <span
            className={hour.errors > 0 ? 'strip-bar' : hour.requests > 0 ? 'strip-quiet' : 'strip-none'}
            style={
              hour.errors > 0
                ? { height: `${Math.max(12, (hour.errors / Math.max(peak.errors, STRIP_FULL_HEIGHT_ERRORS)) * 100)}%` }
                : undefined
            }
          />
        </span>
      ))}
    </div>
  )
}

/** How many times something happened on each day, with today at the end. */
export function DayStrip({ days, name }: { days: number[]; name: string }) {
  const peak = Math.max(...days, STRIP_FULL_HEIGHT_ERRORS)
  return (
    <div
      className="strip"
      role="img"
      aria-label={`${name}: times per day over ${days.length} days, highest ${formatNumber(Math.max(...days))}`}
    >
      {days.map((count, index) => {
        const before = days.length - 1 - index
        return (
          <span
            key={before}
            className="strip-hour"
            data-tip={plural(count, 'time')}
            data-tip-label={before === 0 ? 'Today' : before === 1 ? 'Yesterday' : `${before} days ago`}
          >
            <span
              className={count > 0 ? 'strip-bar' : 'strip-quiet'}
              style={count > 0 ? { height: `${Math.max(12, (count / peak) * 100)}%` } : undefined}
            />
          </span>
        )
      })}
    </div>
  )
}

export function ReleaseTimeline({
  lanes,
  days,
  now,
}: {
  lanes: { product: ProductId; releases: Release[] | null }[]
  days: string[]
  now: number
}) {
  const start = now - days.length * DAY
  const position = (time: string | number) => ((new Date(time).getTime() - start) / (now - start)) * 100
  const ticks = days.map((day) => {
    const midnight = momentOf(day, 0, TIME_ZONE)
    return { day, label: formatDay(midnight), left: position(midnight) }
  })
  return (
    <div className="timeline">
      <div className="timeline-scroll">
        <div className="timeline-plot">
          <div className="timeline-lanes">
            {lanes.map(({ product, releases }) => {
              const shown = (releases ?? []).filter(
                (release) => Date.parse(release.startedAt) >= start && release.result !== 'cancelled',
              )
              const marks = clusterReleases(shown, position, CLUSTER_REACH)
              return (
                <div className="lane" key={product}>
                  <div className="lane-name">
                    <strong>{productOf(product).name}</strong>
                    <span>
                      {releases ? plural(shown.filter((release) => release.result === 'success').length, 'release') : 'No data'}
                    </span>
                  </div>
                  <div
                    className="lane-track"
                    role="img"
                    aria-label={`${productOf(product).name} releases, listed in the tables below`}
                  >
                    {ticks.map((tick) => (
                      <span key={tick.day} className="lane-grid" style={{ left: `${tick.left}%` }} />
                    ))}
                    {marks.map(({ left, releases: grouped }) => {
                      const first = grouped[0] as Release
                      const latest = grouped.at(-1) as Release
                      const many = grouped.length > 1
                      return (
                        <a
                          key={first.id}
                          href={latest.url}
                          target="_blank"
                          rel="noreferrer"
                          tabIndex={-1}
                          className={`lane-hit${first.result === 'failure' ? ' lane-hit-failure' : ''}`}
                          style={{ left: `${left}%` }}
                          data-tip={
                            many
                              ? `${grouped.length} ${RESULT_WORD[first.result]}`
                              : `${first.label} ${RESULT_WORD[first.result]}`
                          }
                          data-tip-label={
                            many
                              ? `${formatDayClock(first.startedAt)} to ${formatClock(latest.startedAt)}`
                              : formatDayClock(first.startedAt)
                          }
                        >
                          <span className={`lane-mark lane-${first.result}${many ? ' lane-many' : ''}`}>
                            {many ? <b>{grouped.length}</b> : null}
                          </span>
                        </a>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="timeline-axis" aria-hidden="true">
            {ticks
              .filter((tick, index) => index % 2 === 1 && tick.left < AXIS_END)
              .map((tick) => (
                <span key={tick.day} style={{ left: `${tick.left}%` }}>
                  {tick.label}
                </span>
              ))}
            <span className="axis-now">Now</span>
          </div>
        </div>
      </div>
      <div className="legend">
        <span>
          <i className="lane-mark lane-success" /> Released
        </span>
        <span>
          <i className="lane-mark lane-failure" /> Failed
        </span>
      </div>
    </div>
  )
}

export const WAITING_LABEL: Record<Waiting, string> = { author: 'Author', review: 'Review', merge: 'Merge' }
export const WAITING_ORDER: Waiting[] = ['review', 'author', 'merge']

export function AgeBars({ rows }: { rows: { label: string; pulls: OpenPull[] }[] }) {
  const most = Math.max(1, ...rows.map((row) => row.pulls.length))
  return (
    <div className="ages">
      <div className="legend">
        {WAITING_ORDER.map((waiting) => (
          <span key={waiting}>
            <i className={`swatch wait-${waiting}`} /> Waiting on {WAITING_LABEL[waiting].toLowerCase()}
          </span>
        ))}
      </div>
      {rows.map((row) => (
        <div className="age-row" key={row.label}>
          <span className="age-label">{row.label}</span>
          <div className="age-track">
            <div className="age-bar" style={{ width: `${(row.pulls.length / most) * 100}%` }}>
              {WAITING_ORDER.map((waiting) => {
                const count = row.pulls.filter((pull) => pull.waiting === waiting).length
                return count === 0 ? null : (
                  <span
                    key={waiting}
                    className={`age-part wait-${waiting}`}
                    style={{ flexGrow: count }}
                    data-tip={plural(count, 'pull request')}
                    data-tip-label={`${row.label}, waiting on ${WAITING_LABEL[waiting].toLowerCase()}`}
                  />
                )
              })}
            </div>
            <span className="age-total">{formatNumber(row.pulls.length)}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

export function Meter({ value, warnAt, label }: { value: number | null; warnAt: number; label: string }) {
  if (value === null) return <span className="muted">No data</span>
  const high = value >= warnAt
  return (
    <span className="meter">
      <span className={`meter-track${high ? ' meter-high' : ''}`} role="img" aria-label={`${label} ${formatPercent(value)}`}>
        <span style={{ width: `${Math.min(100, Math.max(1, value * 100))}%` }} />
      </span>
      <span className="meter-value">{formatPercent(value)}</span>
    </span>
  )
}

const middayOf = (day: string) => `${day}T12:00:00Z`

/** One point a week, with today at the end. Where a week has no point, the line stops and goes on after it. */
export function WeekLine({ name, weeks }: { name: string; weeks: Week[] }) {
  const peak = Math.max(1 / 60, ...weeks.map((week) => week.median ?? 0))
  const spots = weeks.map(({ from, to, changes, median }, index) => ({
    from,
    label: `${formatDay(middayOf(from))} to ${formatDay(middayOf(to))}`,
    changes: plural(changes, 'change'),
    said: median === null ? 'Too few to tell' : formatDuration(median),
    left: ((index + 0.5) / weeks.length) * 100,
    top: median === null ? null : 100 - (median / peak) * 100,
  }))
  const line = spots
    .flatMap(({ left, top }, index) => (top === null ? [] : [`${(spots[index - 1]?.top ?? null) === null ? 'M' : 'L'}${left} ${top}`]))
    .join('')
  return (
    <div
      className="week-line"
      role="img"
      aria-label={`${name}, typical change by week: ${spots.map(({ label, said }) => `${label}, ${said.toLowerCase()}`).join('; ')}`}
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d={line} vectorEffect="non-scaling-stroke" />
      </svg>
      {spots.map(({ from, label, changes, said, top }) => (
        <span key={from} data-tip={said} data-tip-label={`${label}, ${changes}`}>
          {top === null ? null : <i style={{ top: `${top}%` }} />}
        </span>
      ))}
    </div>
  )
}
