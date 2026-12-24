import { cached } from '../cache.ts'
import { PRODUCTS, SETTINGS, TTL } from '../config.ts'
import { request, send } from '../http.ts'
import { lineOf, shortTitle, withoutIds } from '../on-call/alerts.ts'
import type { SentrySettings } from '../settings.ts'
import type { ErrorState, ProductId, Snapshot, TrackedError } from '../types.ts'

export const DAYS_OF_ERRORS = 14
/** One error comes with one hour more than the list, and the two have to say the same number. */
const HOURS = 24
const PAGE_SIZE = 100
const MAX_PAGES = 3

export const SENTRY_NOT_CONNECTED = 'The portal is not connected to Sentry yet.'

/** The part of an issue that the portal reads. https://docs.sentry.io/api/events/list-an-organizations-issues/ */
interface Issue {
  id: string
  shortId: string
  title: string
  metadata?: { type?: string | null; value?: string | null; synthetic?: boolean } | null
  culprit: string | null
  substatus: string | null
  permalink: string
  project: { slug: string }
  count: string
  userCount: number
  firstSeen: string
  lastSeen: string
  /** Since it exists. What is outside is only about the days that were asked. */
  lifetime?: { count: string; firstSeen: string } | null
  /** How many times it happened in each piece of time, as [when, how many]. */
  stats?: Record<string, [number, number][]>
}

interface IssueDetail extends Issue {
  status: string
  firstRelease: { shortVersion: string } | null
  lastRelease: { shortVersion: string } | null
  activity: { type: string; dateCreated: string }[]
}

const PRODUCT_OF = new Map(
  PRODUCTS.flatMap(({ id, sentryProjects }) => sentryProjects.map((slug) => [slug, id] as [string, ProductId])),
)

const STATES: Record<string, ErrorState> = { new: 'new', regressed: 'back', escalating: 'growing' }

const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0)
const countsOf = ({ stats }: Issue, period: string) => (stats?.[period] ?? []).map(([, count]) => count)

/**
 * Sentry puts the kind of error first, as in “TypeError: The cart is empty”. Its alert in Slack only has what comes after. An
 * error without a kind, or with one that Sentry calls synthetic because it says nothing, has the name of a function as its title,
 * and what happened is only in its message.
 */
const titleOf = ({ title, metadata }: Issue) =>
  shortTitle((metadata?.value && (!metadata.type || metadata.synthetic) ? metadata.value : title).replace(/^[\w.$]+: (?=\S)/, ''))

const errorOf = (issue: Issue, product: ProductId, days: number[], last24Hours: number): TrackedError => ({
  key: `sentry-${issue.id}`,
  product,
  name: issue.shortId,
  title: titleOf(issue),
  place: lineOf(withoutIds(issue.culprit ?? '')) || null,
  state: STATES[issue.substatus ?? ''] ?? 'known',
  firstSeen: issue.lifetime?.firstSeen ?? issue.firstSeen,
  lastSeen: issue.lastSeen,
  total: Number(issue.lifetime?.count ?? issue.count),
  days: days.slice(-DAYS_OF_ERRORS),
  last24Hours,
  people: issue.userCount,
  url: issue.permalink,
})

const addressOf = ({ url, organization }: SentrySettings, path: string) =>
  `${url}/api/0/organizations/${organization}/issues/${path}`

/** Sentry says in a header if there is another page, and how to ask for it. */
const nextPage = (link: string | null) => link?.match(/rel="next"; results="true"; cursor="([^"]+)"/)?.[1]

/** The open errors that happened in a period, with the ones that happened last first, so the ones left out are the quietest. */
async function readIssues(settings: SentrySettings, token: string, period: '14d' | '24h'): Promise<Issue[]> {
  const query = new URLSearchParams({
    query: 'is:unresolved level:[error,fatal]',
    sort: 'date',
    statsPeriod: period,
    groupStatsPeriod: period,
    limit: String(PAGE_SIZE),
  })
  for (const slug of PRODUCT_OF.keys()) query.append('project', slug)
  if (settings.environment) query.set('environment', settings.environment)
  const issues: Issue[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await send('Sentry', addressOf(settings, `?${query}`), { token })
    issues.push(...((await response.json()) as Issue[]))
    const cursor = nextPage(response.headers.get('link'))
    if (!cursor) break
    query.set('cursor', cursor)
  }
  return issues
}

/** The days of Sentry end at midnight in UTC, so the last 24 hours are asked apart. */
export async function loadErrors(settings: SentrySettings, token = process.env.ON_CALL_SENTRY_TOKEN): Promise<TrackedError[]> {
  if (!token) throw new Error(SENTRY_NOT_CONNECTED)
  const [issues, recent] = await Promise.all([readIssues(settings, token, '14d'), readIssues(settings, token, '24h')])
  const today = new Map(recent.map((issue) => [issue.id, sum(countsOf(issue, '24h'))]))
  return issues.flatMap((issue) => {
    const product = PRODUCT_OF.get(issue.project.slug)
    return product ? [errorOf(issue, product, countsOf(issue, '14d'), today.get(issue.id) ?? 0)] : []
  })
}

/** Null when the configuration does not have Sentry, and then no page says anything about it. */
export async function getErrors(options?: { force?: boolean }): Promise<Snapshot<TrackedError[]> | null> {
  const { sentry } = SETTINGS
  return sentry && cached('sentry-errors', TTL.health, () => loadErrors(sentry), options)
}

const CHANGES: Record<string, string> = {
  set_resolved: 'resolved',
  set_resolved_by_age: 'resolved, because it stopped',
  set_resolved_in_commit: 'resolved',
  set_resolved_in_release: 'resolved',
  set_regression: 'came back',
  set_escalating: 'started to happen more',
  set_ignored: 'archived',
  set_unresolved: 'opened again',
}

/** Everything about one error, also when it is no longer open. Nothing that a person wrote in Sentry, and not who did what. */
export async function loadError(
  settings: SentrySettings,
  key: string,
  product: ProductId,
  token = process.env.ON_CALL_SENTRY_TOKEN,
) {
  if (!token) throw new Error(SENTRY_NOT_CONNECTED)
  const query = settings.environment ? `?${new URLSearchParams({ environment: settings.environment })}` : ''
  const issue = await request<IssueDetail>('Sentry', addressOf(settings, `${key.replace('sentry-', '')}/${query}`), { token })
  return {
    ...errorOf(issue, product, countsOf(issue, '30d'), sum(countsOf(issue, '24h').slice(-HOURS))),
    status: issue.status,
    firstRelease: issue.firstRelease?.shortVersion ?? null,
    lastRelease: issue.lastRelease?.shortVersion ?? null,
    changes: issue.activity.flatMap(({ type, dateCreated }) => (CHANGES[type] ? [{ what: CHANGES[type], at: dateCreated }] : [])),
  }
}
