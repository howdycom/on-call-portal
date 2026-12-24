import { getByRole } from '@testing-library/dom'
import { rmSync } from 'node:fs'
import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { vi } from 'vitest'
import { connect } from '../../demo/network.mjs'
import {
  findPull,
  getAlerts,
  getHealth,
  getMergedPulls,
  getOpenPulls,
  getReleases,
  getStage,
  type ProductHealth,
} from '../../src/lib/data.ts'
import type { AlertGroup } from '../../src/lib/on-call/alerts.ts'
import { whoAmI } from '../../src/lib/on-call/session.ts'
import { readOnCall } from '../../src/lib/on-call/store.ts'
import type { OnCallState } from '../../src/lib/on-call/types.ts'
import type { MergedPull, OpenPull, ProductId, PullAnswer, ReleaseInfo, ReleaseStage, Snapshot } from '../../src/lib/types.ts'
import { health, NOW, ok, releaseInfo, stage, team } from './fixtures.ts'

/** What the portal knows about each product. What is not said is calm and in order. */
interface Known {
  health: (id: ProductId) => ProductHealth
  releases: (id: ProductId) => Snapshot<ReleaseInfo>
  stage: (id: ProductId) => Snapshot<ReleaseStage>
  merged: (id: ProductId) => Snapshot<MergedPull[]>
  open: (id: ProductId) => Snapshot<OpenPull[]>
  pull: (id: ProductId, number: number) => Snapshot<PullAnswer | null>
  slack: Snapshot<AlertGroup[]>
  state: OnCallState
  email: string | null
}

/** Leaves the portal without a copy of what it read, in memory or in the folder of the test. */
export function forget() {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  rmSync('.cache', { recursive: true, force: true })
}

/** The file that calls this has to mock the data, the schedule and the session, so nothing real is read. */
export function portalKnows(known: Partial<Known> = {}) {
  const state = known.state ?? team()
  const email = known.email === undefined ? 'beto@acme.test' : known.email
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  // The merge queue is read for real, from the made-up company of the demo. So are Sentry and Datadog, which have nothing open.
  vi.stubEnv('GITHUB_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SENTRY_TOKEN', 'token')
  vi.stubEnv('ON_CALL_DATADOG_TOKEN', 'token')
  forget()
  connect(NOW, (address: string) => {
    const { host } = new URL(address)
    if (host === 'sentry.io') return Response.json([])
    return host === 'api.datadoghq.com' ? Response.json({ groups: [], metadata: { page_count: 1 } }) : null
  })
  vi.mocked(getHealth).mockImplementation(async (id) => known.health?.(id) ?? health())
  vi.mocked(getReleases).mockImplementation(async (id) => known.releases?.(id) ?? ok(releaseInfo({ product: id })))
  vi.mocked(getStage).mockImplementation(async (id) => known.stage?.(id) ?? ok(stage({ product: id })))
  vi.mocked(getMergedPulls).mockImplementation(async (id) => known.merged?.(id) ?? ok([]))
  vi.mocked(getOpenPulls).mockImplementation(async (id) => known.open?.(id) ?? ok([]))
  vi.mocked(findPull).mockImplementation(async (id, number) => known.pull?.(id, number) ?? ok(null))
  vi.mocked(getAlerts).mockResolvedValue(known.slack ?? ok([]))
  vi.mocked(readOnCall).mockResolvedValue(state)
  vi.mocked(whoAmI).mockResolvedValue({
    email,
    person: state.people.find((person) => email !== null && person.email === email) ?? null,
  })
}

/** What the server answers, before any script runs. */
export async function serve(content: ReactNode): Promise<HTMLElement> {
  const { prelude } = await prerender(content)
  document.body.innerHTML = await new Response(prelude).text()
  return document.body
}

export const wordsOf = (element: Element | null | undefined) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim()

/** The part of a page under a heading. */
export const under = (page: HTMLElement, heading: string | RegExp) =>
  getByRole(page, 'heading', { name: heading }).closest('section, article, li') as HTMLElement

export const search = (params: Record<string, string | string[]> = {}) => ({ searchParams: Promise.resolve(params) })
