import { inflateRawSync } from 'node:zlib'
import { request, requestBytes } from '../http.ts'
import { githubToken } from '../tokens.ts'
import type { Release, ReleaseResult } from '../types.ts'

const API = 'https://api.github.com'

export const get = async <T>(path: string): Promise<T> => request<T>('GitHub', `${API}${path}`, { token: await githubToken() })

export async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const answer = await request<{ data?: T; errors?: { message: string }[] }>('GitHub', `${API}/graphql`, {
    token: await githubToken(),
    method: 'POST',
    body: { query, variables },
    timeout: 45_000,
  })
  if (!answer.data || answer.errors?.length) throw new Error(`GitHub: ${answer.errors?.[0]?.message ?? 'empty answer'}`)
  return answer.data
}

interface SearchAnswer<T> {
  search: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] }
}

/** Every pull request that a search finds, with the fields that are asked for. */
export async function searchPulls<T>(fields: string, search: string): Promise<T[]> {
  const query = `query($q:String!,$after:String){search(query:$q,type:ISSUE,first:50,after:$after){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${fields}}}}}`
  const nodes: T[] = []
  let after: string | null = null
  do {
    const answer: SearchAnswer<T> = await graphql<SearchAnswer<T>>(query, { q: search, after })
    nodes.push(...answer.search.nodes)
    after = answer.search.pageInfo.hasNextPage ? answer.search.pageInfo.endCursor : null
  } while (after)
  return nodes
}

/** GitHub does not take fractions of a second. */
export const inSeconds = (time: number) => new Date(time).toISOString().replace(/\.\d+Z$/, 'Z')

export interface WorkflowRun {
  id: number
  event: string
  status: string
  conclusion: string | null
  created_at: string
  updated_at: string
  head_sha: string
  html_url: string
  display_title: string
  actor: { login: string } | null
}

export const resultOf = (run: Pick<WorkflowRun, 'status' | 'conclusion'>): ReleaseResult => {
  if (run.status !== 'completed') return 'running'
  if (run.conclusion === 'success') return 'success'
  return run.conclusion === 'cancelled' || run.conclusion === 'skipped' ? 'cancelled' : 'failure'
}

export const runToRelease = (run: WorkflowRun, label: string): Release => {
  const result = resultOf(run)
  return {
    id: String(run.id),
    label,
    sha: run.head_sha,
    startedAt: run.created_at,
    startKnown: true,
    finishedAt: result === 'running' ? null : run.updated_at,
    codeCutAt: run.created_at,
    result,
    by: run.actor?.login ?? null,
    url: run.html_url,
  }
}

const newestFirst = (a: WorkflowRun, b: WorkflowRun) => Date.parse(b.created_at) - Date.parse(a.created_at)

/** GitHub sometimes answers with a list from days ago. A run that was already seen is never lost or taken back to an older state. */
export function withKnownRuns(known: WorkflowRun[], answer: WorkflowRun[], limit: number): WorkflowRun[] {
  const runs = new Map(known.map((run) => [run.id, run]))
  for (const run of answer) {
    const before = runs.get(run.id)
    if (!before || Date.parse(run.updated_at) >= Date.parse(before.updated_at)) runs.set(run.id, run)
  }
  return [...runs.values()].sort(newestFirst).slice(0, limit)
}

/** Some of the runs of a workflow. */
export interface RunList {
  repo: string
  file: string
  limit: number
  filter?: string
}

const pathOf = ({ repo, file, limit, filter }: RunList) =>
  `/repos/${repo}/actions/workflows/${file}/runs?${filter ? `${filter}&` : ''}per_page=${limit}`

const knownRuns = new Map<string, WorkflowRun[]>()

/** Adds runs to what is known of a list, and gives all of it. */
export function addRuns(list: RunList, answer: WorkflowRun[]): WorkflowRun[] {
  const path = pathOf(list)
  const runs = withKnownRuns(knownRuns.get(path) ?? [], answer, list.limit)
  knownRuns.set(path, runs)
  return runs
}

export async function workflowRuns(list: RunList): Promise<WorkflowRun[]> {
  const path = pathOf(list)
  const { workflow_runs: answer } = await get<{ workflow_runs: WorkflowRun[] }>(path)
  const newest = knownRuns.get(path)?.[0]
  if (newest && !answer.some((run) => run.id === newest.id)) console.warn(`GitHub answered with an old list for ${path}`)
  return addRuns(list, answer)
}

/** Reads the single small file in an Actions artifact, which GitHub always serves as a zip. */
export function firstZipFile(zip: Buffer): string {
  const directory = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  if (directory < 0) throw new Error('Not a zip file')
  const method = zip.readUInt16LE(directory + 10)
  const size = zip.readUInt32LE(directory + 20)
  const header = zip.readUInt32LE(directory + 42)
  const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28)
  const content = zip.subarray(start, start + size)
  return (method === 0 ? content : inflateRawSync(content)).toString('utf8')
}

const documents = new Map<number, unknown>()

/** Reads a small JSON file saved by a workflow run. A saved file never changes, so each one is downloaded once. */
export async function artifactJson<T>(repo: string, id: number): Promise<T> {
  if (!documents.has(id)) {
    const zip = await requestBytes('GitHub', `${API}/repos/${repo}/actions/artifacts/${id}/zip`, { token: await githubToken() })
    documents.set(id, JSON.parse(firstZipFile(zip)))
  }
  return documents.get(id) as T
}

export interface Job {
  id: number
  name: string
  status: string
  conclusion: string | null
  steps?: { name: string; status: string; conclusion: string | null }[]
}

export const jobsOf = async (repo: string, runId: number | string) =>
  (await get<{ jobs: Job[] }>(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)).jobs

const REASON_LENGTH = 220
const EMPTY_REASON = /^Process completed with exit code|^The operation was canceled/i

/** The first thing GitHub noted as an error, on one line and without its markup. */
export function readableReason(messages: string[]): string | null {
  const message = messages.find((text) => text.trim() && !EMPTY_REASON.test(text.trim()))
  if (!message) return null
  const line = message.replace(/`/g, '').replace(/\s+/g, ' ').trim()
  const cut = line.length > REASON_LENGTH ? `${line.slice(0, REASON_LENGTH).replace(/\s\S*$/, '')}…` : line
  return /[.!?…]$/.test(cut) ? cut : `${cut}.`
}

export const checkReason = async (repo: string, checkId: number): Promise<string | null> =>
  readableReason(
    (await get<{ annotation_level: string; message: string }[]>(`/repos/${repo}/check-runs/${checkId}/annotations`))
      .filter((note) => note.annotation_level === 'failure')
      .map((note) => note.message),
  )

const failures = new Map<number, { job: string; reason: string }>()

/** Which part of a finished run failed, and what GitHub noted about it. */
export async function runFailure(repo: string, runId: number): Promise<{ job: string; reason: string } | null> {
  const known = failures.get(runId)
  if (known) return known
  const failed = (await jobsOf(repo, runId)).find((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out')
  if (!failed) return null
  const step = failed.steps?.find((item) => item.conclusion === 'failure')?.name
  const reason = (await checkReason(repo, failed.id)) ?? `It stopped at "${step ?? failed.name}".`
  const failure = { job: failed.name, reason }
  failures.set(runId, failure)
  return failure
}
