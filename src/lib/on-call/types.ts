import type { ProductId } from '../types.ts'

export type Role = 'onCall' | 'releases'
export type Slot = Role | 'backup'

/** A calendar day, as in "2026-12-28". A shift day starts at the handover hour, not at midnight. */
export type Day = string

export interface Person {
  id: string
  name: string
  slackId: string | null
  /** Their Google account, which is how the portal knows who is using it. */
  email: string | null
  lead: boolean
}

export interface Rotation {
  from: Day
  onCall: string[]
  releases: string[]
}

export interface Cover {
  id: string
  slot: Slot
  from: Day
  to: Day
  personId: string
  note: string
}

export interface Change {
  at: string
  by: string
  text: string
}

/** A problem that the portal found by itself, kept so that it is told once. */
export interface FoundProblem {
  product: ProductId
  /** When the portal saw it for the first time. */
  since: number
  /** When the check that saw it first was made. The portal reuses a check for a while, so one can be seen twice. */
  checkedAt: number
  /** How serious it was when somebody was told. Null while nobody was. */
  told: 'critical' | 'warning' | null
  /** Since when it is not there any more. */
  gone: number | null
}

export interface OnCallState {
  version: number
  people: Person[]
  rotations: Rotation[]
  /** False while the order is only a suggestion that no lead has accepted. */
  confirmed: boolean
  covers: Cover[]
  changes: Change[]
  sent: string[]
  /** The newest message of each Slack channel that who is on call already heard about. */
  seen: Record<string, string>
  /** The problems of now, by the id of each finding. */
  found: Record<string, FoundProblem>
}

export interface Segment {
  from: Day
  to: Day
  personId: string | null
  coversFor: string | null
}

export interface Week {
  monday: Day
  slots: Record<Slot, Segment[]>
}
