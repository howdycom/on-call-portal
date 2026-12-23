import { SETTINGS } from '../config.ts'
import { QUEUE_CASE, type Settings } from '../settings.ts'
import type { Finding, ProductId } from '../types.ts'
import type { Slot } from './types.ts'

/** What the team does today. It comes from the configuration: when the way of working changes, that file changes with it. */

type Guide = Settings['guide']
export type GuideLink = Guide['releaseLinks'][number]
export type Step = Guide['alertSteps'][number]
export type Case = Guide['cases'][number]

export const GUIDE = SETTINGS.guide

export const ROLE: Record<Slot, string> = {
  onCall: 'First to look when something breaks.',
  backup: 'Steps in if on call does not answer.',
  releases: 'Takes each release to production.',
}

export const runbooksOf = (product: ProductId): GuideLink[] => GUIDE.runbooks[product] ?? []

export const caseById = (id: string): Case | null => GUIDE.cases.find((item) => item.id === id) ?? null

/** What to do about something the portal found. */
export function caseFor({ id, kind, severity }: Pick<Finding, 'id' | 'kind' | 'severity'>): string {
  const own = GUIDE.cases.find((item) => item.findings.some((start) => id.startsWith(start)))
  if (own) return own.id
  if (kind === 'queue') return QUEUE_CASE
  if (kind === 'release' || kind === 'stage') return 'release-failed'
  if (kind === 'site' || (kind === 'database' && severity === 'critical')) return 'site-down'
  return kind === 'errors' ? 'new-error' : 'background'
}

export const leadOf = (finding: Pick<Finding, 'id' | 'kind' | 'severity'>): Slot =>
  caseById(caseFor(finding))?.leads ?? 'onCall'
