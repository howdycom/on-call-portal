import type { FailingMonitor, Finding, ProductId, Snapshot, TrackedError } from '../types.ts'
import { alertAbout, careOf, LISTED_DAYS, ruleOf, type AlertGroup, type Care } from './alerts.ts'
import type { OnCallState } from './types.ts'

const DAY = 86_400_000
/** An error is new for this long. */
const NEW_DAYS = 3
/** What is the same for longer than this does not go before what started today. */
const OLD_DAYS = 7
/** It happens a lot when it did so all week, and it still does. Sentry told about it once, and does not do it again. */
const OFTEN = { inAWeek: 100, inADay: 10 }
/** Sentry only says that an error grows when it is far from its forecast, so a clear jump counts too. */
const JUMP = { atLeast: 20, times: 3 }

/** Why an error is worth a look now. Without a reason, it can wait. */
export type Reason = 'back' | 'new' | 'growing' | 'often'

/** One problem, with what Sentry or Datadog say about it and its alert in Slack. At least one of the three is there. */
export interface Signal {
  id: string
  product: ProductId
  source: string
  title: string
  error: TrackedError | null
  reason: Reason | null
  monitor: FailingMonitor | null
  alert: AlertGroup | null
  /** Null when there is no alert that somebody could take. */
  care: Care | null
  /** Its last message in Slack says that it recovered, and its tool says that it did not. */
  recoveredInSlack: boolean
}

const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0)

/** How much an error happens: in the last 7 days, in the ones before, and on a usual day before yesterday. */
export function volumeOf({ days, firstSeen }: TrackedError, now: number) {
  const age = Math.floor((now - Date.parse(firstSeen)) / DAY)
  const usualDays = days.slice(0, -2)
  return {
    week: sum(days.slice(-7)),
    before: sum(days.slice(0, -7)),
    usual: sum(usualDays) / Math.max(1, Math.min(usualDays.length, age - 1)),
  }
}

export function reasonOf(error: TrackedError, now: number): Reason | null {
  const { state, last24Hours, firstSeen } = error
  const { week, usual } = volumeOf(error, now)
  if (last24Hours === 0) return null
  if (state === 'back') return 'back'
  // Something this young has no usual day to grow from.
  if (now - Date.parse(firstSeen) < NEW_DAYS * DAY) return 'new'
  const jumped = last24Hours >= JUMP.atLeast && last24Hours >= JUMP.times * usual
  if (jumped || (state === 'growing' && last24Hours > usual)) return 'growing'
  return week >= OFTEN.inAWeek && last24Hours >= OFTEN.inADay ? 'often' : null
}

type Place = 'first' | 'taken' | 'noData' | 'later' | 'closed' | 'hidden'

const isOld = ({ since }: FailingMonitor, now: number) => since !== null && now - Date.parse(since) > OLD_DAYS * DAY

const isRecent = ({ alert, recoveredInSlack }: Signal, now: number) =>
  alert !== null && !recoveredInSlack && now - alert.latest.at < LISTED_DAYS * DAY

function placeOf(signal: Signal, now: number): Place {
  const { error, reason, monitor, alert, care } = signal
  const recent = isRecent(signal, now)
  if (care?.state === 'done') {
    // Datadog knows better than a ✅ whether it still fails, so it does not leave the page.
    if (monitor?.state === 'failing') return now - (alert as AlertGroup).latest.at > DAY ? 'first' : 'taken'
    // Somebody closed it, and a day later it is still coming back or growing.
    const stillThere = error !== null && (reason === 'back' || reason === 'growing')
    const goesOn = stillThere && Date.parse(error.lastSeen) - (alert as AlertGroup).latest.at > DAY
    return goesOn ? 'first' : recent ? 'closed' : 'hidden'
  }
  // What is small and as always can wait. What fails cannot, however old it is: only somebody who looks can say that.
  const steady = monitor ? monitor.state !== 'failing' && isOld(monitor, now) : !reason
  if (steady && !recent) return error && volumeOf(error, now).week === 0 ? 'hidden' : 'later'
  if (monitor?.state === 'noData' && !recent) return 'noData'
  return !care || care.state === 'waiting' ? 'first' : 'taken'
}

function rankOf({ monitor, reason }: Signal, now: number): number {
  if (monitor) return monitor.state === 'failing' && !isOld(monitor, now) ? 0 : 3
  // It is there every day, so it does not cover what just started.
  if (reason === 'often') return 4
  return reason ? 1 : 2
}

/** Between two that are as bad, the bigger one goes first. Sentry often does not know the people of an error in a server. */
const sizeOf = ({ error }: Signal) => (error ? Math.max(error.people, error.last24Hours / 10) : 0)

interface Known {
  slack: Snapshot<AlertGroup[]>
  errors: Snapshot<TrackedError[]> | null
  monitors: Snapshot<FailingMonitor[]> | null
  /** What the page already shows, which is not said twice. */
  findings: Finding[]
  state: OnCallState
  now: number
  product?: ProductId | null
}

const dataOf = <T>(snapshot: Snapshot<T[]> | null) => (snapshot?.state === 'ok' ? snapshot.data : [])

const openAbout = (key: string, alerts: AlertGroup[]) =>
  alerts.filter((alert) => ruleOf(alert.key) === key && !alert.latest.recovered)

/** The alerts that a finding already tells about. */
const shownBy = (findings: Finding[], alerts: AlertGroup[]) =>
  new Set(findings.map((finding) => alertAbout(finding, alerts)?.key))

/** The monitors that fail now, without the ones that a finding already tells about. */
export function failingMonitors({ slack, monitors, findings }: Pick<Known, 'slack' | 'monitors' | 'findings'>) {
  const alerts = dataOf(slack)
  const shown = shownBy(findings, alerts)
  return dataOf(monitors).filter(({ key, state }) => {
    const open = openAbout(key, alerts)
    return state === 'failing' && (open.length === 0 || open.some((alert) => !shown.has(alert.key)))
  })
}

/**
 * Joins what Sentry, Datadog and Slack say about the same thing, and puts first what nobody has. It only decides what a page
 * shows: nothing here sends a message or a call.
 */
export function triage({ slack, errors, monitors, findings, state, now, product = null }: Known) {
  const alerts = dataOf(slack)
  const shown = shownBy(findings, alerts)

  const join = (key: string, error: TrackedError | null, monitor: FailingMonitor | null): Signal[] => {
    const about = alerts.filter((alert) => ruleOf(alert.key) === key)
    const open = openAbout(key, alerts)
    const tool = (error ?? monitor) as TrackedError | FailingMonitor
    const common = {
      product: tool.product,
      source: error ? 'Sentry' : 'Datadog',
      error,
      monitor,
      reason: error && reasonOf(error, now),
    }
    if (open.length === 0) {
      return [{ ...common, id: key, title: tool.title, alert: about[0] ?? null, care: null, recoveredInSlack: about.length > 0 }]
    }
    // A monitor can watch several apps, and each one has an alert of its own, with its own 👀 and the app in its title.
    return open.map((alert) => ({
      ...common,
      id: alert.key,
      title: error ? error.title : alert.latest.title,
      alert,
      care: careOf(alert, state, 'onCall', now),
      recoveredInSlack: false,
    }))
  }

  const direct = [
    ...dataOf(errors).flatMap((error) => join(error.key, error, null)),
    ...dataOf(monitors).flatMap((monitor) => join(monitor.key, null, monitor)),
  ]
  const joined = new Set(direct.map(({ id }) => id))
  const onlySlack = alerts
    .filter(({ key, latest }) => !latest.recovered && !joined.has(key))
    .map((alert): Signal => ({
      id: alert.key,
      product: alert.latest.product,
      source: alert.latest.source,
      title: alert.latest.title,
      error: null,
      reason: null,
      monitor: null,
      alert,
      care: careOf(alert, state, 'onCall', now),
      recoveredInSlack: false,
    }))
    .filter((signal) => isRecent(signal, now))

  const all = [...direct, ...onlySlack]
    .filter((signal) => !shown.has(signal.id) && (!product || signal.product === product))
    .sort((a, b) => rankOf(a, now) - rankOf(b, now) || sizeOf(b) - sizeOf(a))
    .map((signal) => ({ signal, place: placeOf(signal, now) }))
  const at = (place: Place) => all.filter((item) => item.place === place).map(({ signal }) => signal)
  const later = at('later')
  return {
    first: at('first'),
    taken: at('taken'),
    noData: at('noData'),
    later: {
      errors: later
        .flatMap(({ error }) => (error ? [{ ...error, week: volumeOf(error, now).week }] : []))
        .sort((a, b) => b.week - a.week),
      monitors: later.flatMap(({ monitor }) => monitor ?? []),
    },
    closed: at('closed').length,
  }
}
