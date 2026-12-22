import assert from 'node:assert/strict'
import { test } from 'vitest'
import { loadSettings } from '../src/lib/config.ts'

test('hosted, the portal does not start without a configuration instead of showing the example', () => {
  assert.throws(() => loadSettings({ K_SERVICE: 'on-call-portal' }), /The portal has no configuration\. Set PORTAL_CONFIG/)
})
