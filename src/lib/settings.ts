import { z } from 'zod'
import { isZone } from './zone.ts'

/**
 * What a company has to say about itself. The portal has no company inside: everything that changes from one to another is
 * here, and it is checked when the server starts. docs/configuration.md explains each part.
 */

const text = z.string().trim().min(1)
const id = z.string().regex(/^[a-z][a-z0-9-]*$/, 'Use lowercase letters, numbers and hyphens, starting with a letter.')
const file = z.string().regex(/^[\w.-]+\.ya?ml$/, 'Write the name of the workflow file, such as deploy.yml.')
const address = z.url({ protocol: /^https?$/, error: 'Write a full address, such as https://example.com.' })
/** Where a key goes, so never without encryption. */
const safeAddress = z.url({ protocol: /^https$/, error: 'Write a full address that starts with https://.' })
/** A page of the portal, or an address outside it. */
const href = z.union([z.string().startsWith('/'), address], { error: 'Write a page of the portal, such as /health, or a full address.' })
const slackId = z.string().regex(/^[CG][A-Z0-9]{2,}$/, 'Write the ID of the channel, which starts with C or G.')

const zone = text.refine(isZone, 'Use a time zone name, such as America/New_York.')

const hour = z.int().min(0).max(23)

/** A pull request from the working branch to the production branch, and its merge deploys. */
const byPullRequest = z.strictObject({
  style: z.literal('pull-request'),
  deployWorkflow: file,
  /** The workflow that opens the pull request, when it is not opened by hand. */
  openingWorkflow: file.nullable().default(null),
  /** The branch that brings a hotfix back. While its pull request is open, no release can start. */
  backportBranch: text.nullable().default(null),
})

/** A scheduled run announces the release in Slack, waits for objections, and then deploys. */
const announced = z.strictObject({
  style: z.literal('announced'),
  gateWorkflow: file,
  deployWorkflow: file,
  /** The hours between the announcement and the decision. */
  decisionHours: z.int().min(1).max(12).default(2),
  /** The repository variable that stops every deploy when it is "true", and the page that explains it. */
  freezeVariable: text.default('DEPLOY_FREEZE'),
  freezeGuide: address.nullable().default(null),
  /** The job that announces, and the steps that only run when there is nothing to announce. */
  announceJob: text.default('Announce the production release'),
  noReleaseStep: text.default('Say that this window has no release'),
  manualStep: text.default('Find the production plan check of the pinned release'),
})

/** Each merge goes to production on its own. */
const direct = z.strictObject({
  style: z.literal('direct'),
  deployWorkflow: file,
  /** The commit status that pauses the merges while it is pending. */
  lockStatus: text.default('deploy-lock'),
})

const isPattern = (value: string) => {
  try {
    return new RegExp(value, 'i') instanceof RegExp
  } catch {
    return false
  }
}
const pattern = text.refine(isPattern, 'Write a regular expression, such as ^\\[HOTFIX\\].')

/** The labels of a bot that repairs the pull requests that the queue cannot take. */
const repairs = z.strictObject({
  /** The account that it uses. What anybody else writes or labels does not count as its work. */
  account: text.default('github-actions').transform((login) => login.replace(/\[bot\]$/, '')),
  label: text.default('queue repaired'),
  /** The one that it leaves when a person has to read the repair before it is merged. */
  holdLabel: text.default('dont merge'),
  /**
   * Words of the comment that it leaves when it will not try again. They tell which ones it could not repair. The bot says that it
   * was the "only" attempt, or the "final" one when a run stopped before.
   */
  attemptText: text.default('automatic attempt for this pull request'),
})

/**
 * The merge queue of howdycom/merge-queue, which takes one pull request at a time. These are the inputs of that action that
 * decide the order, with its same defaults, so change both together.
 */
const mergeQueue = z.strictObject({
  readyLabel: text.default('ready to merge'),
  processingLabel: text.default('merge-queue: processing'),
  /** The labels that go first, the most urgent one at the beginning. */
  tier1Labels: z.array(text).default(['bug']),
  tier1TitleRegex: pattern.default('^\\[HOTFIX\\]'),
  tier2TitleRegex: pattern.default('^\\[HCP-'),
  deprioritizedTitleRegex: pattern.default('^\\[TECH\\]'),
  deprioritizedAuthors: z.array(text).default(['dependabot']),
  blockLabels: z.array(text).default(['dont merge', 'do not merge']),
  /** Whether the queue passes over a pull request when a check that it needs failed. Otherwise that one gets its turn too. */
  evictOnRequiredFail: z.boolean().default(false),
  repairs: repairs.nullable().default(null),
})

const product = z.strictObject({
  id,
  name: text,
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'Write owner/repository.'),
  /** Where pull requests are merged, and where production is when it is another branch. */
  mergeBranch: text,
  productionBranch: text.default('main'),
  release: z.discriminatedUnion('style', [byPullRequest, announced, direct]),
  /** Where its services and scheduled tasks run. Only the names that end in the suffix are production. */
  googleCloud: z
    .strictObject({ project: text, region: text.default('us-central1'), productionSuffix: z.string().default('') })
    .nullable()
    .default(null),
  databases: z.strictObject({ project: text, instances: z.array(text).min(1) }).nullable().default(null),
  endpoints: z.array(z.strictObject({ name: text, url: address })).default([]),
  mergeQueue: mergeQueue.nullable().default(null),
  /** The short names of its projects in Sentry. */
  sentryProjects: z.array(text).default([]),
  /** A search of Datadog that finds its production monitors, as in the page of the monitors. */
  datadogMonitors: text.nullable().default(null),
  /** What the portal cannot read about this product, said wherever it would be shown. */
  missing: text.nullable().default(null),
  /** What watches its services and tasks when the portal does not read them. Only Health says it, because it leaves nothing unchecked. */
  watchedElsewhere: text.nullable().default(null),
  /** When a release opens. They follow the schedules of the release workflows, so change both together. */
  windows: z
    .array(z.strictObject({ opensUtcHour: z.int().min(0).max(23), weekdays: z.array(z.int().min(0).max(6)).min(1) }))
    .default([]),
  skipDays: z.array(z.string().regex(/^\d{2}-\d{2}$/, 'Write month-day, such as 12-25.')).default([]),
})

/** The errors that Sentry has open, read from Sentry itself. */
const sentry = z.strictObject({
  organization: id,
  /** Only the errors of this environment count. With null, the ones of all of them. */
  environment: text.nullable().default('production'),
  url: safeAddress.default('https://sentry.io').transform((url) => url.replace(/\/+$/, '')),
})

/** The monitors of Datadog that fail, read from Datadog itself. */
const datadog = z.strictObject({
  site: z
    .string()
    .regex(
      /^(?:(?:[a-z]+\d\.)?datadoghq\.com|datadoghq\.eu|(?:[a-z]+\d\.)?ddog-gov\.com)$/,
      'Write the site of Datadog, such as datadoghq.com.',
    )
    .default('datadoghq.com'),
})

const link = z.strictObject({ label: text, href })
const step = z.strictObject({ title: text, text })
const slot = z.enum(['onCall', 'releases', 'backup'])

const guide = z.strictObject({
  meaning: text,
  alertSteps: z.array(step).min(1),
  channels: z.array(
    z.strictObject({
      name: text,
      href: address.nullable().default(null),
      /** Said next to the name when the alerts of that source do not arrive in Slack. */
      gap: text.optional(),
      arrives: text,
      needs: text,
      /** The page of the portal to look at when there is no channel. */
      page: href.optional(),
      urgent: z.boolean().optional(),
    }),
  ),
  /** Where a problem can show up outside the channels, with the page that shows it. */
  otherPlaces: z.array(z.strictObject({ name: text, href: href.nullable().default(null) })).default([]),
  cases: z.array(
    z.strictObject({
      id,
      title: text,
      /** The channel where it arrives, or one of the other places. */
      from: text,
      /** Who leads it. On call, unless it says something else. */
      leads: slot.optional(),
      urgent: z.boolean().optional(),
      steps: z.array(text).min(1),
      links: z.array(link).default([]),
      /** The beginning of the ids of the problems that this case explains, instead of the general one. */
      findings: z.array(text).default([]),
    }),
  ),
  help: z.array(z.strictObject({ need: text, who: z.array(link).default([]), text: text.optional() })).default([]),
  releaseMeaning: text,
  releaseSteps: z.array(step).min(1),
  releaseLinks: z.array(link).default([]),
  runbooks: z.record(id, z.array(link)).default({}),
})

/** The portal opens one of these for each problem that it finds, so all of them have to be in the guide. */
export const NEEDED_CASES = ['site-down', 'new-error', 'release-failed', 'background'] as const
/** Only needed when a product has a merge queue. */
export const QUEUE_CASE = 'merge-queue'

const repeated = (names: string[]) => names.filter((name, index) => names.indexOf(name) !== index)

const settings = z
  .strictObject({
    company: text,
    timeZone: zone,
    /** How that time zone is called in a sentence. Without it, the city of its name. */
    timeZoneLabel: text.nullable().default(null),
    slackUrl: address.transform((url) => url.replace(/\/+$/, '')),
    /** Accounts of GitHub that are bots but look like people. */
    bots: z.array(text).default([]),
    products: z.array(product).min(1),
    /** What the services, tasks and databases are called in plain words, and what they do for people. */
    parts: z.record(text, z.strictObject({ label: text, does: text.optional() })).default({}),
    slack: z.strictObject({
      /** Where bots write alerts. The portal shows them. */
      alertChannels: z.array(z.strictObject({ id: slackId, name: text, product: id })).default([]),
      /** Where people write. Who is on call hears about each new message, and its text is never kept, shown or copied. */
      watchedChannels: z.array(z.strictObject({ id: slackId, name: text })).default([]),
      announceChannel: text.default('#general'),
    }),
    sentry: sentry.nullable().default(null),
    datadog: datadog.nullable().default(null),
    onCall: z.strictObject({
      /** Turns change on Mondays at this hour. */
      handoverHour: hour.default(9),
      /** Who can add the rest of the team while there is nobody in it. */
      firstLead: z.strictObject({ name: text, email: z.email().toLowerCase() }).nullable().default(null),
      /** What also calls by phone when it arrives after hours, in the time zone of who is on call. */
      calls: z
        .strictObject({
          /** After hours is the whole weekend, and from one hour to the other on the rest of the days. */
          from: hour.default(18),
          to: hour.default(9),
          alerts: z
            .array(
              z.strictObject({
                alert: z
                  .string()
                  .regex(/^(datadog|sentry|uptime)-\S.*$/, 'Write where it comes from and its id, such as datadog-12345 or uptime-Shop.'),
                /** What the call says. The text of the alert is never read aloud. */
                says: text,
              }),
            )
            .min(1),
        })
        .refine(({ from, to }) => from > to, 'After hours has to start later in the day than it ends, such as from 18 to 9.')
        .nullable()
        .default(null),
    }),
    guide,
  })
  .superRefine((value, context) => {
    const wrong = (path: (string | number)[], message: string) => context.addIssue({ code: 'custom', path, message })
    const products = value.products.map((item) => item.id)
    for (const name of repeated(products)) wrong(['products'], `Two products have the id ${name}.`)
    value.slack.alertChannels.forEach((channel, index) => {
      if (!products.includes(channel.product)) wrong(['slack', 'alertChannels', index, 'product'], `There is no product ${channel.product}.`)
    })
    value.products.forEach((item, index) => {
      if (item.sentryProjects.length > 0 && !value.sentry)
        wrong(['products', index, 'sentryProjects'], 'The part sentry is missing.')
      if (item.datadogMonitors && !value.datadog) wrong(['products', index, 'datadogMonitors'], 'The part datadog is missing.')
    })
    for (const name of repeated(value.products.flatMap((item) => item.sentryProjects))) {
      wrong(['products'], `The project ${name} of Sentry is twice.`)
    }
    for (const name of Object.keys(value.guide.runbooks)) {
      if (!products.includes(name)) wrong(['guide', 'runbooks', name], `There is no product ${name}.`)
    }
    const cases = value.guide.cases.map((item) => item.id)
    for (const name of repeated(cases)) wrong(['guide', 'cases'], `Two cases have the id ${name}.`)
    const needed = value.products.some((item) => item.mergeQueue) ? [...NEEDED_CASES, QUEUE_CASE] : NEEDED_CASES
    for (const name of needed) if (!cases.includes(name)) wrong(['guide', 'cases'], `The case ${name} is missing.`)
    for (const name of repeated(value.onCall.calls?.alerts.map((item) => item.alert) ?? [])) {
      wrong(['onCall', 'calls', 'alerts'], `The alert ${name} is twice.`)
    }
    const places = [...value.guide.channels, ...value.guide.otherPlaces].map((place) => place.name)
    value.guide.cases.forEach((item, index) => {
      if (!places.includes(item.from)) wrong(['guide', 'cases', index, 'from'], `There is no channel or place called ${item.from}.`)
    })
  })

export type Settings = z.infer<typeof settings>
export type ProductSettings = Settings['products'][number]
export type QueueSettings = NonNullable<ProductSettings['mergeQueue']>
export type SentrySettings = NonNullable<Settings['sentry']>
export type DatadogSettings = NonNullable<Settings['datadog']>
export type RepairSettings = NonNullable<QueueSettings['repairs']>
export type ReleaseSettings<Style extends string> = Extract<ProductSettings['release'], { style: Style }>

/** Reads a configuration, or says everything that is wrong with it at once. */
export function parseSettings(content: unknown, name: string): Settings {
  const answer = settings.safeParse(content)
  if (answer.success) return answer.data
  const problems = answer.error.issues.map((issue) => `- ${issue.path.join('.') || 'the file'}: ${issue.message}`)
  throw new Error(`${name} is not a valid configuration of the portal.\n${problems.join('\n')}`)
}
