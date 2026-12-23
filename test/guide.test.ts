import assert from 'node:assert/strict'
import { test } from 'vitest'
import { PRODUCTS } from '../src/lib/config.ts'
import { ALERT_CHANNELS } from '../src/lib/on-call/alerts.ts'
import { caseById, caseFor, GUIDE, leadOf, ROLE, runbooksOf } from '../src/lib/on-call/guide.ts'
import { PEOPLE_CHANNELS } from '../src/lib/on-call/notices.ts'
import { SLOTS } from '../src/lib/on-call/schedule.ts'
import type { FindingKind } from '../src/lib/types.ts'

test('every turn says what the person does', () => {
  for (const slot of SLOTS) assert.ok(ROLE[slot])
})

test('every channel that the portal reads is in the guide of the example', () => {
  for (const { id, name } of [...ALERT_CHANNELS, ...PEOPLE_CHANNELS]) {
    assert.ok(
      GUIDE.channels.some((channel) => channel.name === name && channel.href?.endsWith(`/archives/${id}`)),
      name,
    )
  }
})

test('every product of the example has runbooks, and one without them has an empty list', () => {
  for (const product of PRODUCTS) assert.ok(runbooksOf(product.id).length > 0, product.name)
  assert.deepEqual(runbooksOf('new'), [])
})

test('everything the portal finds has steps and somebody who leads it', () => {
  const found = (kind: FindingKind, id = '', severity: 'critical' | 'warning' = 'critical') => ({ kind, id, severity })
  const kinds: FindingKind[] = ['site', 'service', 'errors', 'task', 'database', 'release', 'stage', 'queue']
  for (const kind of kinds) assert.ok(caseById(caseFor(found(kind))), kind)
  assert.equal(leadOf(found('release')), 'releases')
  assert.equal(leadOf(found('stage')), 'releases')
  assert.equal(leadOf(found('site')), 'onCall')
  assert.equal(caseFor(found('errors')), 'new-error')
  assert.deepEqual([caseFor(found('queue')), leadOf(found('queue'))], ['merge-queue', 'onCall'])
  assert.equal(caseFor(found('task', 'task-studio-studio-export-license')), 'studio-export')
  assert.equal(caseFor(found('task', 'task-studio-studio-captions')), 'background')
  assert.equal(caseFor(found('database', 'disk-x', 'warning')), 'background')
})

test('a case that does not exist is not found', () => {
  assert.equal(caseById('nothing'), null)
})
