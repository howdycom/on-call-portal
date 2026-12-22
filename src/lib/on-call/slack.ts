import { SETTINGS, TIME_ZONE_LABEL } from '../config.ts'
import { postMessage } from '../sources/slack.ts'
import { addDays, dayLabel, HANDOVER_LABEL, mondayOf, personById, segmentsOf, shiftDay, SLOTS, startOf } from './schedule.ts'
import { changeOnCall, readOnCall } from './store.ts'
import type { Day, OnCallState, Person, Slot } from './types.ts'

export interface SlackMessage {
  key: string
  to: { channel: string } | { person: Person }
  at: number
  text: string
}

export const ANNOUNCE_CHANNEL = SETTINGS.slack.announceChannel
const REMINDER_DAYS_BEFORE = 4
const REMINDER_DELAY_MS = 3_600_000
const LATE_LIMIT_MS = 6 * 3_600_000
const SENT_KEPT = 60

export type Mention = (person: Person) => string
export const slackMention: Mention = (person) => (person.slackId ? `<@${person.slackId}>` : person.name)
export const plainMention: Mention = (person) => `@${person.name}`

const DOING: Record<Slot, string> = { onCall: 'on call', backup: 'the on-call backup', releases: 'running the releases' }

/** The person with most of the week, and the days other people take. */
function weekLine(state: OnCallState, slot: Slot, monday: Day) {
  const segments = segmentsOf(state, slot, monday)
  const days = new Map<string | null, number>()
  for (const { personId, from, to } of segments) {
    days.set(personId, (days.get(personId) ?? 0) + (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1)
  }
  const mainId = [...days.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return { main: personById(state, mainId), others: segments.filter((segment) => segment.personId !== mainId) }
}

export function announcement(state: OnCallState, monday: Day, mention: Mention): SlackMessage {
  const lines = SLOTS.map((slot) => ({ slot, ...weekLine(state, slot, monday) }))
  const who = (slot: Slot) => {
    const main = lines.find((line) => line.slot === slot)?.main
    return main ? mention(main) : 'nobody'
  }
  const parts = lines.flatMap(({ slot, others }) =>
    others.map(({ personId, from, to }) => {
      const person = personById(state, personId)
      const when = from === to ? `on ${dayLabel(from)}` : `from ${dayLabel(from)} to ${dayLabel(to)}`
      return `${person ? mention(person) : 'Nobody'} is ${DOING[slot]} ${when}.`
    }),
  )
  const text = `Morning team! This week ${who('onCall')} is on call, with ${who('backup')} as backup, and ${who('releases')} runs the releases.`
  return { key: `week-${monday}`, to: { channel: ANNOUNCE_CHANNEL }, at: startOf(monday), text: [text, ...parts].join('\n') }
}

export function reminders(state: OnCallState, monday: Day, mention: Mention): SlackMessage[] {
  return (['onCall', 'releases'] as const).flatMap((slot) =>
    segmentsOf(state, slot, monday).flatMap(({ personId, from, to }) => {
      const person = personById(state, personId)
      if (!person) return []
      const backup = slot === 'onCall' ? weekLine(state, 'backup', monday).main : null
      const text = [
        `Hi! You are ${DOING[slot]} from ${dayLabel(from)}, ${HANDOVER_LABEL} to ${dayLabel(addDays(to, 1))}, ${HANDOVER_LABEL}, ${TIME_ZONE_LABEL}.`,
        backup ? `Your backup is ${mention(backup)}.` : '',
        'If you cannot, hand it over in the on-call portal.',
      ]
      return [
        {
          key: `reminder-${slot}-${person.id}-${from}`,
          to: { person },
          at: startOf(addDays(monday, -REMINDER_DAYS_BEFORE)) + REMINDER_DELAY_MS,
          text: text.filter(Boolean).join(' '),
        },
      ]
    }),
  )
}

/** What has to go out at a moment. A message more than six hours late is dropped, because it would only confuse. */
export function dueMessages(state: OnCallState, now: number): SlackMessage[] {
  if (!state.confirmed) return []
  const monday = mondayOf(shiftDay(now))
  return [announcement(state, monday, slackMention), ...reminders(state, addDays(monday, 7), slackMention)].filter(
    (message) => message.at <= now && now - message.at < LATE_LIMIT_MS && !state.sent.includes(message.key),
  )
}

export interface SlackSettings {
  token: string
  channel: string
}

/** Off unless this computer has both values. Nothing in the portal sets them. */
export function slackSettings(env: Record<string, string | undefined> = process.env): SlackSettings | null {
  const { ON_CALL_SLACK_TOKEN: token, ON_CALL_SLACK_CHANNEL: channel } = env
  return token && channel ? { token, channel } : null
}

const mark = (change: (sent: string[]) => string[]) =>
  changeOnCall(null, (state) => ({ ...state, sent: change(state.sent).slice(-SENT_KEPT) }))

/** Marks each message before sending it, so two runs at once cannot repeat it, and unmarks it when Slack refuses it. */
export async function sendDueMessages(settings: SlackSettings, now: number): Promise<void> {
  for (const message of dueMessages(await readOnCall(), now)) {
    const channel = 'person' in message.to ? message.to.person.slackId : settings.channel
    if (!channel) continue
    await mark((sent) => [...sent, message.key])
    try {
      await postMessage(settings.token, channel, message.text)
    } catch (error) {
      console.error(`Could not send ${message.key}`, error)
      await mark((sent) => sent.filter((key) => key !== message.key))
    }
  }
}
