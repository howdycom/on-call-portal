import { productOf, SETTINGS, TIME_ZONE, TREND_WEEKS, type ProductConfig } from '../config.ts'
import { readDisk, writeDisk } from '../cache.ts'
import { mapLimit } from '../http.ts'
import { latestOf } from '../merge-queue.ts'
import { addDays } from '../on-call/calendar.ts'
import { classifyWaiting, whyNotMerged } from '../pull-math.ts'
import type { ReleaseSettings } from '../settings.ts'
import type { MergedPull, OpenPull, ProductId, Release, ReleaseInfo, WaitingChange } from '../types.ts'
import { dayIn, momentOf } from '../zone.ts'
import { deployRuns } from './deploy-runs.ts'
import { artifactJson, get, inSeconds, resultOf, runToRelease, searchPulls, workflowRuns } from './github-client.ts'

const RELEASE_HISTORY = 100
const WAITING_LISTED = 30

interface Comparison {
  html_url: string
  ahead_by: number
  commits: {
    sha: string
    html_url: string
    parents: unknown[]
    author: { login: string } | null
    commit: { message: string; author: { name: string }; committer: { date: string } }
  }[]
}

async function waitingSince(product: ProductConfig, sha: string | null): Promise<ReleaseInfo['waiting']> {
  if (!sha) return { total: 0, oldestAt: null, changes: [], url: `https://github.com/${product.repo}` }
  const comparison = await get<Comparison>(`/repos/${product.repo}/compare/${sha}...${product.mergeBranch}`)
  const changes: WaitingChange[] = comparison.commits
    .filter((commit) => commit.parents.length < 2)
    .map((commit) => ({
      sha: commit.sha,
      title: commit.commit.message.split('\n')[0] as string,
      author: commit.author?.login ?? commit.commit.author.name,
      at: commit.commit.committer.date,
      url: commit.html_url,
    }))
    .reverse()
  const complete = comparison.commits.length >= comparison.ahead_by
  return {
    total: complete ? changes.length : comparison.ahead_by,
    oldestAt: changes.map((change) => change.at).sort()[0] ?? null,
    changes: changes.slice(0, WAITING_LISTED),
    url: comparison.html_url,
  }
}

const live = (releases: Release[]) => releases.find((release) => release.result === 'success') ?? null

interface ReleasePull {
  number: number
  html_url: string
  state: string
  closed_at: string | null
}
/** The newest ones. Only one can be open at a time. */
const RELEASE_PULLS_READ = 5

async function pullRequestReleases(product: ProductConfig, style: ReleaseSettings<'pull-request'>): Promise<ReleaseInfo> {
  const { repo, mergeBranch, productionBranch } = product
  const head = `${repo.split('/')[0]}:${mergeBranch}`
  const [runs, deployPulls] = await Promise.all([
    deployRuns(repo, style.deployWorkflow, productionBranch),
    get<ReleasePull[]>(`/repos/${repo}/pulls?state=all&base=${productionBranch}&head=${head}&per_page=${RELEASE_PULLS_READ}`),
  ])
  const releases = runs.map((run) => runToRelease(run, run.head_sha.slice(0, 7)))
  const pull = deployPulls.find(({ state }) => state === 'open')
  return {
    product: product.id,
    releases,
    failedAttempts: [],
    waiting: await waitingSince(product, live(releases)?.sha ?? null),
    lock: pull
      ? { locked: true, detail: `Merges are paused while release #${pull.number} is open`, url: pull.html_url }
      : { locked: false, detail: 'Merges are open', url: null, openSince: latestOf(deployPulls.map(({ closed_at }) => closed_at)) },
  }
}

interface LockRecord {
  locked: boolean
  release: string
  since: string
  until: string | null
  run_url: string
}

/** The newest record of a release is its state. */
function newestRecords(records: LockRecord[]): LockRecord[] {
  const newest = new Map<string, LockRecord>()
  for (const record of records) {
    const known = newest.get(record.release)
    if (!known || Date.parse(record.since) > Date.parse(known.since)) newest.set(record.release, record)
  }
  return [...newest.values()]
}

/** A lock past its end no longer holds. */
export const activeLock = (records: LockRecord[], now: number): LockRecord | null =>
  newestRecords(records).find((record) => record.locked && (!record.until || Date.parse(record.until) > now)) ?? null

/** When the last lock let go: because its release was over, or because its time passed. Only for when none is active. */
export const lockEnd = (records: LockRecord[]): string | null =>
  latestOf(newestRecords(records).map((record) => (record.locked ? record.until : record.since)))

const LOCK_LOOKBACK_MS = 310 * 60_000

async function announcedLock(product: ProductConfig): Promise<ReleaseInfo['lock']> {
  const { artifacts } = await get<{ artifacts: { id: number; created_at: string; expired: boolean }[] }>(
    `/repos/${product.repo}/actions/artifacts?name=deploy-lock&per_page=30`,
  )
  const recent = artifacts.filter((item) => !item.expired && Date.now() - Date.parse(item.created_at) < LOCK_LOOKBACK_MS)
  const records = await mapLimit(recent, 5, (item) => artifactJson<LockRecord>(product.repo, item.id))
  const lock = activeLock(records, Date.now())
  return lock
    ? { locked: true, detail: 'The merge queue is paused by a release', url: lock.run_url }
    : { locked: false, detail: 'Merges are open', url: null, openSince: lockEnd(records) }
}

interface GithubRelease {
  id: number
  tag_name: string
  target_commitish: string
  created_at: string
  published_at: string
  html_url: string
}

const DEPLOY_MATCH_MS = 15 * 60_000

async function announcedReleases(product: ProductConfig, style: ReleaseSettings<'announced'>): Promise<ReleaseInfo> {
  const [published, deploys, gates, lock] = await Promise.all([
    get<GithubRelease[]>(`/repos/${product.repo}/releases?per_page=${RELEASE_HISTORY}`),
    workflowRuns({ repo: product.repo, file: style.deployWorkflow, limit: RELEASE_HISTORY, filter: 'event=workflow_dispatch' }),
    workflowRuns({ repo: product.repo, file: style.gateWorkflow, limit: 50 }),
    announcedLock(product),
  ])
  const releases = published
    .filter((item) => item.published_at)
    .map((item): Release => {
      const publishedAt = Date.parse(item.published_at)
      const deploy = deploys.find(
        (run) =>
          run.head_sha === item.target_commitish &&
          Date.parse(run.created_at) < publishedAt &&
          Math.abs(Date.parse(run.updated_at) - publishedAt) < DEPLOY_MATCH_MS,
      )
      return {
        id: String(item.id),
        label: item.tag_name,
        sha: item.target_commitish,
        startedAt: deploy?.created_at ?? item.published_at,
        startKnown: deploy !== undefined,
        finishedAt: item.published_at,
        codeCutAt: item.created_at,
        result: 'success',
        by: deploy?.actor?.login ?? null,
        url: item.html_url,
      }
    })
  return {
    product: product.id,
    releases,
    failedAttempts: gates.filter((run) => resultOf(run) === 'failure').map((run) => runToRelease(run, run.head_sha.slice(0, 7))),
    waiting: await waitingSince(product, live(releases)?.label ?? null),
    lock,
  }
}

interface LockStatus {
  context: string
  state: string
  description: string | null
  target_url: string | null
  created_at: string
}

/**
 * GitHub's own "production" deployment records are not used: one step can write them as successful even when what comes after
 * it is never deployed.
 */
async function directReleases(product: ProductConfig, style: ReleaseSettings<'direct'>): Promise<ReleaseInfo> {
  const [runs, status] = await Promise.all([
    deployRuns(product.repo, style.deployWorkflow, product.mergeBranch),
    get<{ statuses: LockStatus[] }>(
      `/repos/${product.repo}/commits/${product.mergeBranch}/status`,
    ),
  ])
  const releases = runs.map((run) => runToRelease(run, run.head_sha.slice(0, 7)))
  const lock = status.statuses.find((item) => item.context === style.lockStatus)
  return {
    product: product.id,
    releases,
    failedAttempts: [],
    waiting: await waitingSince(product, live(releases)?.sha ?? null),
    lock:
      lock?.state === 'pending'
        ? { locked: true, detail: lock.description ?? 'Merges are paused by the deploy lock', url: lock.target_url }
        : { locked: false, detail: 'Merges are open', url: null, openSince: lock?.created_at ?? null },
  }
}

export const loadReleases = (id: ProductId): Promise<ReleaseInfo> => {
  const product = productOf(id)
  const { release } = product
  if (release.style === 'pull-request') return pullRequestReleases(product, release)
  return release.style === 'announced' ? announcedReleases(product, release) : directReleases(product, release)
}

interface PullNode {
  number: number
  title: string
  url: string
  createdAt: string
  mergedAt: string | null
  author: { login: string; __typename: string } | null
  timelineItems: { nodes: { createdAt?: string }[] }
  reviews?: { nodes: { createdAt: string; author: { __typename: string } | null }[] }
  reviewDecision?: string | null
  mergeable?: string | null
  baseRefName?: string
  labels?: { nodes: { name: string }[] }
  commits?: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

const BASE_FIELDS = `number title url createdAt mergedAt author{login __typename} timelineItems(first:1,itemTypes:[READY_FOR_REVIEW_EVENT]){nodes{... on ReadyForReviewEvent{createdAt}}}`
const APPROVALS = 'reviews(last:50,states:[APPROVED]){nodes{createdAt author{__typename}}}'
const MERGED = `${BASE_FIELDS} ${APPROVALS}`
const OPEN = `${BASE_FIELDS} ${APPROVALS} baseRefName labels(first:50){nodes{name}} reviewDecision mergeable commits(last:1){nodes{commit{statusCheckRollup{state}}}}`

const BOT_LOGINS = new Set(['dependabot', ...SETTINGS.bots])
const isBot = (author: PullNode['author']) => !author || author.__typename !== 'User' || BOT_LOGINS.has(author.login)
const readyAt = (node: PullNode) => node.timelineItems.nodes[0]?.createdAt ?? node.createdAt

/** When people approved it, with the first time at the beginning. */
const approvalsOf = (node: PullNode): string[] =>
  (node.reviews?.nodes ?? [])
    .filter((review) => review.author?.__typename === 'User')
    .map((review) => review.createdAt)
    .sort()

export const dayKey = (time: number | string) => dayIn(new Date(time).getTime(), TIME_ZONE)

export const recentDays = (count: number, now = Date.now()) =>
  Array.from({ length: count }, (_, index) => dayKey(now - (count - 1 - index) * 86_400_000))

// The copies of before the first approval was read have other names, so that they are not used.
const mergedKey = (id: ProductId, day: string) => `merged-approvals-${id}-${day}`

async function mergedBetween(product: ProductConfig, first: string, last: string): Promise<MergedPull[]> {
  const range = `${inSeconds(momentOf(first, 0, TIME_ZONE))}..${inSeconds(momentOf(addDays(last, 1), 0, TIME_ZONE) - 1000)}`
  const nodes = await searchPulls<PullNode>(MERGED, `repo:${product.repo} is:pr is:merged base:${product.mergeBranch} merged:${range}`)
  return nodes.map((node) => {
    const approvals = approvalsOf(node)
    return {
      product: product.id,
      number: node.number,
      bot: isBot(node.author),
      readyAt: readyAt(node),
      firstApprovedAt: approvals[0] ?? null,
      approvedAt: approvals.at(-1) ?? null,
      mergedAt: node.mergedAt as string,
    }
  })
}

const DAYS_AT_ONCE = 7

/** Puts days in groups to ask for each one at once. The days of a group follow each other. */
export function daysTogether(days: string[]): string[][] {
  const groups: string[][] = []
  for (const day of days) {
    const group = groups.at(-1)
    if (group && group.length < DAYS_AT_ONCE && addDays(group.at(-1) as string, 1) === day) group.push(day)
    else groups.push([day])
  }
  return groups
}

/**
 * Closed days never change and stay on disk. The rest is asked for by weeks, because GitHub answers one long question much
 * sooner than many short ones at the same time.
 */
export async function loadMergedPulls(id: ProductId): Promise<MergedPull[]> {
  const product = productOf(id)
  const days = recentDays(TREND_WEEKS * 7)
  const open = days.slice(-2)
  const perDay = new Map<string, MergedPull[]>()
  for (const day of days.slice(0, -2)) {
    const known = await readDisk<MergedPull[]>(mergedKey(id, day))
    if (known) perDay.set(day, known.data)
  }
  await mapLimit(daysTogether(days.filter((day) => !perDay.has(day))), 3, async (group) => {
    const pulls = await mergedBetween(product, group[0] as string, group.at(-1) as string)
    for (const day of group) {
      const own = pulls.filter((pull) => dayKey(pull.mergedAt) === day)
      perDay.set(day, own)
      if (!open.includes(day)) await writeDisk(mergedKey(id, day), { data: own, at: Date.now() })
    }
  })
  return days.flatMap((day) => perDay.get(day) as MergedPull[])
}

const OPEN_RANGE_DAYS = [3, 10, 30]

/** Cuts the open queue by creation date, so a long one loads in parallel instead of page by page. */
export function openRanges(now: number): string[] {
  const edges = OPEN_RANGE_DAYS.map((days) => inSeconds(now - days * 86_400_000))
  const ranges = [`>=${edges[0]}`]
  edges.forEach((edge, index) => {
    const older = edges[index + 1]
    const before = inSeconds(Date.parse(edge) - 1000)
    ranges.push(older ? `${older}..${before}` : `<=${before}`)
  })
  return ranges
}

export async function loadOpenPulls(id: ProductId): Promise<OpenPull[]> {
  const product = productOf(id)
  const nodes = (
    await Promise.all(
      openRanges(Date.now()).map((created) =>
        searchPulls<PullNode>(OPEN, `repo:${product.repo} is:pr is:open draft:false created:${created}`),
      ),
    )
  ).flat()
  return nodes.map((node) => {
    const signals = {
      reviewDecision: node.reviewDecision ?? null,
      mergeable: node.mergeable ?? null,
      checks: node.commits?.nodes[0]?.commit.statusCheckRollup?.state ?? null,
    }
    const labels = (node.labels?.nodes ?? []).map(({ name }) => name)
    const at = signals.reviewDecision === 'APPROVED' && node.baseRefName === product.mergeBranch && approvalsOf(node).at(-1)
    return {
      product: id,
      number: node.number,
      title: node.title,
      url: node.url,
      author: node.author?.login ?? null,
      bot: isBot(node.author),
      readyAt: readyAt(node),
      ...classifyWaiting(signals),
      approved: at ? { at, ...whyNotMerged(signals, labels, product.mergeQueue) } : null,
    }
  })
}
