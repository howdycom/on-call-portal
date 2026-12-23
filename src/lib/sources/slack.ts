import { request } from '../http.ts'
import { ALERT_CHANNELS, groupAlerts, readAlert, type AlertGroup, type SlackAlert, type SlackHistoryMessage } from '../on-call/alerts.ts'
import type { Thread } from '../on-call/thread.ts'

const DAYS_READ = 7
const PAGE_SIZE = 200
const MAX_PAGES = 5

export const NOT_CONNECTED = 'The portal is not connected to Slack yet.'

interface HistoryAnswer {
  ok: boolean
  error?: string
  messages?: SlackHistoryMessage[]
  response_metadata?: { next_cursor?: string }
}

export function slackProblem(channel: string, error: string | undefined): string {
  if (error === 'not_in_channel' || error === 'channel_not_found') return `The portal is not in ${channel}. Invite it there.`
  if (error === 'missing_scope') return `The Slack app has no permission to read ${channel}.`
  if (error === 'ratelimited') return 'Slack is limiting how often it can be asked. The portal will try again.'
  if (error && ['invalid_auth', 'token_revoked', 'token_expired', 'account_inactive', 'not_authed'].includes(error))
    return 'Slack no longer accepts the token of the portal.'
  return `Slack could not read ${channel}: ${error ?? 'no reason given'}.`
}

export async function readChannel(token: string, id: string, name: string, oldest: number): Promise<SlackHistoryMessage[]> {
  const messages: SlackHistoryMessage[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ channel: id, oldest: String(oldest / 1000), limit: String(PAGE_SIZE) })
    if (cursor) query.set('cursor', cursor)
    const answer = await request<HistoryAnswer>('Slack', `https://slack.com/api/conversations.history?${query}`, { token })
    if (!answer.ok) throw new Error(slackProblem(name, answer.error))
    messages.push(...(answer.messages ?? []))
    cursor = answer.response_metadata?.next_cursor
    if (!cursor) break
  }
  return messages
}

/** The message of an alert and the replies in its thread, as they are now. Nothing of it is kept. */
export async function loadThread({ id }: SlackAlert, token = process.env.ON_CALL_SLACK_TOKEN): Promise<Thread> {
  if (!token) throw new Error(NOT_CONNECTED)
  const [channel, ts] = id.split('-') as [string, string]
  const query = new URLSearchParams({ channel, ts, limit: String(PAGE_SIZE) })
  const answer = await request<HistoryAnswer>('Slack', `https://slack.com/api/conversations.replies?${query}`, { token })
  if (!answer.ok || !answer.messages?.length) throw new Error(slackProblem('this thread', answer.error))
  return answer.messages as Thread
}

/** Slack said that it cannot deliver to that person or channel, so the message did not arrive and another try will not help. */
export class SlackRefusal extends Error {}

/**
 * The errors that say so. With any other one, the message may have arrived (internal_error, fatal_error), it can work later
 * (ratelimited), or it would be the same for everybody (invalid_auth).
 * https://docs.slack.dev/reference/methods/chat.postMessage/#errors
 */
const CANNOT_DELIVER = new Set([
  'channel_not_found',
  'ekm_access_denied',
  'is_archived',
  'messages_tab_disabled',
  'no_permission',
  'not_in_channel',
  'restricted_action',
  'restricted_action_read_only_channel',
])

/** Writes to a channel, or to a person when it gets the ID of one. */
export async function postMessage(token: string, to: string, text: string): Promise<void> {
  const answer = await request<{ ok: boolean; error?: string }>('Slack', 'https://slack.com/api/chat.postMessage', {
    token,
    method: 'POST',
    body: { channel: to, text, unfurl_links: false },
  })
  if (answer.ok) return
  const { error = 'no reason given' } = answer
  throw new (CANNOT_DELIVER.has(error) ? SlackRefusal : Error)(`Slack refused the message: ${error}.`)
}

/** The alerts of the last week. If one channel cannot be read there is no answer, so that nothing is missing in silence. */
export async function loadAlerts(token = process.env.ON_CALL_SLACK_TOKEN): Promise<AlertGroup[]> {
  if (!token) throw new Error(NOT_CONNECTED)
  const oldest = Date.now() - DAYS_READ * 86_400_000
  const channels = await Promise.all(
    ALERT_CHANNELS.map(async (channel) => {
      const messages = await readChannel(token, channel.id, channel.name, oldest)
      return messages.flatMap((message) => readAlert(message, channel) ?? [])
    }),
  )
  return groupAlerts(channels.flat())
}
