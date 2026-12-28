import assert from 'node:assert/strict'
import { test } from 'vitest'
import { approvedOf, journeyOf, recentOnes, trendOf } from '../src/lib/pull-times.ts'
import { ago, mergedPull, NOW, openPull, release } from './support/fixtures.ts'

const DAY = 24
const known = release({ id: 'first', codeCutAt: ago(2000), finishedAt: ago(1999) })

/** Some that were merged a number of days ago, after a wait of some hours since the approval. */
const several = (count: number, days: number, wait: number) =>
  Array.from({ length: count }, (_, index) => {
    const approvedAt = ago(days * DAY + wait)
    return mergedPull({ number: days * 100 + index, readyAt: approvedAt, firstApprovedAt: approvedAt, approvedAt, mergedAt: ago(days * DAY) })
  })

test('the hours of the changes are cut by what they were waiting for', () => {
  const twice = mergedPull({ readyAt: ago(30), firstApprovedAt: ago(20), approvedAt: ago(10), mergedAt: ago(6) })
  const once = mergedPull({ readyAt: ago(8), firstApprovedAt: ago(8), approvedAt: ago(8), mergedAt: ago(6) })
  const journey = journeyOf([twice, once], [known, release()])
  assert.deepEqual(journey?.total, { median: 15, p90: 26, count: 2 })
  assert.deepEqual(journey?.steps, [
    { id: 'approved', share: 10 / 30, median: 5, often: 0.5 },
    { id: 'approvedAgain', share: 10 / 30, median: 5, often: 0.5 },
    { id: 'merged', share: 6 / 30, median: 3, often: 1 },
    { id: 'production', share: 4 / 30, median: 2, often: 1 },
  ])
})

test('a change without an approval, or that is not known to be in production, does not count', () => {
  const pulls = [
    mergedPull({ firstApprovedAt: null, approvedAt: null }),
    mergedPull({ approvedAt: null }),
    mergedPull({ mergedAt: ago(1) }),
  ]
  assert.equal(journeyOf(pulls, [known, release()]), null)
  assert.equal(journeyOf([mergedPull()], []), null)
})

test('an approval before it was ready or after the merge takes no time from the other steps', () => {
  const draft = mergedPull({ readyAt: ago(10), firstApprovedAt: ago(12), approvedAt: ago(5), mergedAt: ago(6) })
  const steps = journeyOf([draft], [known, release()])?.steps
  assert.deepEqual(steps?.map(({ median }) => median), [0, 4, 0, 2])
  // It went out in the same moment, so there are no hours to share.
  const instant = mergedPull({ readyAt: ago(4), firstApprovedAt: ago(4), approvedAt: ago(4), mergedAt: ago(4) })
  const none = journeyOf([instant], [known, release({ codeCutAt: ago(4), finishedAt: ago(4) })])
  assert.deepEqual(none?.steps.map(({ share }) => share), [0, 0, 0, 0])
})

test('only what people had merged in the last two weeks is recent', () => {
  const pulls = [mergedPull(), mergedPull({ number: 11, bot: true }), mergedPull({ number: 12, mergedAt: ago(14 * DAY) })]
  assert.deepEqual(recentOnes(pulls, NOW).map(({ number }) => number), [10])
})

test('the trend has eight weeks that end today, and one with few changes has no median', () => {
  const { weeks } = trendOf([...several(5, 0, 2), ...several(4, 7, 9), mergedPull({ bot: true })], NOW)
  assert.equal(weeks.length, 8)
  assert.deepEqual(weeks[0], { from: '2026-10-28', to: '2026-11-03', merged: 0, median: null })
  assert.deepEqual(weeks.slice(-2), [
    { from: '2026-12-09', to: '2026-12-15', merged: 4, median: null },
    { from: '2026-12-16', to: '2026-12-22', merged: 5, median: 2 },
  ])
})

test('it is slower or faster only when the change is big and there are enough to tell', () => {
  const change = (now: number, before: number, count = 20) =>
    trendOf([...several(count, 1, now), ...several(20, 20, before)], NOW).change
  assert.equal(change(6, 2), 'slower')
  assert.equal(change(2, 6), 'faster')
  assert.equal(change(5, 4), 'same')
  // Three times as long, but only some minutes.
  assert.equal(change(0.15, 0.05), 'same')
  assert.equal(change(6, 2, 19), null)
  assert.equal(trendOf(several(20, 1, 2), NOW).change, null)
  assert.equal(trendOf(several(20, 20, 2), NOW).change, null)
})

test('what was approved over a day ago goes from the oldest, with the most common reason first', () => {
  const waits = (number: number, hours: number, why: string, over = {}) => openPull({ number, approved: { at: ago(hours), why }, ...over })
  const { total, stuck, reasons } = approvedOf(
    [
      waits(1, 30, 'Merge conflict'),
      waits(2, 90, 'Checks failing'),
      waits(3, 24, 'Checks failing'),
      waits(4, 23, 'Can be merged'),
      waits(5, 200, 'Checks failing', { bot: true }),
      openPull({ number: 6 }),
    ],
    NOW,
  )
  assert.equal(total, 4)
  assert.deepEqual(stuck.map(({ number }) => number), [2, 1, 3])
  assert.deepEqual(reasons, [
    { why: 'Checks failing', count: 2 },
    { why: 'Merge conflict', count: 1 },
  ])
})
