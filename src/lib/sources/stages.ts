import { productOf, SLACK_URL, type ProductConfig } from '../config.ts'
import { HttpError, mapLimit } from '../http.ts'
import {
  announcedStage,
  directStage,
  pullRequestStage,
  type AnnouncedFacts,
  type CheckFacts,
  type DirectFacts,
  type PullRequestFacts,
  type QuietReason,
  type RunFacts,
} from '../stage.ts'
import type { ReleaseSettings } from '../settings.ts'
import type { ProductId, ReleaseStage } from '../types.ts'
import {
  artifactJson,
  checkReason,
  get,
  graphql,
  jobsOf,
  resultOf,
  runFailure,
  workflowRuns,
  type Job,
  type WorkflowRun,
} from './github-client.ts'

const HOUR = 3_600_000

async function runFacts(repo: string, run: WorkflowRun): Promise<RunFacts> {
  const result = resultOf(run)
  const failure = result === 'failure' ? await runFailure(repo, run.id) : null
  return {
    result,
    startedAt: run.created_at,
    sha: run.head_sha,
    url: run.html_url,
    failure: failure ? `${failure.job}: ${failure.reason}` : null,
  }
}

interface CheckNode {
  __typename: string
  databaseId?: number
  name?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  isRequired: boolean
}

interface ReleasePullNode {
  number: number
  url: string
  createdAt: string
  headRefOid: string
  mergeable: string
  reviewDecision: string | null
}

interface CheckPage {
  repository: {
    pullRequest: {
      commits: {
        nodes: {
          commit: {
            statusCheckRollup: {
              contexts: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: CheckNode[] }
            } | null
          }
        }[]
      }
    }
  }
}

const PASSED = new Set(['SUCCESS', 'NEUTRAL'])
const UNFINISHED = new Set(['PENDING', 'EXPECTED'])

/** GitHub lists every attempt of a check, so only the newest one of each name counts. */
export function summarizeChecks(nodes: CheckNode[]): Omit<CheckFacts, 'firstFailure'> & { firstFailedId: number | null } {
  const newest = new Map<string, CheckNode>()
  for (const node of nodes) {
    const name = node.name ?? node.context ?? ''
    const known = newest.get(name)
    if (!known || (node.databaseId ?? 0) >= (known.databaseId ?? 0)) newest.set(name, node)
  }
  const checks = [...newest.entries()].map(([name, node]) => ({
    name,
    node,
    outcome:
      node.__typename === 'CheckRun' ? (node.status === 'COMPLETED' ? (node.conclusion ?? '') : 'PENDING') : (node.state ?? ''),
  }))
  const failed = checks.filter(
    ({ outcome }) => !PASSED.has(outcome) && !UNFINISHED.has(outcome) && outcome !== 'SKIPPED' && outcome !== 'STALE',
  )
  return {
    passed: checks.filter(({ outcome }) => PASSED.has(outcome)).length,
    running: checks.filter(({ outcome }) => UNFINISHED.has(outcome)).length,
    failed: failed.map(({ name, node }) => ({ name, required: node.isRequired })),
    firstFailedId: failed.find(({ node }) => node.__typename === 'CheckRun')?.node.databaseId ?? null,
  }
}

const CHECKS = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{databaseId name status conclusion isRequired(pullRequestNumber:$number)} ... on StatusContext{context state isRequired(pullRequestNumber:$number)}}}}}}}}}}`

async function pullChecks(repo: string, number: number): Promise<CheckFacts> {
  const [owner, name] = repo.split('/')
  const nodes: CheckNode[] = []
  let after: string | null = null
  do {
    const page: CheckPage = await graphql<CheckPage>(CHECKS, { owner, name, number, after })
    const contexts = page.repository.pullRequest.commits.nodes[0]?.commit.statusCheckRollup?.contexts
    nodes.push(...(contexts?.nodes ?? []))
    after = contexts?.pageInfo.hasNextPage ? contexts.pageInfo.endCursor : null
  } while (after)
  const { firstFailedId, ...counts } = summarizeChecks(nodes)
  return { ...counts, firstFailure: firstFailedId ? await checkReason(repo, firstFailedId) : null }
}

const RELEASE_PULLS = `query($owner:String!,$name:String!,$base:String!,$head:String!,$backports:String!,$withBackports:Boolean!){
  repository(owner:$owner,name:$name){pullRequests(states:OPEN,baseRefName:$base,headRefName:$head,first:1){nodes{number url createdAt headRefOid mergeable reviewDecision}}}
  search(query:$backports,type:ISSUE,first:5) @include(if:$withBackports){nodes{... on PullRequest{number url createdAt headRefName}}}
}`

async function pullRequestFacts(product: ProductConfig, style: ReleaseSettings<'pull-request'>): Promise<PullRequestFacts> {
  const { repo, mergeBranch, productionBranch } = product
  const { backportBranch, openingWorkflow } = style
  const [owner, name] = repo.split('/')
  const [pulls, deploys, openings] = await Promise.all([
    graphql<{
      repository: { pullRequests: { nodes: ReleasePullNode[] } }
      search?: { nodes: { number: number; url: string; createdAt: string; headRefName: string }[] }
    }>(RELEASE_PULLS, {
      owner,
      name,
      base: productionBranch,
      head: mergeBranch,
      backports: `repo:${repo} is:pr is:open base:${mergeBranch} head:${backportBranch}`,
      withBackports: backportBranch !== null,
    }),
    workflowRuns(repo, style.deployWorkflow, `branch=${productionBranch}&per_page=5`),
    openingWorkflow ? workflowRuns(repo, openingWorkflow, 'per_page=5') : [],
  ])
  const pull = pulls.repository.pullRequests.nodes[0]
  const backport = pulls.search?.nodes.find((node) => node.headRefName.startsWith(String(backportBranch)))
  const deploy = deploys.find((run) => resultOf(run) !== 'cancelled')
  const opening = openings.find((run) => run.status === 'completed')
  const openingFailed = opening && resultOf(opening) === 'failure' ? opening : null
  return {
    deploy: deploy ? await runFacts(repo, deploy) : null,
    pull: pull
      ? {
          number: pull.number,
          url: pull.url,
          openedAt: pull.createdAt,
          sha: pull.headRefOid,
          conflict: pull.mergeable === 'CONFLICTING',
          approved: pull.reviewDecision === 'APPROVED',
          changesRequested: pull.reviewDecision === 'CHANGES_REQUESTED',
          checks: await pullChecks(repo, pull.number),
        }
      : null,
    backport: backport ? { number: backport.number, url: backport.url, openedAt: backport.createdAt } : null,
    openingFailure: openingFailed
      ? {
          at: openingFailed.updated_at,
          url: openingFailed.html_url,
          reason: (await runFailure(repo, openingFailed.id))?.reason ?? null,
        }
      : null,
  }
}

interface Artifact {
  id: number
  name: string
  created_at: string
  expired: boolean
}

interface ReleaseRecord {
  sha: string
  channel?: string
  thread_ts?: string
  go_ts?: string | null
}

const STATE = 'production-release-state'
const APPROVED = 'production-release-approved-'
const HELD = 'production-release-held-'
const LOOKBACK_MS = 30 * HOUR
/** A decision run is silent too, so the announcement can be the one before it. */
const SILENT_RUNS_READ = 3

/** Decisions run some hours after the announcement is due, counted on the hour because GitHub starts scheduled runs late. */
export function decisionTime(announcedAt: string, hoursLater: number): string {
  const announced = new Date(announcedAt)
  announced.setUTCHours(announced.getUTCHours() + hoursLater, 0, 0, 0)
  return announced.toISOString()
}

/** A No Go names the UTC time its window closes, as in "production-release-held-<run>-2300". */
export function heldUntil(name: string, announcedAt: string): string | null {
  const [, hours, minutes] = name.match(/-(\d{2})(\d{2})$/) ?? []
  if (!hours || !minutes) return null
  const until = new Date(announcedAt)
  until.setUTCHours(Number(hours), Number(minutes), 0, 0)
  if (until.getTime() < Date.parse(announcedAt)) until.setUTCDate(until.getUTCDate() + 1)
  return until.toISOString()
}

/** Why a scheduled announcement ended well without announcing anything, told by which of its steps ran. */
export function quietReason(jobs: Job[], style: ReleaseSettings<'announced'>): QuietReason {
  const job = jobs.find((item) => item.name === style.announceJob)
  if (!job) return 'unknown'
  const ran = (step: string) => job.steps?.some((item) => item.name === step && item.conclusion === 'success') ?? false
  if (ran(style.noReleaseStep)) return 'no-release-day'
  return ran(style.manualStep) ? 'manual-apply' : 'up-to-date'
}

const slackThread = (record: ReleaseRecord): string | null => {
  const at = record.thread_ts ?? record.go_ts
  return record.channel && at ? `${SLACK_URL}/archives/${record.channel}/p${at.replace('.', '')}` : null
}

async function isFrozen(repo: string, variable: string): Promise<boolean> {
  try {
    return (await get<{ value: string }>(`/repos/${repo}/actions/variables/${variable}`)).value.trim() === 'true'
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return false
    throw error
  }
}

async function announcedFacts(repo: string, style: ReleaseSettings<'announced'>, now: number): Promise<AnnouncedFacts> {
  const [frozen, gates, published] = await Promise.all([
    isFrozen(repo, style.freezeVariable),
    workflowRuns(repo, style.gateWorkflow, 'per_page=15'),
    get<{ published_at: string | null }[]>(`/repos/${repo}/releases?per_page=5`),
  ])
  const recent = await mapLimit(
    gates.filter((run) => now - Date.parse(run.created_at) < LOOKBACK_MS),
    5,
    async (run) => ({
      run,
      artifacts: (await get<{ artifacts: Artifact[] }>(`/repos/${repo}/actions/runs/${run.id}/artifacts`)).artifacts,
    }),
  )
  const newest = (prefix: string) => {
    for (const { run, artifacts } of recent) {
      const artifact = artifacts.find((item) => item.name.startsWith(prefix) && !item.expired)
      if (artifact) return { run, artifact }
    }
    return null
  }
  const announced = newest(STATE)
  const approved = newest(APPROVED)
  const record = announced ? await artifactJson<ReleaseRecord>(repo, announced.artifact.id) : null
  const approval = approved ? await artifactJson<ReleaseRecord>(repo, approved.artifact.id) : null
  const held = announced ? newest(`${HELD}${announced.run.id}-`) : null
  const heldTime = held && announced ? heldUntil(held.artifact.name, announced.run.created_at) : null

  const lastFinished = recent.find(({ run }) => run.status === 'completed')
  const failed = lastFinished && resultOf(lastFinished.run) === 'failure' ? lastFinished.run : null

  const silent = recent.filter(
    ({ run, artifacts }) => run.event === 'schedule' && resultOf(run) === 'success' && artifacts.length === 0,
  )
  const quietRuns = await mapLimit(silent.slice(0, SILENT_RUNS_READ), SILENT_RUNS_READ, async ({ run }) => ({
    run,
    jobs: await jobsOf(repo, run.id),
  }))
  const quiet = quietRuns.find(({ jobs }) => jobs.some((job) => job.name === style.announceJob && job.conclusion === 'success'))

  const deploys = approved ? await workflowRuns(repo, style.deployWorkflow, 'event=workflow_run&per_page=30') : []
  const deploy = deploys.find((run) => run.display_title === `Production release ${approved?.run.id}`)
  return {
    frozen,
    announcement:
      announced && record
        ? {
            at: announced.artifact.created_at,
            sha: record.sha,
            url: announced.run.html_url,
            threadUrl: slackThread(record),
            decidesAt: decisionTime(announced.run.created_at, style.decisionHours),
          }
        : null,
    quiet: quiet ? { at: quiet.run.created_at, reason: quietReason(quiet.jobs, style), url: quiet.run.html_url } : null,
    approval: approved && approval ? { at: approved.artifact.created_at, sha: approval.sha, url: approved.run.html_url } : null,
    deploy: deploy ? await runFacts(repo, deploy) : null,
    held: heldTime ? { until: heldTime } : null,
    gateFailure: failed
      ? { at: failed.updated_at, url: failed.html_url, reason: (await runFailure(repo, failed.id))?.reason ?? null }
      : null,
    lastReleaseAt:
      published
        .flatMap((item) => item.published_at ?? [])
        .sort()
        .at(-1) ?? null,
  }
}

const stateStatus = (repo: string, branch: string) =>
  get<{ statuses: { context: string; state: string; description: string | null; target_url: string | null }[] }>(
    `/repos/${repo}/commits/${branch}/status`,
  )

async function directFacts({ repo, mergeBranch }: ProductConfig, style: ReleaseSettings<'direct'>): Promise<DirectFacts> {
  const [runs, status] = await Promise.all([
    workflowRuns(repo, style.deployWorkflow, `branch=${mergeBranch}&per_page=30`),
    stateStatus(repo, mergeBranch),
  ])
  const counted = runs.filter((run) => resultOf(run) !== 'cancelled')
  const latest = counted[0]
  const finished = counted.filter((run) => run.status === 'completed')
  const successAt = finished.findIndex((run) => resultOf(run) === 'success')
  const failedRuns = finished.slice(0, successAt < 0 ? finished.length : successAt)
  const running = latest && resultOf(latest) === 'running' ? await jobsOf(repo, latest.id) : []
  const failure = latest && resultOf(latest) === 'failure' ? await runFailure(repo, latest.id) : null
  const lock = status.statuses.find((item) => item.context === style.lockStatus && item.state === 'pending')
  return {
    run: latest ? { ...(await runFacts(repo, latest)), failure: failure?.reason ?? null } : null,
    runningStep: running.find((job) => job.status === 'in_progress')?.name ?? null,
    failedAtBuilds: failure ? /build/i.test(failure.job) : false,
    failuresInARow: failedRuns.length,
    firstFailureAt: failedRuns.at(-1)?.created_at ?? null,
    lock: lock ? { detail: lock.description ?? 'Merges are paused', url: lock.target_url } : null,
  }
}

export async function loadStage(id: ProductId): Promise<ReleaseStage> {
  const now = Date.now()
  const product = productOf(id)
  const { release } = product
  if (release.style === 'pull-request') return pullRequestStage(product, await pullRequestFacts(product, release), now)
  if (release.style === 'announced') {
    return announcedStage(product, release.freezeGuide, await announcedFacts(product.repo, release, now), now)
  }
  return directStage(product, await directFacts(product, release), now)
}
