import { SETTINGS, TIME_ZONE } from '../config.ts'
import { readChannel } from '../sources/slack.ts'
import { startCall, twilioAccess, type TwilioAccess } from '../sources/twilio.ts'
import { isAfterHours } from '../zone.ts'
import { ALERT_CHANNELS, groupAlerts, readAlert, ruleOf, type AlertGroup, type SlackAlert } from './alerts.ts'
import { RuleError } from './changes.ts'
import { runJob, type Job } from './notify.ts'
import { current, personById } from './schedule.ts'
import { changeOnCall, readOnCall } from './store.ts'
import type { CallRound, OnCallState, Person, PhoneView, Slot } from './types.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** How far back it looks for what already happened with an alert. */
const READ_MS = 6 * HOUR
/** An older alert does not start the calls, as when the portal was down or the calls were just turned on. */
const FRESH_MS = HOUR
/** The same problem can arrive in two channels at once, so what closes one of them closes the other. */
const TOGETHER_MS = 10 * MINUTE
/** Who each call is for, until somebody takes the alert. */
export const CALL_ORDER: Slot[] = ['onCall', 'onCall', 'backup']
export const CALL_EVERY_MINUTES = 5
/** The rounds are a minute apart, more or less, so one that comes a little early is on time. */
const GAP_MS = CALL_EVERY_MINUTES * MINUTE - MINUTE / 2

export type CallRules = NonNullable<(typeof SETTINGS)['onCall']['calls']>
export const CALL_RULES: CallRules | null = SETTINGS.onCall.calls

interface CallAccess {
  rules: CallRules
  token: string
  twilio: TwilioAccess
}

/** Off until ON_CALL_CALLS=on, and only with something to call about, Slack to read it from and Twilio to call. */
export function callAccess(env: Record<string, string | undefined> = process.env, rules = CALL_RULES): CallAccess | null {
  const twilio = twilioAccess(env)
  const token = env.ON_CALL_SLACK_TOKEN
  return rules && twilio && token && env.ON_CALL_CALLS === 'on' ? { rules, token, twilio } : null
}

const phoneOf = (state: OnCallState, slot: Slot, now: number) => state.phones[current(state, slot, now).personId ?? '']

const NO_PHONE = 'Neither who is on call nor the backup has a phone in the portal.'

/** Who should get the calls now and has no phone here. */
export const withoutPhone = (state: OnCallState, now: number): Person[] =>
  [...new Set(CALL_ORDER)].flatMap((slot) => {
    const person = personById(state, current(state, slot, now).personId)
    return person && !state.phones[person.id] ? [person] : []
  })

/** What the pages can show of each phone. The whole number never leaves the server. */
export const phoneViews = (state: OnCallState): Record<string, PhoneView> =>
  Object.fromEntries(
    Object.entries(state.phones).map(([id, { number, timeZone }]) => [id, { ends: number.slice(-2), timeZone }]),
  )

/**
 * 👀 or ✅ from anybody means that somebody has it. A 👀 also counts for what comes back within the hour, and a ✅ only for what
 * arrived together, so an old reaction never silences a new problem.
 */
function isTaken({ latest, earlier }: AlertGroup): boolean {
  let open = true
  return [latest, ...earlier].some((alert: SlackAlert) => {
    if (alert.recovered || alert.warning) open = false
    const before = latest.at - alert.at
    return (alert.eyes.length > 0 && (open || before < HOUR)) || (alert.checks.length > 0 && before < TOGETHER_MS)
  })
}

interface Read {
  groups: AlertGroup[]
  /** Why one of the channels could not be read. */
  failure: Error | null
}

/** With one channel that cannot be read, the others still count: here silence is worse than one call too many. */
async function readAlerts(token: string, now: number): Promise<Read> {
  const reads = await Promise.allSettled(
    ALERT_CHANNELS.map(async (channel) => {
      const messages = await readChannel(token, channel.id, channel.name, now - READ_MS)
      return messages.flatMap((message) => readAlert(message, channel) ?? [])
    }),
  )
  return {
    groups: groupAlerts(reads.flatMap((read) => (read.status === 'fulfilled' ? read.value : []))),
    failure: (reads.find((read) => read.status === 'rejected')?.reason as Error | undefined) ?? null,
  }
}

/** The calls as they have to be now. One that is due is counted before it is made, so it is never made twice. */
export function nextRound(state: OnCallState, { groups, failure }: Read, now: number, rules: CallRules): CallRound | null {
  const zone = phoneOf(state, 'onCall', now)?.timeZone ?? TIME_ZONE
  const waiting = new Map(
    groups
      .filter(({ key, latest }) => rules.alerts.some(({ alert }) => alert === ruleOf(key)) && !latest.recovered && !latest.warning)
      .filter((group) => !isTaken(group))
      .map(({ key, latest }) => [key, latest.at]),
  )
  const unknown = (key: string) => failure !== null && !groups.some((group) => group.key === key || ruleOf(group.key) === key)
  // What was saved before each app had its own key has only the monitor, and goes on with every app of it that is waiting.
  const keysOf = (key: string) => {
    const apps = [...waiting.keys()].filter((one) => ruleOf(one) === key)
    return apps.length > 0 ? apps : [key]
  }
  const round = state.calls
  const going = (round?.alerts ?? []).flatMap(keysOf).filter((key) => waiting.has(key) || unknown(key))
  // One from the end of the day that is still waiting when the day ends counts too.
  const starting = [...waiting]
    .filter(([, at]) => now - at < FRESH_MS && [at, now].some((moment) => isAfterHours(moment, zone, rules)))
    .map(([key]) => key)
  const alerts = [...new Set([...going, ...starting])]
  if (alerts.length === 0) return null
  const over = round !== null && round.made >= CALL_ORDER.length
  const goesOn = round !== null && going.length > 0 && !(over && alerts.length > going.length)
  const { made, at } = goesOn ? round : { made: 0, at: 0 }
  const due = made < CALL_ORDER.length && now - at >= GAP_MS
  return due ? { alerts, made: made + 1, at: now } : { alerts, made, at }
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/** Only what the configuration says is read aloud, never the text of an alert. */
export function wordsAbout(alerts: string[], { alerts: known }: CallRules): string {
  const waiting = new Set(alerts.map(ruleOf))
  return [
    `This is the on-call portal of ${SETTINGS.company}.`,
    ...known.filter(({ alert }) => waiting.has(alert)).map(({ says }) => sentence(says)),
    'Nobody has taken it yet. React to it with eyes in Slack, and the calls will stop.',
  ].join(' ')
}

/** Calls whoever is next. Without a phone, or if that call cannot be made, it goes at once to the other one. */
async function call(state: OnCallState, round: CallRound, { rules, twilio }: CallAccess, now: number): Promise<Error | null> {
  const slots = new Set([CALL_ORDER[round.made - 1] as Slot, ...CALL_ORDER])
  const phones = [...slots].flatMap((slot) => phoneOf(state, slot, now) ?? [])
  let failure = phones.length > 0 ? null : new Error(NO_PHONE)
  for (const { number } of phones) {
    try {
      await startCall(twilio, number, wordsAbout(round.alerts, rules))
      return failure
    } catch (error) {
      failure ??= error as Error
    }
  }
  // Nobody was called, so this one does not count and the next minute tries again.
  await changeOnCall(null, (latest) => ({ ...latest, calls: { ...round, made: round.made - 1, at: 0 } }))
  return failure
}

/** Calls about the urgent alerts that arrived after hours and nobody has taken. */
async function callAbout(access: CallAccess, now: number): Promise<void> {
  const state = await readOnCall()
  if (!state.confirmed) return
  const read = await readAlerts(access.token, now)
  let failure = read.failure
  if (JSON.stringify(nextRound(state, read, now, access.rules)) !== JSON.stringify(state.calls)) {
    const saved = await changeOnCall(null, (latest) => ({ ...latest, calls: nextRound(latest, read, now, access.rules) }))
    if (saved.calls?.at === now) failure = (await call(saved, saved.calls, access, now)) ?? failure
  }
  if (failure) throw failure
}

const shared = globalThis as { __onCallCalls?: Job }
const job = () => (shared.__onCallCalls ??= { busy: false, problem: null })

/** Why the last try did not work, to say it in the portal. */
export const callProblem = (): string | null => job().problem

export const callRound = (access: CallAccess): Promise<void> =>
  runJob(job(), 'an urgent alert by phone', () => callAbout(access, Date.now()))

const tried = new Map<string, number>()
const TRIAL = 'This is a test of the on-call portal. When something urgent happens after hours, the call sounds like this.'

/** Calls people at their own number when they ask, to know that it works before it matters. */
export async function callToTry(state: OnCallState, person: Person, now: number): Promise<void> {
  const twilio = twilioAccess()
  if (!twilio) throw new RuleError('The portal is not connected to Twilio yet.')
  const phone = state.phones[person.id]
  if (!phone) throw new RuleError('Save your phone first.')
  if (now - (tried.get(person.id) ?? 0) < MINUTE) throw new RuleError('Wait a minute before the next call.')
  tried.set(person.id, now)
  try {
    await startCall(twilio, phone.number, TRIAL)
  } catch (error) {
    console.error('Could not make a call to try it', error)
    throw new RuleError((error as Error).message)
  }
}

const twoDigits = (hour: number) => `${String(hour).padStart(2, '0')}:00`
export const callHours = ({ from, to }: CallRules): string => `${twoDigits(from)} to ${twoDigits(to)} and at weekends`
