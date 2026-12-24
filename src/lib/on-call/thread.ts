import { PRODUCTS } from '../config.ts'
import { formatDayClock } from '../format.ts'
import { decode, LONG_ID, ROUTE, textOf, withoutIds, type SlackHistoryMessage } from './alerts.ts'

/** An alert as Slack has it, followed by the replies of its thread. */
export type Thread = [SlackHistoryMessage, ...SlackHistoryMessage[]]

type NameOf = (slackId: string) => string | null

/** Long threads and long messages are cut. The last replies are the ones that say how it ended. */
export const MAX_REPLIES = 30
export const MAX_LENGTH = 2000

const SOMEBODY = 'somebody outside the on-call team'
const REPOSITORIES = PRODUCTS.map(({ repo }) => `https://github.com/${repo}/`)
const ALERT = /^https:\/\/(?:(?:[\w-]+\.)*sentry\.io\/issues|(?:[\w-]+\.)+datadoghq\.com\/monitors)\/[\w-]+\/?$/

/** Only our repositories, and the alert in its own tool. The address of anything else can say which client it is about. */
function linkOf(address: string): string | null {
  const url = URL.parse(address)
  if (!url) return null
  const link = `${url.origin}${url.pathname}`
  if (ALERT.test(link)) return link
  return REPOSITORIES.some((repository) => link.startsWith(repository)) ? `${link}${url.hash}` : null
}

/** What Slack writes between < and >: links, people, channels and groups. */
const SPECIAL = /<([^<>|]+)(?:\|([^<>]*))?>/g
/** A label that is only the address again. */
const ADDRESS = /^\S*\.\S+\/\S*$/
const PRIVATE = new RegExp(`(https?://[^\\s<>|()"\`]*)|[\\w.+-]+@[\\w-]+\\.[\\w.-]+|${LONG_ID.source}|(${ROUTE.source})`, 'gi')

/** A message as somebody would read it, without emails, phones, ids or addresses that are not ours. */
function readable(text: string, nameOf: NameOf, links: Set<string>): string {
  const plain = decode(
    text.replace(SPECIAL, (_whole, target: string, label = '') => {
      if (target.startsWith('@')) return nameOf(target.slice(1)) ?? SOMEBODY
      if (target.startsWith('tel:')) return '…'
      return /^https?:/.test(target) ? `${ADDRESS.test(label) ? '' : label} ${target} ` : label
    }),
  )
    .replace(PRIVATE, (_whole, address?: string, route?: string) => {
      if (route) return withoutIds(route)
      const link = address ? linkOf(address) : null
      if (link) links.add(link)
      return link ?? '…'
    })
    .replace(/[ \t]+/g, ' ')
    .trim()
  return plain.length > MAX_LENGTH ? `${plain.slice(0, MAX_LENGTH)}…` : plain
}

/** What an alert says and what the team wrote about it. The links go apart too, so that an answer can open them. */
export function readThread([alert, ...replies]: Thread, nameOf: NameOf) {
  const links = new Set<string>()
  const latest = replies.slice(-MAX_REPLIES)
  return {
    message: readable(textOf(alert), nameOf, links),
    replies: latest.map((reply) => ({
      who: nameOf(reply.user ?? '') ?? reply.username ?? reply.bot_profile?.name ?? SOMEBODY,
      at: formatDayClock(Number(reply.ts) * 1000),
      text: readable(reply.text || textOf(reply), nameOf, links) || 'Only a file or an image',
    })),
    repliesLeftOut: Math.max(0, (alert.reply_count ?? 0) - latest.length),
    links: [...links],
  }
}
