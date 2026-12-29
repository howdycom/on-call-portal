import { productOf, PRODUCTS, PULL_WINDOW_DAYS, SETTINGS, TIME_ZONE_LABEL } from '../config.ts'
import { findPull, getMergedPulls, getOpenPulls } from '../data.ts'
import { describeSchedule, formatAgo, formatDayClock, formatDuration, formatPercent } from '../format.ts'
import { alertAbout, careOf, openAlerts, ruleOf, type AlertGroup, type Care } from '../on-call/alerts.ts'
import { caseFor, GUIDE, leadOf, ROLE } from '../on-call/guide.ts'
import { splitMonitor } from '../on-call/monitors.ts'
import { current, HANDOVER_LABEL, nameOf, shiftDay, SLOTS, weeksFrom } from '../on-call/schedule.ts'
import { readThread } from '../on-call/thread.ts'
import type { OnCallState, Slot } from '../on-call/types.ts'
import { loadOverview } from '../overview.ts'
import { partOf } from '../parts.ts'
import { approvedOf, groupsOf, recentOnes, timesOf, weeksOf, WHAT_TO_DO, type Moment } from '../pull-times.ts'
import { DAYS_OF_EVENTS, loadMonitorChanges } from '../sources/datadog.ts'
import { getMergeQueue } from '../sources/merge-queue.ts'
import { getRepairs } from '../sources/repairs.ts'
import { loadError } from '../sources/sentry.ts'
import { loadThread } from '../sources/slack.ts'
import { inPlainWords, verdict } from '../status.ts'
import type {
  Distribution,
  ErrorState,
  FailingMonitor,
  Finding,
  MergedPull,
  MergeQueue,
  MonitorState,
  OpenPull,
  ProductId,
  Release,
  ReleaseInfo,
  ReleaseStage,
  Repairs,
  Snapshot,
  TrackedError,
} from '../types.ts'

const WEEKS = 6
const LATEST = 8
/** The oldest ones first, as in the page of pull requests. Some repositories have hundreds. */
const LISTED_PULLS = 40
/** The ones that happened last go first. */
const LISTED_ERRORS = 40

const at = (time: string | number | null) => (time === null ? null : formatDayClock(time))

/** What could not be read says why, and what is old says from when it is, so neither of them passes for good news. */
function told<T>(snapshot: Snapshot<T>, tell: (data: T) => unknown): unknown {
  if (snapshot.state === 'error') return { noData: snapshot.error }
  const data = tell(snapshot.data)
  return snapshot.refreshError ? { copyFrom: at(snapshot.at), whyItIsOld: snapshot.refreshError, data } : data
}

const NOT_CHECKED = 'Not checked by the portal'

const CARE: Record<Care['state'], string> = {
  onIt: 'the person responsible is on it (👀)',
  other: 'somebody else is looking (👀)',
  waiting: 'nobody took it yet',
  done: 'closed (✅)',
}

function alertOf(group: AlertGroup, state: OnCallState, slot: Slot, now: number) {
  const { product, source, title, at: time, url, replies } = group.latest
  const { state: care, who } = careOf(group, state, slot, now)
  return {
    product: productOf(product).name,
    source,
    title,
    at: at(time),
    messagesInSlackThisWeek: group.times,
    replies,
    care: CARE[care],
    who,
    url,
  }
}

const ERROR_STATE: Record<ErrorState, string> = {
  new: 'new',
  back: 'came back after somebody resolved it',
  growing: 'happens much more than before',
  known: 'known for a while',
}

const MONITOR_STATE: Record<MonitorState, string> = {
  failing: 'fails',
  warning: 'warns, but does not fail yet',
  noData: 'has no data, so nobody knows if what it watches is well',
}

const since = (time: string | null, now: number) => time && `${at(time)} (${formatAgo(time, now)})`

const errorOf = (error: TrackedError, now: number) => ({
  product: productOf(error.product).name,
  name: error.name,
  title: error.title,
  whereItHappens: error.place,
  state: ERROR_STATE[error.state],
  firstTime: since(error.firstSeen, now),
  lastTime: since(error.lastSeen, now),
  times: {
    sinceItExists: error.total,
    last24Hours: error.last24Hours,
    eachOfTheLast14DaysWithTodayAtTheEnd: error.days.join(', '),
  },
  peopleInTheLast14Days: error.people || 'Sentry does not know',
  url: error.url,
})

const monitorOf = (monitor: FailingMonitor, now: number) => ({
  product: productOf(monitor.product).name,
  title: monitor.title,
  state: MONITOR_STATE[monitor.state],
  parts: monitor.parts,
  since: since(monitor.since, now),
  url: monitor.url,
})

/** Reads something about the alert of a question. What cannot be read says why, and the rest of the answer goes on. */
async function readOrSay<T>(what: string, load: () => Promise<T>): Promise<T | { noData: string }> {
  try {
    return await load()
  } catch (error) {
    console.error(`${what} could not be read`, error)
    return { noData: (error as Error).message }
  }
}

/** What Sentry or Datadog know about one alert, asked at this moment. */
function historyOf(key: string, product: ProductId, now: number) {
  const { sentry, datadog } = SETTINGS
  if (sentry && key.startsWith('sentry-')) {
    return readOrSay('The history of an error', async () => {
      const { status, firstRelease, lastRelease, changes, ...error } = await loadError(sentry, key, product)
      const happened = changes.map(({ what, at: time }) => ({ what, when: since(time, now) }))
      return {
        tool: 'Sentry',
        ...errorOf(error, now),
        open: status === 'unresolved',
        firstRelease,
        lastRelease,
        changes: happened,
      }
    })
  }
  if (datadog && key.startsWith('datadog-')) {
    return readOrSay('The history of a monitor', async () => {
      const { changes, more } = await loadMonitorChanges(datadog, ruleOf(key))
      const failed = changes.filter(({ what }) => what === 'failed').length
      return {
        tool: 'Datadog',
        days: DAYS_OF_EVENTS,
        timesItFailed: more ? `at least ${failed}, because there are too many to read them all` : failed,
        latestChanges: changes.slice(0, LATEST).map(({ what, at: time, parts }) => ({ what, when: since(time, now), parts })),
      }
    })
  }
  return 'The portal does not read the tool of this alert'
}

type Direct = { errors: Snapshot<TrackedError[]> | null; monitors: Snapshot<FailingMonitor[]> | null }

/**
 * What a question is about: its message in Slack with the thread, and what Sentry or Datadog know. Only what the portal shows,
 * so nobody can ask for any other message or error.
 */
async function alertIn(id: string | undefined, slack: Snapshot<AlertGroup[]>, direct: Direct, state: OnCallState, now: number) {
  if (!id) return 'The question does not come from an alert'
  const groups = slack.state === 'ok' ? slack.data : []
  const message = groups.find(({ latest, earlier }) => [latest, ...earlier].some((alert) => alert.id === id))
  // The same thing has one name in the three tools, so a message in Slack also finds what its tool says now.
  const name = message ? ruleOf(message.key) : id
  const error = direct.errors?.state === 'ok' ? direct.errors.data.find(({ key }) => key === name) : undefined
  const watching = direct.monitors?.state === 'ok' ? direct.monitors.data.find(({ key }) => key === name) : undefined
  // Without a message, it is about what has no alert of its own, unless one arrived since then.
  const rows = watching ? splitMonitor(watching, groups) : []
  const row = message ? rows.find(({ alert }) => alert === message) : (rows.find(({ alert }) => !alert) ?? rows[0])
  const monitor = row?.monitor
  const group = message ?? (row ? row.alert : groups.find(({ key }) => ruleOf(key) === id))
  const shown = error ?? monitor ?? group?.latest
  if (!shown) {
    return {
      noData:
        slack.state === 'error' ? slack.error : 'The portal no longer has this alert. It only keeps the ones of the last week.',
    }
  }
  const history = historyOf(shown.key, shown.product, now)
  const asItIs = monitor ? { inDatadogNow: monitorOf(monitor, now) } : {}
  if (!group) {
    const inSlack =
      slack.state === 'ok' ? 'No message about it arrived in the alert channels in the last week' : { noData: slack.error }
    return { title: shown.title, ...asItIs, history: await history, inSlack }
  }
  const alert = [group.latest, ...group.earlier].find((item) => item.id === id) ?? group.latest
  const nameOfSlack = (slackId: string) => state.people.find((person) => person.slackId === slackId)?.name ?? null
  const thread = readOrSay('The thread of an alert', async () => ({
    of: at(alert.at),
    ...readThread(await loadThread(alert), nameOfSlack),
  }))
  return { ...alertOf(group, state, 'onCall', now), ...asItIs, history: await history, thread: await thread }
}

function findingOf(finding: Finding, state: OnCallState, groups: AlertGroup[], now: number) {
  const slot = leadOf(finding)
  const alert = alertAbout(finding, groups)
  return {
    product: productOf(finding.product).name,
    severity: finding.severity,
    title: finding.title,
    detail: finding.detail,
    whatItDoes: finding.does,
    technicalName: finding.part,
    since: at(finding.since),
    url: finding.url,
    whatToDo: `/on-call/guide?topic=${caseFor(finding)}`,
    whoLeads: nameOf(state, current(state, slot, now).personId),
    alertInSlack: alert ? alertOf(alert, state, slot, now) : null,
  }
}

const releaseOf = ({ label, result, startedAt, finishedAt, by, url }: Release) => ({
  label,
  result,
  startedAt: at(startedAt),
  finishedAt: at(finishedAt),
  by,
  url,
})

const releasesOf = ({ releases, failedAttempts, waiting, lock }: ReleaseInfo) => ({
  latest: releases.slice(0, LATEST).map(releaseOf),
  failedAttempts: failedAttempts.slice(0, LATEST).map(releaseOf),
  waitingToShip: {
    total: waiting.total,
    oldestAt: at(waiting.oldestAt),
    changes: waiting.changes.map(({ title, author, at: time, url }) => ({ title, author, mergedAt: at(time), url })),
  },
  merges: lock,
})

const stageOf = ({ badge, title, detail, since, steps, link, target, opensAt, pausesMerges }: ReleaseStage) => ({
  badge,
  title,
  detail,
  since: at(since),
  steps: steps.map((step) => `${step.label}: ${step.state}`),
  link,
  version: target?.label,
  opensAt: at(opensAt),
  pausesMerges,
})

/** The same as in the page: the order in which they go in, and why each one is where it is. */
const queueOf = ({ merging, next, skipped, lastMergeAt }: MergeQueue) => ({
  hasTheTurn: merging && { ...merging, since: at(merging.since) },
  nextInOrder: next,
  passedOverUntilFixed: skipped,
  lastMergeAt: at(lastMergeAt),
})

/** The ones that a bot fixed so that the queue can take them, as in the page. */
const repairsOf = ({ waiting, repaired, failed, merged, closed }: Repairs) => ({
  waitForAPerson: waiting.map(({ reason, repairedAt, ...pull }) => ({ ...pull, needs: reason, repairedAt: at(repairedAt) })),
  inTheLastDays: { days: PULL_WINDOW_DAYS, repaired, couldNotRepair: failed, merged: merged.length, closedWithoutMerging: closed },
  latestMerged: merged.slice(0, LATEST).map(({ repairedAt, mergedAt, held, approved, ...pull }) => ({
    ...pull,
    repairedAt: at(repairedAt),
    mergedAt: at(mergedAt),
    heldForReview: held,
    approvedByAPersonAfterTheRepair: approved,
  })),
})

const TOO_FEW = 'Too few to tell'

const duration = (value: Distribution | null) =>
  value && { median: formatDuration(value.median), slowestTenth: formatDuration(value.p90), pullRequests: value.count }

const waitsOf = (moments: Moment[] | undefined) =>
  moments?.map(({ name, changes, median, slow }) => ({
    when: name,
    changes,
    median: median === null ? TOO_FEW : formatDuration(median),
    atLeastTwiceTheShortest: slow,
  })) ?? TOO_FEW

/** The same numbers as in the page: without bots, and never for one person. */
function howLongOf(merged: MergedPull[], releases: Snapshot<ReleaseInfo>, now: number) {
  const times = releases.state === 'ok' ? timesOf(merged, releases.data.releases, now) : null
  return {
    days: PULL_WINDOW_DAYS,
    merged: recentOnes(merged, now).length,
    readyToProduction: times && {
      whatCounts: 'Approved changes, in the days when they reached production',
      inTheLastDays: duration(times.total),
      inTheWeeksBefore: duration(times.before),
      comparedWithBefore: times.change ?? TOO_FEW,
      whereTheTimeOfATypicalChangeGoes: times.route.map(({ name, hours }) => ({ part: name, time: formatDuration(hours) })),
      steps: times.steps.map(({ name, median, before, longestIn }) => ({
        waitingFor: name,
        median: formatDuration(median),
        medianInTheWeeksBefore: before === null ? TOO_FEW : formatDuration(before),
        changesWhereItIsTheLongest: longestIn,
      })),
      byWeek: weeksOf(times.trend).map(({ from, to, changes, median }) => ({
        from,
        to,
        changes,
        median: median === null ? TOO_FEW : formatDuration(median),
      })),
      byTheDayWhenItWasReady: waitsOf(times.moments?.ready),
      waitForAReleaseByTheHourOfTheMergeFromMondayToThursday: waitsOf(times.moments?.merged),
    },
  }
}

function approvedAndOpenOf(pulls: OpenPull[], now: number) {
  const { total, stuck } = approvedOf(pulls, now)
  return {
    total,
    approvedOverADayAgo: stuck.length,
    whatToDo: groupsOf(stuck).map((group) => ({ action: WHAT_TO_DO[group.todo], count: group.pulls.length })),
    oldestApproval: stuck.slice(0, LISTED_PULLS).map(({ number, title, author, approved, url }) => ({
      number,
      title,
      author,
      approvedSince: at(approved.at),
      why: approved.why,
      url,
    })),
  }
}

function openOf(pulls: OpenPull[]) {
  const human = pulls.filter((pull) => !pull.bot).sort((a, b) => Date.parse(a.readyAt) - Date.parse(b.readyAt))
  return {
    total: human.length,
    longestOpen: human.slice(0, LISTED_PULLS).map(({ number, title, author, readyAt, waiting, reason, url }) => ({
      number,
      title,
      author,
      readySince: at(readyAt),
      waitingFor: waiting,
      reason,
      url,
    })),
  }
}

/** Only an address that is a whole value counts. One inside a title was written by somebody else. */
const addressesIn = (text: string) => [...text.matchAll(/"(https?:\/\/[^"\s]+)"/g)].map((found) => found[1] as string)

const PULL = /(?:#|\b(?:pr|pull request|pull)\s*#?\s*)(\d{1,7})\b/gi
const MAX_PULLS = 3

/** The pull requests that the questions name, as the page of releases answers about them. */
async function pullsIn(questions: string[]) {
  const named = [...questions.join('\n').matchAll(PULL)].map((found) => Number(found[1]))
  return Promise.all(
    [...new Set(named.reverse())].slice(0, MAX_PULLS).map(async (number) => ({
      number,
      inEachProduct: await Promise.all(
        PRODUCTS.map(async ({ id, name }) => ({
          product: name,
          answer: told(await findPull(id, number), (pull) =>
            pull
              ? { title: pull.title, author: pull.author, state: pull.badge, detail: pull.detail, link: pull.link, url: pull.url }
              : 'It has no pull request with this number',
          ),
        })),
      ),
    })),
  )
}

export interface PortalData {
  /** What changes only with the configuration. */
  guide: string
  /** How everything is now. Inside the same minute it is the same text, so Claude can reuse what it already read. */
  now: string
  /** The pull requests that the person names. */
  pulls: string
  /** The alert that the question comes from, with what the team wrote in its thread. */
  alert: string
  addresses: Set<string>
}

/** Everything that the pages show, as text, for who has to answer about it. No emails, because no page shows them. */
export async function portalData(state: OnCallState, questions: string[], alertId?: string): Promise<PortalData> {
  const [{ now, slack, errors, monitors, results, open, recovered, gaps }, pulls, named] = await Promise.all([
    loadOverview(PRODUCTS),
    Promise.all(PRODUCTS.map(({ id }) => Promise.all([getOpenPulls(id), getMergedPulls(id), getMergeQueue(id), getRepairs(id)]))),
    pullsIn(questions),
  ])
  const asked = await alertIn(alertId, slack, { errors, monitors }, state, now)
  const groups = slack.state === 'ok' ? slack.data : []
  const inSlack = (group: AlertGroup | null | undefined) => {
    if (slack.state === 'error') return 'not known, because Slack could not be read'
    return group ? CARE[careOf(group, state, 'onCall', now).state] : 'no alert this week'
  }
  const slotNow = (slot: Slot) => {
    const { personId, until, nextId } = current(state, slot, now)
    return { person: nameOf(state, personId), does: ROLE[slot], until: at(until), next: nameOf(state, nextId) }
  }
  const everything = {
    now: `${at(now)}, ${new Date(now).getUTCFullYear()}. Every time here is in ${TIME_ZONE_LABEL}.`,
    summary: verdict(results),
    onCall: {
      now: Object.fromEntries(SLOTS.map((slot) => [slot, slotNow(slot)])),
      confirmedByALead: state.confirmed,
      leads: state.people.filter((person) => person.lead).map((person) => person.name),
      turnsChange: `Mondays at ${HANDOVER_LABEL}`,
      weeks: weeksFrom(state, shiftDay(now), WEEKS).map(({ monday, slots }) => ({
        monday,
        ...Object.fromEntries(
          SLOTS.map((slot) => [slot, slots[slot].map(({ from, to, personId }) => ({ from, to, person: nameOf(state, personId) }))]),
        ),
      })),
    },
    problemsNow: open.map((finding) => findingOf(finding, state, groups, now)),
    recoveredInTheLast24Hours: recovered.map((finding) => findingOf(finding, state, groups, now)),
    notChecked: gaps.map((gap) => ({ ...gap, product: productOf(gap.product).name })),
    otherAlertsInSlack: told(slack, (data) => {
      const { open: waiting, done } = openAlerts(data, open, state, now)
      const list = (items: typeof waiting) => items.map(({ group }) => alertOf(group, state, 'onCall', now))
      return { days: 3, open: list(waiting), closed: list(done) }
    }),
    openErrorsInSentry: errors
      ? told(errors, (data) => ({
          total: data.length,
          latest: data
            .slice(0, LISTED_ERRORS)
            .map((error) => ({ ...errorOf(error, now), alertInSlack: inSlack(groups.find(({ key }) => key === error.key)) })),
        }))
      : NOT_CHECKED,
    monitorsOfDatadogThatAreNotWell: monitors
      ? told(monitors, (data) =>
          data
            .flatMap((monitor) => splitMonitor(monitor, groups))
            .map(({ monitor, alert }) => ({ ...monitorOf(monitor, now), alertInSlack: inSlack(alert) })),
        )
      : NOT_CHECKED,
    products: results.map((result, index) => {
      const { product, health, releases, stage } = result
      const [openPulls, merged, queue, repairs] = pulls[index] as (typeof pulls)[number]
      return {
        id: product.id,
        name: product.name,
        repository: product.repo,
        summary: inPlainWords(result),
        nextRelease: told(stage, stageOf),
        releases: told(releases, releasesOf),
        health: {
          watchedElsewhere: product.watchedElsewhere,
          addresses: told(health.endpoints, (data) =>
            data.map(({ name, url, up, status, ms, note }) => ({ name, url, up, status, ms, note })),
          ),
          services: told(
            health.services,
            (data) =>
              data?.map(({ name, ready, deployedAt, requests, errors, hours, url }) => ({
                ...partOf(name),
                ready,
                deployedAt: at(deployedAt),
                last24Hours: { requests, serverErrors: errors },
                lastHour: hours.slice(-1).map((hour) => ({ requests: hour.requests, serverErrors: hour.errors })),
                url,
              })) ?? NOT_CHECKED,
          ),
          tasks: told(
            health.tasks,
            (data) =>
              data?.map((task) => ({
                ...partOf(task.name),
                runs: task.schedule ? describeSchedule(task.schedule, task.scheduleZone, now) : 'Only by hand',
                paused: task.paused,
                lastRunAt: at(task.lastRunAt),
                lastResult: task.lastResult,
                failedRunsInARow: task.failingStreak,
                lastSuccessAt: at(task.lastSuccessAt),
                url: task.url,
              })) ?? NOT_CHECKED,
          ),
          databases: told(health.databases, (data) =>
            data.map(({ name, engine, running, cpu, disk, url }) => ({
              ...partOf(name),
              engine,
              running,
              cpu: cpu === null ? null : formatPercent(cpu),
              disk: disk === null ? null : formatPercent(disk),
              url,
            })),
          ),
        },
        mergeQueue: queue ? told(queue, queueOf) : 'It has no merge queue',
        repairedPullRequests: repairs ? told(repairs, repairsOf) : 'No bot repairs its pull requests',
        openPullRequests: told(openPulls, openOf),
        approvedAndStillOpen: told(openPulls, (data) => approvedAndOpenOf(data, now)),
        howLongChangesTake: told(merged, (data) => howLongOf(data, releases, now)),
      }
    }),
  }
  const texts = { guide: JSON.stringify(GUIDE), now: JSON.stringify(everything), pulls: JSON.stringify(named), alert: JSON.stringify(asked) }
  return { ...texts, addresses: new Set(Object.values(texts).flatMap(addressesIn)) }
}
