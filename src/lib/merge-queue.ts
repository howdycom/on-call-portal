import type { QueueSettings } from './settings.ts'
import type { ReleaseInfo, ReleaseStage } from './types.ts'

/** The order of howdycom/merge-queue. When that action changes how it chooses, this changes with it. */

export interface ReadyPull {
  number: number
  title: string
  url: string
  author: string | null
  labels: string[]
  createdAt: string
  draft: boolean
  conflict: boolean
  reviewDecision: string | null
  /** The checks that it needs and that failed. */
  failed: string[]
  /** How many times it had the turn and gave it up, because its checks took too long. */
  yields: number
}

/** Dependabot is "app/dependabot", "dependabot[bot]" or "dependabot", depending on who tells it. */
const plainLogin = (login: string) =>
  login
    .toLowerCase()
    .replace(/^app\//, '')
    .replace(/\[bot\]$/, '')

const matches = (pattern: string, title: string) => new RegExp(pattern, 'i').test(title)

/** The group in which a pull request waits, where a lower number goes first, and why it is in it. */
export function placeOf(pull: Pick<ReadyPull, 'title' | 'author' | 'labels'>, rules: QueueSettings): { tier: number; why: string } {
  const last = Math.max(rules.tier1Labels.length, 1)
  if (pull.author && rules.deprioritizedAuthors.map(plainLogin).includes(plainLogin(pull.author))) {
    return { tier: last + 4, why: 'Its author goes last' }
  }
  const label = rules.tier1Labels.findIndex((name) => pull.labels.includes(name))
  if (label !== 0 && matches(rules.tier1TitleRegex, pull.title)) return { tier: 1, why: 'Hotfix' }
  if (label >= 0) return { tier: label + 1, why: `Label: ${rules.tier1Labels[label]}` }
  if (matches(rules.tier2TitleRegex, pull.title)) return { tier: last + 1, why: 'Has a ticket' }
  if (matches(rules.deprioritizedTitleRegex, pull.title)) return { tier: last + 3, why: 'Its title goes after the rest' }
  return { tier: last + 2, why: 'No ticket' }
}

const times = (count: number) => (count === 1 ? 'once' : `${count} times`)

export function orderReason(pull: ReadyPull, rules: QueueSettings): string {
  const { why } = placeOf(pull, rules)
  return pull.yields > 0 ? `${why}. Gave up its turn ${times(pull.yields)}` : why
}

/** The most urgent group first. Inside it, whoever gave up its turn the fewest times, and then the oldest. */
export const inOrder = <T extends ReadyPull>(pulls: T[], rules: QueueSettings): T[] =>
  pulls
    .map((pull) => ({ pull, tier: placeOf(pull, rules).tier }))
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        a.pull.yields - b.pull.yields ||
        Date.parse(a.pull.createdAt) - Date.parse(b.pull.createdAt) ||
        a.pull.number - b.pull.number,
    )
    .map(({ pull }) => pull)

export const blockLabelOf = (labels: string[], rules: QueueSettings): string | undefined => {
  const blocks = rules.blockLabels.map((name) => name.toLowerCase())
  return labels.find((name) => blocks.includes(name.toLowerCase()))
}

type Stoppable = Pick<ReadyPull, 'labels' | 'draft' | 'conflict' | 'reviewDecision' | 'failed'>

/** Why the queue passes over a pull request that is marked as ready, or null when it can take it. */
export function skipReason(pull: Stoppable, rules: QueueSettings): string | null {
  const block = blockLabelOf(pull.labels, rules)
  if (block) return `Held by the label ${block}`
  if (pull.draft) return 'Still a draft'
  if (pull.reviewDecision === 'CHANGES_REQUESTED') return 'Changes requested'
  if (pull.reviewDecision === 'REVIEW_REQUIRED') return 'Needs an approval'
  if (pull.conflict) return 'Merge conflict'
  return rules.evictOnRequiredFail && pull.failed.length > 0 ? `Failed: ${pull.failed.join(', ')}` : null
}

const NAMED = 3

/** Many checks run at once after a change, so only the first ones are named. */
const someOf = (names: string[]): string =>
  names.length > NAMED ? `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more` : names.join(', ')

/**
 * What a repaired pull request needs from a person, or null when the queue can already take it. The hold is the label that the
 * repairer left so that somebody reads the change, and it only counts when nothing else is missing.
 */
export function needOf(pull: Stoppable & { running: string[] }, rules: QueueSettings, hold: string | null): string | null {
  if (pull.labels.includes(rules.readyLabel) && !skipReason(pull, rules)) return null
  const rest = { ...pull, labels: pull.labels.filter((name) => name !== hold) }
  const missing = skipReason(rest, { ...rules, evictOnRequiredFail: true })
  if (missing) return missing
  if (pull.running.length === 0) return hold ? 'Only needs to be read' : `Needs the label ${rules.readyLabel}`
  return `${hold ? 'Needs to be read' : `Needs the label ${rules.readyLabel}`}. Still running: ${someOf(pull.running)}`
}

/** The queue keeps them in one line, such as "11845:2,11750:1". */
export function yieldsIn(state: string | null): Map<number, number> {
  const line = state?.match(/"MERGE_QUEUE_YIELD_COUNTS":\s*"([^"]*)"/)?.[1] ?? ''
  return new Map([...line.matchAll(/(\d+):(\d+)/g)].map((found) => [Number(found[1]), Number(found[2])]))
}

/** The newest of some moments, without the ones that are not known. */
export const latestOf = (moments: (string | null | undefined)[]): string | null =>
  moments
    .flatMap((moment) => moment ?? [])
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1) ?? null

export interface Pause {
  detail: string
  url: string | null
}

/** Why nothing is merged now on purpose, or null when merges are open. */
export function pauseOf(releases: ReleaseInfo | null, stage: ReleaseStage | null): Pause | null {
  if (releases?.lock.locked) return { detail: releases.lock.detail, url: releases.lock.url }
  return stage?.pausesMerges ? { detail: 'Merges are paused by a release', url: stage.link?.url ?? null } : null
}
