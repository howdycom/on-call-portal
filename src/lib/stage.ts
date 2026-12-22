import type { ProductConfig } from './config.ts'
import { formatClock, formatDayClock, plural } from './format.ts'
import type { ReleaseStage, StageStep } from './types.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const WINDOW_LOOKAHEAD_DAYS = 14

/** The next time a release is due to open. Products without windows release on every merge. */
export function nextWindow(product: ProductConfig, now: number): string | null {
  const today = new Date(now)
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  const times = Array.from({ length: WINDOW_LOOKAHEAD_DAYS }, (_, index) => new Date(midnight + index * DAY)).flatMap((day) =>
    product.skipDays.includes(day.toISOString().slice(5, 10))
      ? []
      : product.windows
          .filter((window) => window.weekdays.includes(day.getUTCDay()))
          .map((window) => day.getTime() + window.opensUtcHour * HOUR),
  )
  const next = times.sort((a, b) => a - b).find((time) => time > now)
  return next === undefined ? null : new Date(next).toISOString()
}

/** Marks the steps before the current one as done and the ones after it as still to come. */
export const stepsAt = (labels: string[], index: number, state: 'current' | 'blocked'): StageStep[] =>
  labels.map((label, position) => ({ label, state: position < index ? 'done' : position === index ? state : 'todo' }))

const idle = (product: ProductConfig, now: number, detail: string): ReleaseStage => {
  const opensAt = nextWindow(product, now)
  return {
    product: product.id,
    state: 'idle',
    badge: 'Nothing in progress',
    title: opensAt ? `The next release opens ${formatDayClock(opensAt)}` : 'No release is in progress',
    detail,
    since: null,
    steps: [],
    link: null,
    target: null,
    opensAt,
    pausesMerges: false,
  }
}

export interface RunFacts {
  result: 'success' | 'failure' | 'running' | 'cancelled'
  startedAt: string
  sha: string
  url: string
  failure: string | null
}

export interface CheckFacts {
  passed: number
  running: number
  failed: { name: string; required: boolean }[]
  firstFailure: string | null
}

export interface PullRequestFacts {
  deploy: RunFacts | null
  pull: {
    number: number
    url: string
    openedAt: string
    sha: string
    conflict: boolean
    approved: boolean
    changesRequested: boolean
    checks: CheckFacts
  } | null
  backport: { number: number; url: string; openedAt: string } | null
  openingFailure: { at: string; url: string; reason: string | null } | null
}

const PULL_REQUEST_STEPS = ['Opened', 'Checks', 'Approval', 'Deploy']
const short = (sha: string) => sha.slice(0, 7)
const names = (failed: CheckFacts['failed']) => {
  const listed = failed.slice(0, 3).map((check) => check.name)
  return failed.length > listed.length ? `${listed.join(', ')} and ${failed.length - listed.length} more` : listed.join(', ')
}

export function pullRequestStage(product: ProductConfig, facts: PullRequestFacts, now: number): ReleaseStage {
  const { deploy, pull, backport, openingFailure } = facts
  const { mergeBranch, productionBranch } = product
  const base = { product: product.id, opensAt: null, pausesMerges: true }
  if (deploy?.result === 'running') {
    return {
      ...base,
      state: 'running',
      badge: 'Deploying',
      title: `Release ${short(deploy.sha)} is going out`,
      detail: 'There is nothing to do until it finishes.',
      since: deploy.startedAt,
      steps: stepsAt(PULL_REQUEST_STEPS, 3, 'current'),
      link: { label: 'Open the run', url: deploy.url },
      target: { label: short(deploy.sha), sha: deploy.sha },
    }
  }
  if (pull) {
    const { checks } = pull
    const release = `Release #${pull.number}`
    const open = {
      ...base,
      since: pull.openedAt,
      link: { label: 'Open the release', url: pull.url },
      target: { label: `#${pull.number}`, sha: pull.sha },
    }
    if (pull.conflict) {
      return {
        ...open,
        state: 'blocked',
        badge: 'Conflict',
        title: `${release} conflicts with ${productionBranch}`,
        detail: `Bring ${productionBranch} into ${mergeBranch} to clear it.`,
        steps: stepsAt(PULL_REQUEST_STEPS, 1, 'blocked'),
      }
    }
    if (checks.failed.length > 0) {
      const why = checks.firstFailure ? ` ${checks.firstFailure}` : ''
      const optional = checks.failed.every((check) => !check.required)
      return {
        ...open,
        state: 'blocked',
        badge: 'Checks failing',
        title: `${plural(checks.failed.length, 'check')} did not pass on release #${pull.number}`,
        detail: `${names(checks.failed)}.${why}${optional ? ' GitHub still lets it merge, so somebody has to decide.' : ''}`,
        steps: stepsAt(PULL_REQUEST_STEPS, 1, 'blocked'),
      }
    }
    if (checks.running > 0) {
      const total = checks.passed + checks.running
      return {
        ...open,
        state: 'running',
        badge: 'Checks running',
        title: `${release} is running its checks`,
        detail: `${checks.passed} of ${total} passed. ${pull.approved ? 'It is already approved.' : 'It also needs an approval.'}`,
        steps: stepsAt(PULL_REQUEST_STEPS, 1, 'current'),
      }
    }
    const passed = checks.passed > 0 ? `All ${checks.passed} checks passed. ` : ''
    if (pull.changesRequested) {
      return {
        ...open,
        state: 'blocked',
        badge: 'Changes requested',
        title: `A reviewer asked for changes on release #${pull.number}`,
        detail: `${passed}It cannot merge until that review is resolved.`,
        steps: stepsAt(PULL_REQUEST_STEPS, 2, 'blocked'),
      }
    }
    return {
      ...open,
      state: 'waiting',
      badge: pull.approved ? 'Ready to merge' : 'Needs approval',
      title: pull.approved ? `${release} is approved and ready to merge` : `${release} needs an approval`,
      detail: `${passed}${pull.approved ? 'Merging it starts the deploy.' : 'Somebody has to approve it and merge it.'}`,
      steps: stepsAt(PULL_REQUEST_STEPS, pull.approved ? 3 : 2, 'current'),
    }
  }
  if (backport) {
    return {
      ...base,
      state: 'blocked',
      badge: 'Backport needed',
      title: `A hotfix in ${productionBranch} is missing from ${mergeBranch}`,
      detail: `No release can open until backport #${backport.number} is merged. Merges to ${mergeBranch} are paused until then.`,
      since: backport.openedAt,
      steps: stepsAt(PULL_REQUEST_STEPS, 0, 'blocked'),
      link: { label: 'Open the backport', url: backport.url },
      target: null,
    }
  }
  if (openingFailure) {
    return {
      ...base,
      pausesMerges: false,
      state: 'failed',
      badge: 'Not opened',
      title: 'The release could not be opened',
      detail: openingFailure.reason ?? 'The run that opens it failed.',
      since: openingFailure.at,
      steps: stepsAt(PULL_REQUEST_STEPS, 0, 'blocked'),
      link: { label: 'Open the run', url: openingFailure.url },
      target: null,
    }
  }
  if (deploy?.result === 'failure') {
    return {
      ...base,
      pausesMerges: false,
      state: 'failed',
      badge: 'Deploy failed',
      title: `The deploy of ${short(deploy.sha)} failed`,
      detail: deploy.failure ?? 'Open the run to see which part failed.',
      since: deploy.startedAt,
      steps: stepsAt(PULL_REQUEST_STEPS, 3, 'blocked'),
      link: { label: 'Open the run', url: deploy.url },
      target: null,
    }
  }
  return idle(product, now, 'Nothing is stopping it.')
}

export type QuietReason = 'up-to-date' | 'manual-apply' | 'no-release-day' | 'unknown'

export interface AnnouncedFacts {
  frozen: boolean
  announcement: { at: string; sha: string; url: string; threadUrl: string | null; decidesAt: string } | null
  quiet: { at: string; reason: QuietReason; url: string } | null
  approval: { at: string; sha: string; url: string } | null
  deploy: RunFacts | null
  held: { until: string } | null
  gateFailure: { at: string; url: string; reason: string | null } | null
  lastReleaseAt: string | null
}

const ANNOUNCED_STEPS = ['Announced', 'Go / No-Go', 'Deploy']

export function announcedStage(
  product: ProductConfig,
  freezeGuide: string | null,
  facts: AnnouncedFacts,
  now: number,
): ReleaseStage {
  const { frozen, announcement, quiet, approval, deploy, held, gateFailure } = facts
  const lastRelease = Date.parse(facts.lastReleaseAt ?? '') || 0
  const isNews = (time: string) => Date.parse(time) > lastRelease
  const base = { product: product.id, opensAt: null, pausesMerges: false, target: null }
  if (frozen) {
    return {
      ...base,
      state: 'blocked',
      badge: 'Frozen',
      title: 'Deploys are frozen',
      detail: 'Nothing reaches production until the freeze is lifted.',
      since: null,
      steps: [],
      link: freezeGuide ? { label: 'Open the freeze guide', url: freezeGuide } : null,
    }
  }
  if (approval && isNews(approval.at)) {
    if (deploy?.result === 'failure' || deploy?.result === 'cancelled') {
      return {
        ...base,
        state: 'failed',
        badge: 'Deploy failed',
        title: `The deploy of ${short(approval.sha)} did not finish`,
        detail: deploy.failure ?? 'Open the run to see which part failed.',
        since: deploy.startedAt,
        steps: stepsAt(ANNOUNCED_STEPS, 2, 'blocked'),
        link: { label: 'Open the run', url: deploy.url },
      }
    }
    if (deploy?.result !== 'success') {
      return {
        ...base,
        pausesMerges: true,
        state: 'running',
        badge: 'Deploying',
        title: `Release ${short(approval.sha)} is going out`,
        detail: 'There is nothing to do until it finishes.',
        since: deploy?.startedAt ?? approval.at,
        steps: stepsAt(ANNOUNCED_STEPS, 2, 'current'),
        link: { label: 'Open the run', url: deploy?.url ?? approval.url },
        target: { label: short(approval.sha), sha: approval.sha },
      }
    }
  }
  if (gateFailure && isNews(gateFailure.at)) {
    return {
      ...base,
      state: 'failed',
      badge: 'Release failed',
      title: 'The last release attempt failed',
      detail: gateFailure.reason ?? 'Open the run to see which part failed.',
      since: gateFailure.at,
      steps: stepsAt(ANNOUNCED_STEPS, announcement ? 1 : 0, 'blocked'),
      link: { label: 'Open the run', url: gateFailure.url },
    }
  }
  if (announcement && isNews(announcement.at)) {
    const open = {
      ...base,
      since: announcement.at,
      link: announcement.threadUrl
        ? { label: 'Open the thread', url: announcement.threadUrl }
        : { label: 'Open the run', url: announcement.url },
      target: { label: short(announcement.sha), sha: announcement.sha },
    }
    if (held && now < Date.parse(held.until)) {
      return {
        ...open,
        state: 'blocked',
        badge: 'No Go',
        title: 'Somebody reacted No Go to the release',
        detail: `Once the reaction is removed, it goes out with the version that is ready then. This window closes at ${formatClock(held.until)}.`,
        steps: stepsAt(ANNOUNCED_STEPS, 1, 'blocked'),
      }
    }
    if (!held && now < Date.parse(announcement.decidesAt)) {
      return {
        ...open,
        pausesMerges: true,
        state: 'waiting',
        badge: 'Go / No-Go open',
        title: `The release goes out at ${formatClock(announcement.decidesAt)} unless somebody objects`,
        detail: 'It goes out sooner once every approver reacts Go.',
        steps: stepsAt(ANNOUNCED_STEPS, 1, 'current'),
      }
    }
    return {
      ...open,
      target: null,
      state: 'blocked',
      badge: 'Not released',
      title: 'The last window closed without a release',
      detail: `${held ? 'A No Go held it.' : 'The Go / No-Go did not approve it.'} ${opens(product, now)}`,
      steps: stepsAt(ANNOUNCED_STEPS, 1, 'blocked'),
    }
  }
  if (quiet?.reason === 'manual-apply' && isNews(quiet.at)) {
    return {
      ...base,
      state: 'blocked',
      badge: 'Manual step needed',
      title: 'The release needs an infrastructure change applied by hand',
      detail: 'Nothing was announced. The run names the resources and the guide to follow.',
      since: quiet.at,
      steps: stepsAt(ANNOUNCED_STEPS, 0, 'blocked'),
      link: { label: 'Open the run', url: quiet.url },
    }
  }
  const said =
    quiet?.reason === 'up-to-date'
      ? `Production already ran the newest version at the last window, ${formatDayClock(quiet.at)}.`
      : quiet?.reason === 'no-release-day'
        ? 'The last window fell on a day without releases.'
        : 'Nothing is stopping it.'
  return idle(product, now, said)
}

function opens(product: ProductConfig, now: number): string {
  const next = nextWindow(product, now)
  return next ? `The next one opens ${formatDayClock(next)}.` : 'The next one has no date yet.'
}

export interface DirectFacts {
  run: RunFacts | null
  runningStep: string | null
  failedAtBuilds: boolean
  failuresInARow: number
  firstFailureAt: string | null
  lock: { detail: string; url: string | null } | null
}

const DIRECT_STEPS = ['Merged', 'Builds', 'Deploy']

export function directStage(product: ProductConfig, facts: DirectFacts, now: number): ReleaseStage {
  const { run, runningStep, failedAtBuilds, failuresInARow, firstFailureAt, lock } = facts
  const base = { product: product.id, opensAt: null, pausesMerges: lock !== null, target: null }
  if (lock) {
    return {
      ...base,
      state: 'blocked',
      badge: 'Merges paused',
      title: 'The deploy lock is on',
      detail: `${lock.detail.replace(/\.$/, '')}.`,
      since: null,
      steps: [],
      link: lock.url ? { label: 'Open the run', url: lock.url } : null,
    }
  }
  if (run?.result === 'running') {
    const building = runningStep === null || /build/i.test(runningStep)
    const before =
      failuresInARow === 0 ? '' : failuresInARow === 1 ? ' The one before it failed.' : ` The ${failuresInARow} before it failed.`
    return {
      ...base,
      state: 'running',
      badge: building ? 'Building' : 'Deploying',
      title: `Release ${short(run.sha)} is going out`,
      detail: `${building ? 'It is waiting for the service builds.' : 'It is deploying the services.'}${before}`,
      since: run.startedAt,
      steps: stepsAt(DIRECT_STEPS, building ? 1 : 2, 'current'),
      link: { label: 'Open the run', url: run.url },
      target: { label: short(run.sha), sha: run.sha },
    }
  }
  if (run?.result === 'failure') {
    return {
      ...base,
      state: 'failed',
      badge: 'Deploy failed',
      title: failuresInARow > 1 ? `The last ${failuresInARow} deploys failed` : 'The last deploy failed',
      detail: `${run.failure ?? 'Open the run to see which part failed.'} The next merge tries again.`,
      since: firstFailureAt ?? run.startedAt,
      steps: stepsAt(DIRECT_STEPS, failedAtBuilds ? 1 : 2, 'blocked'),
      link: { label: 'Open the last run', url: run.url },
    }
  }
  return idle(product, now, `Each merge to ${product.mergeBranch} goes to production on its own.`)
}
