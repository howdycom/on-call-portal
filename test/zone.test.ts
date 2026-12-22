import assert from 'node:assert/strict'
import { test } from 'vitest'
import { dayIn, momentOf, offsetAt, zoneLabel } from '../src/lib/zone.ts'

const iso = (time: number) => new Date(time).toISOString()

test('an hour of a day is the same on the clock before and after the clocks change', () => {
  assert.equal(iso(momentOf('2026-03-06', 9, 'America/New_York')), '2026-03-06T14:00:00.000Z')
  assert.equal(iso(momentOf('2026-03-09', 9, 'America/New_York')), '2026-03-09T13:00:00.000Z')
  assert.equal(iso(momentOf('2026-03-08', 0, 'America/New_York')), '2026-03-08T05:00:00.000Z')
  assert.equal(iso(momentOf('2026-11-01', 9, 'America/New_York')), '2026-11-01T14:00:00.000Z')
  assert.equal(iso(momentOf('2026-12-22', 9, 'America/Argentina/Buenos_Aires')), '2026-12-22T12:00:00.000Z')
})

test('a zone says how far it is from UTC, which day it is there and what it is called', () => {
  const now = Date.parse('2026-12-22T23:30:00Z')
  assert.equal(offsetAt(now, 'Asia/Kolkata'), 330)
  assert.deepEqual([dayIn(now, 'Asia/Kolkata'), dayIn(now, 'UTC')], ['2026-12-23', '2026-12-22'])
  assert.deepEqual([zoneLabel('America/New_York'), zoneLabel('UTC')], ['New York time', 'UTC'])
})
