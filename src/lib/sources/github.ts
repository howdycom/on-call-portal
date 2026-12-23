import { productOf, PULL_WINDOW_DAYS, SETTINGS, TIME_ZONE, type ProductConfig } from '../config.ts'
import { readDisk, writeDisk } from '../cache.ts'
import { mapLimit } from '../http.ts'
import { latestOf } from '../merge-queue.ts'
import { addDays } from '../on-call/calendar.ts'
import { classifyWaiting } from '../pull-math.ts'
import type { ReleaseSettings } from '../settings.ts'
import type { MergedPull, OpenPull, ProductId, Release, ReleaseInfo, WaitingChange } from '../types.ts'
import { dayIn, momentOf } from '../zone.ts'
import { artifactJson, get, graphql, resultOf, runToRelease, workflowRuns } from './github-client.ts'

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
    workflowRuns(repo, style.deployWorkflow, `branch=${productionBranch}&per_page=${RELEASE_HISTORY}`),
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
    workflowRuns(product.repo, style.deployWorkflow, 'event=workflow_dispatch&per_page=100'),
    workflowRuns(product.repo, style.gateWorkflow, 'per_page=50'),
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
    workflowRuns(product.repo, style.deployWorkflow, `branch=${product.mergeBranch}&per_page=${RELEASE_HISTORY}`),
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
  commits?: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

interface SearchAnswer {
  search: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: PullNode[] }
}

const BASE_FIELDS = `number title url createdAt mergedAt author{login __typename} timelineItems(first:1,itemTypes:[READY_FOR_REVIEW_EVENT]){nodes{... on ReadyForReviewEvent{createdAt}}}`
const searchQuery = (fields: string) =>
  `query($q:String!,$after:String){search(query:$q,type:ISSUE,first:50,after:$after){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${BASE_FIELDS} ${fields}}}}}`
const MERGED = searchQuery('reviews(first:50,states:[APPROVED]){nodes{createdAt author{__typename}}}')
const OPEN = searchQuery('reviewDecision mergeable commits(last:1){nodes{commit{statusCheckRollup{state}}}}')

async function searchPulls(query: string, search: string): Promise<PullNode[]> {
  const nodes: PullNode[] = []
  let after: string | null = null
  do {
    const answer: SearchAnswer = await graphql<SearchAnswer>(query, { q: search, after })
    nodes.push(...answer.search.nodes)
    after = answer.search.pageInfo.hasNextPage ? answer.search.pageInfo.endCursor : null
  } while (after)
  return nodes
}

const BOT_LOGINS = new Set(['dependabot', ...SETTINGS.bots])
const isBot = (author: PullNode['author']) => !author || author.__typename !== 'User' || BOT_LOGINS.has(author.login)
const readyAt = (node: PullNode) => node.timelineItems.nodes[0]?.createdAt ?? node.createdAt

export const dayKey = (time: number | string) => dayIn(new Date(time).getTime(), TIME_ZONE)

export const recentDays = (count: number, now = Date.now()) =>
  Array.from({ length: count }, (_, index) => dayKey(now - (count - 1 - index) * 86_400_000))

/** GitHub does not take fractions of a second. */
const inSeconds = (time: number) => new Date(time).toISOString().replace(/\.\d+Z$/, 'Z')

async function mergedOn(product: ProductConfig, day: string, closed: boolean): Promise<MergedPull[]> {
  const key = `merged-${product.id}-${day}`
  if (closed) {
    const known = await readDisk<MergedPull[]>(key)
    if (known) return known.data
  }
  const midnight = momentOf(day, 0, TIME_ZONE)
  const range = `${inSeconds(midnight)}..${inSeconds(momentOf(addDays(day, 1), 0, TIME_ZONE) - 1000)}`
  const nodes = await searchPulls(MERGED, `repo:${product.repo} is:pr is:merged base:${product.mergeBranch} merged:${range}`)
  const pulls = nodes.map((node): MergedPull => {
    const approvals = (node.reviews?.nodes ?? []).filter((review) => review.author?.__typename === 'User')
    return {
      product: product.id,
      number: node.number,
      bot: isBot(node.author),
      readyAt: readyAt(node),
      approvedAt:
        approvals
          .map((review) => review.createdAt)
          .sort()
          .at(-1) ?? null,
      mergedAt: node.mergedAt ?? node.createdAt,
    }
  })
  if (closed) await writeDisk(key, { data: pulls, at: Date.now() })
  return pulls
}

/** Two windows, so every time can be compared with the one before. Closed days never change and stay on disk. */
export async function loadMergedPulls(id: ProductId): Promise<MergedPull[]> {
  const days = recentDays(PULL_WINDOW_DAYS * 2)
  const today = days.at(-1)
  const yesterday = days.at(-2)
  const perDay = await mapLimit(days, 6, (day) => mergedOn(productOf(id), day, day !== today && day !== yesterday))
  return perDay.flat()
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
        searchPulls(OPEN, `repo:${product.repo} is:pr is:open draft:false created:${created}`),
      ),
    )
  ).flat()
  return nodes.map((node) => ({
    product: id,
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    bot: isBot(node.author),
    readyAt: readyAt(node),
    ...classifyWaiting({
      reviewDecision: node.reviewDecision ?? null,
      mergeable: node.mergeable ?? null,
      checks: node.commits?.nodes[0]?.commit.statusCheckRollup?.state ?? null,
    }),
  }))
}
