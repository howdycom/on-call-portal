import { productOf, PRODUCTS } from './config.ts'
import { formatDayClock } from './format.ts'
import type { ProductId, PullAnswer, Release, ReleaseStage } from './types.ts'

export interface PullQuery {
  number: number
  product: ProductId | null
}

/** Understands "11853", "#11853" and the address of a pull request in one of the repositories. */
export function readPullQuery(text: string): PullQuery | null {
  const trimmed = text.trim()
  const plain = trimmed.match(/^#?(\d{1,7})$/)
  if (plain) return { number: Number(plain[1]), product: null }
  const address = trimmed.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})(?:[/?#].*)?$/i)
  const product = PRODUCTS.find((item) => item.repo.toLowerCase() === address?.[1]?.toLowerCase())
  return address && product ? { number: Number(address[2]), product: product.id } : null
}

export interface PullFacts {
  product: ProductId
  number: number
  title: string
  url: string
  author: string | null
  base: string
  draft: boolean
  createdAt: string
  mergedAt: string | null
  closedAt: string | null
  /** What an open pull request waits for, in the words of classifyWaiting. */
  reason: string
  /** The first release that contains the merge, and whether the one going out now does. */
  release: Release | null
  leaving: boolean
  /** The merge is older than the first release in the history, so the real one is not known. */
  beforeHistory: boolean
}

const WAITING_TEXT: Record<string, { badge: string; detail: string }> = {
  'Merge conflict': { badge: 'Merge conflict', detail: 'It has a conflict that its author has to solve.' },
  'Checks failing': { badge: 'Checks failing', detail: 'Its checks did not pass.' },
  'Changes requested': { badge: 'Changes requested', detail: 'A reviewer asked for changes.' },
  Approved: { badge: 'Approved', detail: 'It is approved and can be merged.' },
  'Approved, checks running or held': { badge: 'Approved', detail: 'It is approved. Its checks are still running or on hold.' },
}
const NEEDS_REVIEW = { badge: 'Needs review', detail: 'It is waiting for a review.' }

export function answerPull(facts: PullFacts, stage: ReleaseStage | null): PullAnswer {
  const { product, number, title, url, author, release } = facts
  const base = { product, number, title, url, author, updatedAt: facts.mergedAt ?? facts.closedAt ?? facts.createdAt }
  const config = productOf(product)
  if (!facts.mergedAt) {
    if (facts.closedAt) {
      return { ...base, state: 'closed', badge: 'Closed', detail: 'It was closed without being merged.', link: null }
    }
    const waiting = facts.draft
      ? { badge: 'Draft', detail: 'It is still a draft.' }
      : (WAITING_TEXT[facts.reason] ?? NEEDS_REVIEW)
    const paused = stage?.pausesMerges && !facts.draft && facts.base === config.mergeBranch
    return {
      ...base,
      state: 'open',
      badge: waiting.badge,
      detail: `Not merged. ${waiting.detail}${paused ? ' Merges are also paused by the release.' : ''}`,
      link: paused && stage.link ? stage.link : null,
    }
  }
  const merged = `Merged ${formatDayClock(facts.mergedAt)}.`
  if (facts.beforeHistory && release) {
    return {
      ...base,
      state: 'live',
      badge: 'In production',
      detail: `${merged} It has been in production for a while.`,
      link: null,
    }
  }
  if (release) {
    return {
      ...base,
      state: 'live',
      badge: 'In production',
      detail: `${merged} In production since ${formatDayClock(release.finishedAt ?? release.startedAt)}, with release ${release.label}.`,
      link: { label: 'Open the release', url: release.url },
    }
  }
  if (facts.leaving && stage) {
    const stopped = stage.state === 'blocked' || stage.state === 'failed'
    const progress =
      stage.state === 'running'
        ? `It is going out now with release ${stage.target?.label}.`
        : stopped
          ? `It is in release ${stage.target?.label}, which is stopped: ${lower(stage.title)}.`
          : `It is in release ${stage.target?.label}. ${stage.title}.`
    return {
      ...base,
      state: 'leaving',
      badge: stopped ? 'In a stopped release' : 'In this release',
      detail: `${merged} ${progress}`,
      link: stage.link,
    }
  }
  if (facts.base !== config.mergeBranch && facts.base !== config.productionBranch) {
    return {
      ...base,
      state: 'merged',
      badge: 'Not released',
      detail: `${merged} It went into the branch ${facts.base}, not into ${config.mergeBranch}.`,
      link: null,
    }
  }
  const next = stage?.opensAt
    ? `The next release opens ${formatDayClock(stage.opensAt)}.`
    : stage && stage.state !== 'idle'
      ? `${stage.title}.`
      : 'It goes out with the next release.'
  return {
    ...base,
    state: 'merged',
    badge: 'Waiting for a release',
    detail: `${merged} Not in production yet. ${next}`,
    link: stage?.link ?? null,
  }
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

/** Releases that can contain a merge, oldest first: the first one whose code was cut after it, and the ones that followed. */
export const candidateReleases = (releases: Release[], mergedAt: string): Release[] =>
  releases
    .filter(
      (release) => release.result === 'success' && Date.parse(release.finishedAt ?? release.startedAt) >= Date.parse(mergedAt),
    )
    .sort((a, b) => Date.parse(a.finishedAt ?? a.startedAt) - Date.parse(b.finishedAt ?? b.startedAt))
