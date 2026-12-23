import { productOf } from '../config.ts'
import type { Finding } from '../types.ts'
import { alertAbout, type AlertGroup } from './alerts.ts'
import { caseFor, leadOf } from './guide.ts'
import { escaped, recipient, type Recipient, type SlackLink, type Why } from './notices.ts'
import type { FoundProblem, OnCallState } from './types.ts'

const MINUTE = 60_000
/** Something serious is told when it is this old and a second check found it too. */
export const SURE_MS = 1.5 * MINUTE
/** The rest often goes away by itself, so it is told only when it stays. */
export const LASTING_MS = 60 * MINUTE
/** A problem that comes back within this time is still the same one. */
export const SAME_MS = 60 * MINUTE
/** An alert in Slack is about the same problem when it arrived at most this long before the portal found it. */
export const ALERT_BEFORE_MS = 30 * MINUTE
const LISTED = 10

/**
 * What is new among the problems that the portal finds by itself, and what it has to remember of them. A problem stays while
 * what it comes from could not be read, because not seeing it does not mean that it is over.
 */
export function compare(
  before: Record<string, FoundProblem>,
  open: Finding[],
  checkedAt: (finding: Finding) => number,
  unread: (known: FoundProblem) => boolean,
  alerts: AlertGroup[],
  now: number,
): { found: Record<string, FoundProblem>; news: Finding[] } {
  const found = { ...before }
  const news: Finding[] = []
  for (const finding of open) {
    const { id, kind, product, severity } = finding
    if (severity === 'recovered') continue
    const known = before[id]
    const since = known?.since ?? now
    const firstCheck = known?.checkedAt ?? checkedAt(finding)
    const again = checkedAt(finding) > firstCheck
    let told = known?.told ?? null
    const worse = told === null || (told === 'warning' && severity === 'critical')
    if (worse && again && now - since >= (severity === 'critical' ? SURE_MS : LASTING_MS)) {
      told = severity
      const recent = alerts.filter(({ latest }) => latest.at >= since - ALERT_BEFORE_MS)
      if (!alertAbout(finding, recent)) news.push(finding)
    }
    found[id] = { product, kind, since, checkedAt: firstCheck, told, gone: null }
  }
  const still = new Set(open.filter(({ severity }) => severity !== 'recovered').map(({ id }) => id))
  for (const [id, known] of Object.entries(before)) {
    if (still.has(id) || unread(known)) continue
    const gone = known.gone ?? now
    if (known.told === null || now - gone >= SAME_MS) delete found[id]
    else found[id] = { ...known, gone }
  }
  return { found, news }
}

export interface Delivery extends Recipient {
  findings: Finding[]
}

/** Who hears about each problem: whoever leads it. What nobody can be told about comes back in `nobody`. */
export function deliveries(state: OnCallState, news: Finding[], now: number): { all: Delivery[]; nobody: Finding[] } {
  const all = new Map<string, Delivery>()
  const nobody: Finding[] = []
  for (const finding of news) {
    const to = recipient(state, now, leadOf(finding))
    if (!to) {
      nobody.push(finding)
      continue
    }
    const known = all.get(to.person.id)
    if (known) known.findings.push(finding)
    else all.set(to.person.id, { ...to, findings: [finding] })
  }
  return { all: [...all.values()], nobody }
}

/** One direct message for every problem found together. Outside the hosted portal there is no address to send people to. */
export function foundText(
  { findings, insteadOf, refused }: Pick<Delivery, 'findings'> & Why,
  link: SlackLink,
  portal: (path: string) => string | null,
): string {
  const describe = ({ product, title, detail, url }: Finding) =>
    [productOf(product).name, `${url ? link(url, title) : escaped(title)}. ${escaped(detail)}`.trim()].join(': ')
  const reason = refused ? `Slack did not deliver this to ${insteadOf}` : `${insteadOf} has no Slack ID in the on-call portal`
  const why = insteadOf ? [`${reason}, so this comes to you.`] : []
  const [first, ...others] = findings
  if (!first) return ''
  const help = portal(others.length === 0 ? `/on-call/guide?topic=${caseFor(first)}` : '/on-call')
  const lines =
    others.length === 0
      ? [`New problem in ${describe(first)}`]
      : [
          `The on-call portal found ${findings.length} new problems.`,
          ...findings.slice(0, LISTED).map((finding) => `• ${describe(finding)}`),
          ...(findings.length > LISTED ? [`And ${findings.length - LISTED} more.`] : []),
        ]
  return [...lines, ...(help ? [link(help, 'What to do')] : []), ...why].join('\n')
}
