import { SETTINGS, SLACK_URL } from '../config.ts'
import { ALERT_CHANNELS, isNoise, readAlert, type SlackChannel, type SlackHistoryMessage } from './alerts.ts'
import { current, personById } from './schedule.ts'
import type { OnCallState, Person, Slot } from './types.ts'

/** People report problems here, maybe with names of clients, so what they say is never kept, shown or copied into a message. */
export const PEOPLE_CHANNELS: SlackChannel[] = SETTINGS.slack.watchedChannels

export const WATCHED_CHANNELS: SlackChannel[] = [...ALERT_CHANNELS, ...PEOPLE_CHANNELS]

/** Something new that who is on call has to know about. Without a title it is only "a new message". */
export interface Notice {
  channel: string
  at: number
  title: string | null
  url: string
}

/** In an alert channel, people who write within this time of each other are having one conversation. */
export const CONVERSATION_MS = 30 * 60_000
const WRITTEN = [undefined, 'thread_broadcast', 'file_share', 'me_message']
const LISTED = 10

/** The new messages of a channel that are worth a direct message to a person, after the last one already handled. */
export function noticesOf(channel: SlackChannel, messages: SlackHistoryMessage[], after: string, person: Person): Notice[] {
  const alerts = ALERT_CHANNELS.find(({ id }) => id === channel.id)
  let lastWritten = -Infinity
  return [...messages]
    .sort((a, b) => a.ts.localeCompare(b.ts))
    .flatMap((message) => {
      const at = Number(message.ts) * 1000
      const byPerson = !message.bot_id && message.user !== 'USLACKBOT' && WRITTEN.includes(message.subtype)
      const goesOn = byPerson && alerts !== undefined && at - lastWritten < CONVERSATION_MS
      if (byPerson) lastWritten = at
      const known = (message.reactions ?? []).some(
        ({ name, users }) => name === 'white_check_mark' || users?.includes(person.slackId ?? ''),
      )
      if (message.ts <= after || goesOn || known || message.user === person.slackId) return []
      if (!byPerson && (!message.bot_id || message.user === 'USLACKBOT')) return []
      const alert = alerts ? readAlert(message, alerts) : null
      if (alert ? alert.recovered : !byPerson && isNoise(message)) return []
      const url = `${SLACK_URL}/archives/${channel.id}/p${message.ts.replace('.', '')}`
      return [{ channel: channel.name, at, title: alert?.title ?? null, url }]
    })
}

export type SlackLink = (url: string, label: string) => string
export const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const slackLink: SlackLink = (url, label) => `<${url}|${escaped(label)}>`
export const plainLink: SlackLink = (_url, label) => label

/** Why a message comes to somebody who does not lead what it says. */
export interface Why {
  /** Who leads it. */
  insteadOf?: string
  /** Slack did not deliver it to that person. If not, the portal does not know their Slack ID. */
  refused?: boolean
}

/** One direct message for everything that arrived together. */
export function noticeText(notices: Notice[], link: SlackLink, { insteadOf, refused }: Why = {}): string {
  const [first, ...others] = [...notices].sort((a, b) => a.at - b.at)
  if (!first) return ''
  const reason = refused ? ', but Slack did not deliver this to them' : ' but has no Slack ID in the on-call portal'
  const why = insteadOf ? [`${insteadOf} is on call${reason}, so this comes to you.`] : []
  if (others.length === 0) {
    const what = first.title ? `New alert in ${first.channel}: ${link(first.url, first.title)}` : ''
    return [
      what || `${link(first.url, 'New message')} in ${first.channel}`,
      'React to it with 👀 if you take it.',
      ...why,
    ].join('\n')
  }
  const all = [first, ...others]
  const lines = all.slice(0, LISTED).map(({ channel, title, url }) => `• ${channel}: ${link(url, title ?? 'New message')}`)
  const rest = all.length > LISTED ? [`And ${all.length - LISTED} more.`] : []
  return [
    `${all.length} new messages in the on-call channels. React with 👀 to the ones you take.`,
    ...lines,
    ...rest,
    ...why,
  ].join('\n')
}

export interface Recipient {
  person: Person
  insteadOf?: string
  /** Who gets it if Slack does not deliver it to that person. */
  backup?: Person
}

/** Who gets the direct messages: who is on call, or the backup when the portal does not know the Slack ID of that person. */
export function recipient(state: OnCallState, now: number, slot: Slot = 'onCall'): Recipient | null {
  const first = personById(state, current(state, slot, now).personId)
  const next = personById(state, current(state, 'backup', now).personId)
  const backup = next?.slackId && next.id !== first?.id ? next : undefined
  if (first?.slackId) return { person: first, backup }
  return backup ? { person: backup, insteadOf: first?.name } : null
}
