import { createHash } from 'node:crypto'
import { PRODUCTS, SETTINGS, SLACK_URL } from '../config.ts'
import type { Finding, ProductId } from '../types.ts'
import { current, personById } from './schedule.ts'
import type { OnCallState, Slot } from './types.ts'

/** The part of a Slack message that the portal reads. Its blocks and attachments come in too many shapes to type them. */
export interface SlackHistoryMessage {
  ts: string
  user?: string
  subtype?: string
  thread_ts?: string
  bot_id?: string
  username?: string
  bot_profile?: { name?: string }
  text?: string
  blocks?: unknown
  attachments?: unknown
  reply_count?: number
  reactions?: { name: string; users?: string[]; count: number }[]
}

export interface SlackChannel {
  id: string
  name: string
}

export interface AlertChannel extends SlackChannel {
  product: ProductId
}

/** The channels where alerts arrive. */
export const ALERT_CHANNELS: AlertChannel[] = SETTINGS.slack.alertChannels

/** Where to say something about a product that has no alert to react to. The last channel of a product is the least urgent one. */
export function channelFor(product: ProductId): { name: string; url: string | null } {
  const channel = ALERT_CHANNELS.findLast((item) => item.product === product)
  return channel
    ? { name: channel.name, url: `${SLACK_URL}/archives/${channel.id}` }
    : { name: SETTINGS.slack.announceChannel, url: null }
}

export interface SlackAlert {
  id: string
  /** The same for every message about one problem. */
  key: string
  product: ProductId
  source: string
  title: string
  at: number
  url: string
  recovered: boolean
  /** Something to look at that did not reach the level of an alert. */
  warning: boolean
  replies: number
  /** Slack ids of who reacted. An empty one is a person that Slack counted but did not name. */
  eyes: string[]
  checks: string[]
  /** Technical names, and the addresses of ours, in the message, to match it with what the portal finds. */
  names: string[]
  hosts: string[]
}

export interface AlertGroup {
  key: string
  latest: SlackAlert
  earlier: SlackAlert[]
  times: number
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** Every text of a message, whatever block or attachment it is in, with its links as <address|label>. */
function textsOf(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(textsOf)
  if (!isRecord(node) || node.type === 'actions' || node.type === 'button') return []
  const { title, title_link: titleLink, url, text } = node
  if (node.type === 'link' && isText(url)) return [`<${url}|${isText(text) ? text : url}>`]
  const own = isText(title) ? [isText(titleLink) ? `<${titleLink}|${title}>` : title] : []
  const plain = [node.pretext, text, node.value].flatMap((value) => (isText(value) ? [value] : textsOf(value)))
  return [...own, ...plain, ...['blocks', 'elements', 'fields', 'attachments'].flatMap((key) => textsOf(node[key]))]
}

export const decode = (text: string) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

const SENTRY = /<https:\/\/[^|>\s]*sentry\.io\/issues\/(\d+)[^|>]*\|\*?([^>]*?)\*?>/
const MONITOR = /<https:\/\/[^|>\s]*datadoghq\.com\/monitors\/(\d+)[^|>]*\|([^>]*)>/
const UPTIME = /Incident (started|resolved) on ([^*\n]+)/
const CODE = /```([\s\S]*?)```/
const GOOD_NEWS = /^\s*:(white_check_mark|large_green_circle|tada|rocket):/
const TITLE_LENGTH = 90
const OUR_HOSTS = new Set(PRODUCTS.flatMap(({ endpoints }) => endpoints.map(({ url }) => new URL(url).host)))

/** The long ids of clients and people, as Salesforce and most databases write them. */
export const LONG_ID = /\b(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|(?=\w*\d)[A-Za-z0-9]{15,18})\b/gi
/** A route inside a text. The “24/7” of a sentence is not one. */
export const ROUTE = /(?<!\w)\/\S+/g

/**
 * Where something happens, without who it happened to: a piece of the route with a number is an id, except a version such as
 * “v2”, and the “POST%20” that Sentry writes in some.
 */
export const withoutIds = (route: string) =>
  route.replace(/[?#][^\s=]*=\S*/g, '').replace(/(?<=\/)(?!(?:v\d+|[A-Z]+%20)(?![\w.%-]))[^\s/]*\d[^\s/]*/g, '…')

/** Clients and people can be inside the text of an error, and nobody needs them to know who is on it. */
const withoutPrivate = (text: string) =>
  text
    .replace(/<(?:mailto:|https?:)[^>]*>|https?:\/\/\S+|[\w.+-]+@[\w-]+\.[\w.-]+/g, '…')
    .replace(/"[^"]*"|“[^”]*”/g, '…')
    .replace(LONG_ID, '…')
    .replace(ROUTE, withoutIds)

export const lineOf = (text: string) =>
  withoutPrivate(decode(text))
    .replace(/:[a-z0-9_+-]+:/g, '')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** The first sentence, because the rest of an error is often about one client. */
export function shortTitle(text: string): string {
  const line = lineOf(text).replace(/^(Problem|Error): (?=\S)/, '')
  const sentence = (line.split(/(?<=[a-z)…])[.:] /)[0] as string).replace(/[.:]$/, '')
  return sentence.length > TITLE_LENGTH ? `${sentence.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : sentence
}

/**
 * One monitor of Datadog can watch several apps, and each one fails and recovers by itself. Datadog says which one in the
 * title, with the same words when it recovers. It goes as a hash because the whole title can have what the page leaves out.
 */
const monitorKey = (id: string, title: string) =>
  `datadog-${id}-${createHash('sha256').update(title).digest('hex').slice(0, 12)}`

/** What the configuration calls the alert of a key. For Datadog it is the monitor, with everything that it watches. */
export const ruleOf = (key: string): string => key.match(/^datadog-\d+/)?.[0] ?? key

/** The name of a monitor without what is in brackets at the beginning. Never cut, because which app it is can be at the end. */
export const monitorTitle = (name: string) => lineOf(name.replace(/^(?:\s*\[[^\]]*\])+\s*/, ''))

function describe(text: string, sender: string): Pick<SlackAlert, 'key' | 'source' | 'title' | 'recovered' | 'warning'> | null {
  const sentry = text.match(SENTRY)
  if (sentry) {
    const [, issue = '', name = ''] = sentry
    const message = text.match(CODE)?.[1]?.trim()
    return { key: `sentry-${issue}`, source: 'Sentry', title: shortTitle(message || name), recovered: false, warning: false }
  }
  const monitor = text.match(MONITOR)
  if (monitor) {
    const [, id = '', name = ''] = monitor
    if (name.includes('[TEST]')) return null
    const [, state = '', title = name] = name.match(/^((?:Re-)?[A-Z][a-z]+(?: [a-z]+)?): (.*)$/) ?? []
    return {
      key: monitorKey(id, title),
      source: 'Datadog',
      title: monitorTitle(title),
      recovered: state === 'Recovered',
      warning: /^(?:Re-)?Warn/.test(state),
    }
  }
  const uptime = text.match(UPTIME)
  if (uptime) {
    const site = (uptime[2] as string).trim()
    const recovered = uptime[1] === 'resolved'
    return { key: `uptime-${site}`, source: 'UptimeRobot', title: `${site} is down`, recovered, warning: false }
  }
  if (!/deploy/i.test(sender) || GOOD_NEWS.test(text)) return null
  const title = shortTitle(text.split('\n').find((line) => line.trim() !== '') ?? '')
  return title ? { key: `other-${title}`, source: sender, title, recovered: false, warning: false } : null
}

export const textOf = (message: SlackHistoryMessage) => [...new Set(textsOf(message))].join('\n')

/** Tests of an alert and good news, which nobody has to look at. */
export function isNoise(message: SlackHistoryMessage): boolean {
  const text = textOf(message)
  return text.includes('[TEST]') || GOOD_NEWS.test(text)
}

const whoReacted = (message: SlackHistoryMessage, ...names: string[]): string[] => [
  ...new Set(
    (message.reactions ?? [])
      .filter((reaction) => names.includes(reaction.name))
      .flatMap(({ users = [], count }) => (count > users.length ? [...users, ''] : users)),
  ),
]

/** Reads one message of an alert channel. Null when it is not an alert, as when somebody writes in the channel. */
export function readAlert(message: SlackHistoryMessage, channel: AlertChannel): SlackAlert | null {
  if (!message.bot_id || (message.thread_ts && message.thread_ts !== message.ts)) return null
  const text = textOf(message)
  const about = describe(text, message.username ?? message.bot_profile?.name ?? '')
  if (!about) return null
  const plain = decode(text)
  return {
    ...about,
    id: `${channel.id}-${message.ts}`,
    product: channel.product,
    at: Number(message.ts) * 1000,
    url: `${SLACK_URL}/archives/${channel.id}/p${message.ts.replace('.', '')}`,
    replies: message.reply_count ?? 0,
    eyes: whoReacted(message, 'eyes'),
    checks: whoReacted(message, 'white_check_mark', 'heavy_check_mark'),
    names: [...new Set(plain.match(/\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g) ?? [])],
    hosts: [...new Set([...plain.matchAll(/https?:\/\/([a-z0-9.-]+)/g)].map((found) => found[1] as string))].filter((host) =>
      OUR_HOSTS.has(host),
    ),
  }
}

/** One entry for each problem, with the newest first. */
export function groupAlerts(alerts: SlackAlert[]): AlertGroup[] {
  const groups = new Map<string, SlackAlert[]>()
  for (const alert of [...alerts].sort((a, b) => b.at - a.at)) groups.set(alert.key, [...(groups.get(alert.key) ?? []), alert])
  return [...groups.entries()].map(([key, all]) => {
    const [latest, ...earlier] = all as [SlackAlert, ...SlackAlert[]]
    return { key, latest, earlier, times: all.filter((alert) => !alert.recovered).length }
  })
}

/** Whether somebody took an alert: the person responsible, somebody else, nobody yet, or it is already closed. */
export interface Care {
  state: 'onIt' | 'other' | 'waiting' | 'done'
  who: string | null
}

const WAITING: Care = { state: 'waiting', who: null }

function careOfOne(alert: SlackAlert, state: OnCallState, slot: Slot, now: number): Care {
  const nameOf = (slackId: string | undefined) =>
    slackId ? (state.people.find((person) => person.slackId === slackId)?.name ?? null) : null
  if (alert.checks.length > 0) return { state: 'done', who: nameOf(alert.checks[0]) }
  const responsible = [alert.at, now].flatMap((moment) => personById(state, current(state, slot, moment).personId)?.slackId ?? [])
  const lead = alert.eyes.find((slackId) => responsible.includes(slackId))
  if (lead) return { state: 'onIt', who: nameOf(lead) }
  if (alert.eyes.length === 0) return WAITING
  return { state: 'other', who: alert.eyes.flatMap((slackId) => nameOf(slackId) ?? [])[0] ?? null }
}

/**
 * 👀 from who was responsible when the alert arrived, or from who is now, means that person is on it, and ✅ from anybody
 * that it is closed. When the same alert repeats, a 👀 on an earlier message still counts, unless that one was closed.
 */
export function careOf(group: AlertGroup, state: OnCallState, slot: Slot, now: number): Care {
  for (const [index, alert] of [group.latest, ...group.earlier].entries()) {
    const care = careOfOne(alert, state, slot, now)
    if (care.state === 'done' && index > 0) return WAITING
    if (care.state !== 'waiting') return care
  }
  return WAITING
}

/** The Slack alert about something the portal found, if one arrived. */
export function alertAbout({ kind, part, url }: Finding, groups: AlertGroup[]): AlertGroup | null {
  const host = kind === 'site' && url ? new URL(url).host : null
  const matches = ({ latest }: AlertGroup) =>
    host ? latest.hosts.includes(host) : part ? latest.names.some((name) => name === part || name.startsWith(`${part}-`)) : false
  return groups.find((group) => !group.latest.recovered && matches(group)) ?? null
}

/** How long an alert that nobody closed stays on the pages. */
export const LISTED_DAYS = 3
const ORDER: Record<Care['state'], number> = { waiting: 0, other: 1, onIt: 2, done: 3 }

/** The alerts of the last days that are not about something the portal already shows, with the ones nobody took first. */
export function openAlerts(groups: AlertGroup[], findings: Finding[], state: OnCallState, now: number) {
  const shown = new Set(findings.map((finding) => alertAbout(finding, groups)?.key))
  const recent = groups
    .filter(({ key, latest }) => !latest.recovered && !shown.has(key) && now - latest.at < LISTED_DAYS * 86_400_000)
    .map((group) => ({ group, care: careOf(group, state, 'onCall', now) }))
    .sort((a, b) => ORDER[a.care.state] - ORDER[b.care.state])
  return { open: recent.filter(({ care }) => care.state !== 'done'), done: recent.filter(({ care }) => care.state === 'done') }
}
