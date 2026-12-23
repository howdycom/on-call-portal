import { PRODUCTS } from '../config.ts'
import { pageAddress } from '../hosted.ts'
import { loadOverview } from '../overview.ts'
import { postMessage, readChannel, SlackRefusal } from '../sources/slack.ts'
import { unreadReason } from '../status.ts'
import type { Finding, FindingKind, ProductId, Snapshot } from '../types.ts'
import { compare, deliveries, foundText } from './found.ts'
import {
  CONVERSATION_MS,
  noticesOf,
  noticeText,
  recipient,
  slackLink,
  WATCHED_CHANNELS,
  type Recipient,
  type Why,
} from './notices.ts'
import { changeOnCall, readOnCall } from './store.ts'
import type { FoundProblem, OnCallState } from './types.ts'

/** On as soon as the portal is connected to Slack. ON_CALL_SLACK_DM=off is the way to stop it. */
export function directMessageToken(env: Record<string, string | undefined> = process.env): string | null {
  return env.ON_CALL_SLACK_DM === 'off' ? null : env.ON_CALL_SLACK_TOKEN || null
}

/** Off until ON_CALL_SLACK_DM_FINDINGS=on: what the portal finds by itself stays in the portal, and only messages in Slack are told. */
export const tellsFindings = (env: Record<string, string | undefined> = process.env): boolean =>
  env.ON_CALL_SLACK_DM_FINDINGS === 'on'

const NO_RECIPIENT = 'The portal does not know the Slack ID of who is on call or of the backup.'

export interface Job {
  busy: boolean
  problem: string | null
}
interface Jobs {
  messages: Job
  findings: Job
  /** What Slack said about each Slack ID whose last message went to the backup. */
  refused: Map<string, string>
}
const shared = globalThis as { __onCallNotify?: Jobs }
const jobs = () =>
  (shared.__onCallNotify ??= {
    messages: { busy: false, problem: null },
    findings: { busy: false, problem: null },
    refused: new Map(),
  })

/** Why the last try did not work, to say it in the portal instead of failing where nobody looks. */
export const notifyProblem = (): string | null => jobs().messages.problem ?? jobs().findings.problem

/** Why the messages of who is on call go to the backup. It stays until Slack delivers one to that person. */
export function sentToBackup(state: OnCallState, now: number): string | null {
  const to = recipient(state, now)
  if (!to?.backup) return null
  const refusal = jobs().refused.get(to.person.slackId as string)
  return refusal ? `The messages for ${to.person.name} go to ${to.backup.name}. ${refusal}` : null
}

/**
 * Sends a direct message, to the backup when Slack says that it cannot deliver it to the first person. With any other failure
 * it may have arrived, so nobody else gets it and the next round tries again.
 */
async function tell(token: string, { person, insteadOf, backup }: Recipient, textFor: (why: Why) => string): Promise<void> {
  const { refused } = jobs()
  const slackId = person.slackId as string
  try {
    await postMessage(token, slackId, textFor({ insteadOf }))
    refused.delete(slackId)
  } catch (error) {
    if (!(error instanceof SlackRefusal) || !backup) throw error
    await postMessage(token, backup.slackId as string, textFor({ insteadOf: person.name, refused: true })).catch(() => {
      throw error
    })
    refused.set(slackId, error.message)
    console.error('A message for who is on call went to the backup', error)
  }
}

/**
 * Tells who is on call about what is new in each channel since the last time. A channel is marked as read only after the
 * message went out, so a failure is tried again, and the first time it only takes note of where each channel is.
 */
export async function notifyOnCall(token: string, now: number): Promise<void> {
  const state = await readOnCall()
  if (!state.confirmed) return
  const to = recipient(state, now)
  if (!to) throw new Error(NO_RECIPIENT)
  const reads = await Promise.allSettled(
    WATCHED_CHANNELS.map(async (channel) => {
      const after = state.seen[channel.id]
      if (!after) return { id: channel.id, newest: (now / 1000).toFixed(6), notices: [] }
      const messages = await readChannel(token, channel.id, channel.name, Number(after) * 1000 - CONVERSATION_MS)
      const newest = messages.reduce((latest, { ts }) => (ts > latest ? ts : latest), after)
      return { id: channel.id, newest, notices: noticesOf(channel, messages, after, to.person) }
    }),
  )
  const read = reads.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const notices = read.flatMap((channel) => channel.notices)
  if (notices.length > 0) await tell(token, to, (why) => noticeText(notices, slackLink, why))
  const moved = read.filter(({ id, newest }) => newest !== state.seen[id])
  if (moved.length > 0) {
    const seen = Object.fromEntries(moved.map(({ id, newest }) => [id, newest]))
    await changeOnCall(null, (latest) => ({ ...latest, seen: { ...latest.seen, ...seen } }))
  }
  const failed = reads.find((result) => result.status === 'rejected')
  if (failed) throw failed.reason
}

type Result = Awaited<ReturnType<typeof loadOverview>>['results'][number]

/** What the portal reads to find each kind of problem. The first one is the part that has the problem. */
function sourcesOf({ health, releases, stage, queue }: Result, kind: FindingKind): Snapshot<unknown>[] {
  const sources: Record<FindingKind, Snapshot<unknown>[]> = {
    site: [health.endpoints],
    service: [health.services],
    errors: [health.services],
    task: [health.tasks],
    database: [health.databases],
    release: [releases],
    stage: [stage],
    // Without the release, nobody knows if the queue stopped on purpose.
    queue: queue ? [queue, releases, stage] : [],
  }
  return sources[kind]
}

/**
 * Tells whoever leads each problem about the ones the portal finds by itself, because not everything has an alert in Slack.
 * One counts as told only after its message went out, so a failure is tried again.
 */
export async function notifyFindings(token: string, now: number): Promise<void> {
  const state = await readOnCall()
  if (!state.confirmed) return
  const { open, results, slack } = await loadOverview(PRODUCTS)
  const resultOf = (id: ProductId) => results.find(({ product }) => product.id === id)
  /** Whether what this problem comes from could not be read now, so nobody knows if it is over. */
  const unread = ({ product, kind }: FoundProblem) => {
    const result = resultOf(product)
    if (!result) return false
    return kind ? sourcesOf(result, kind).some(unreadReason) : result.gaps.length > 0
  }
  /** When the part of production that this problem comes from was last read. */
  const checkedAt = ({ product, kind }: Finding) => (sourcesOf(resultOf(product) as Result, kind)[0] as Snapshot<unknown>).at
  const { found, news } = compare(state.found, open, checkedAt, unread, slack.state === 'ok' ? slack.data : [], now)
  const { all, nobody } = deliveries(state, news, now)
  const failures: unknown[] = nobody.length > 0 ? [new Error(NO_RECIPIENT)] : []
  const untold = [...nobody]
  for (const { findings, ...to } of all) {
    try {
      await tell(token, to, (why) => foundText({ findings, ...why }, slackLink, pageAddress))
    } catch (error) {
      failures.push(error)
      untold.push(...findings)
    }
  }
  for (const { id } of untold) {
    found[id] = { ...(found[id] as FoundProblem), told: state.found[id]?.told ?? null }
  }
  if (JSON.stringify(found) !== JSON.stringify(state.found)) await changeOnCall(null, (latest) => ({ ...latest, found }))
  if (failures.length > 0) throw failures[0]
}

/** Skipped while the one before is still running, so nothing is said twice. */
export async function runJob(job: Job, about: string, work: () => Promise<void>): Promise<void> {
  if (job.busy) return
  job.busy = true
  try {
    await work()
    job.problem = null
  } catch (error) {
    job.problem = error instanceof Error ? error.message : 'Slack did not answer.'
    console.error(`Could not tell who is on call about ${about}`, error)
  } finally {
    job.busy = false
  }
}

/** One round of both. They do not wait for each other, so a slow check of production never holds back a new alert. */
export async function notifyRound(token: string): Promise<void> {
  const { messages, findings } = jobs()
  await Promise.all([
    runJob(messages, 'new messages', () => notifyOnCall(token, Date.now())),
    tellsFindings() && runJob(findings, 'what the portal found', () => notifyFindings(token, Date.now())),
  ])
}
