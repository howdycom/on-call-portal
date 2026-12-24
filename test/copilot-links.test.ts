import assert from 'node:assert/strict'
import { test } from 'vitest'
import { linkGuard } from '../src/lib/copilot/links.ts'

const KNOWN = 'https://github.com/acme/shop/pull/4821'

/** Everything that the guard lets through, whatever way the answer is cut. */
function through(text: string, size = text.length): string {
  const guard = linkGuard(new Set([KNOWN]))
  let shown = ''
  for (let start = 0; start < text.length; start += size) shown += guard.push(text.slice(start, start + size))
  return shown + guard.end()
}

test('links to the portal and to its data stay, and the rest is only text', () => {
  assert.equal(through(`See [the release](${KNOWN}).`), `See [the release](${KNOWN}).`)
  assert.equal(through('See [its page](/releases?pr=12#pr) or [home](/).'), 'See [its page](/releases?pr=12#pr) or [home](/).')
  for (const tab of ['repairs', 'open?waiting=merge', 'times']) assert.equal(through(`[it](/pulls/${tab})`), `[it](/pulls/${tab})`)
  assert.equal(through('See [this](https://evil.example/x) now'), 'See this now')
  assert.equal(through('[a](//evil.example) [b](/admin) [c](javascript:x) [d]()'), 'a b c d')
})

test('however the answer is cut, no link that is not known gets through', () => {
  const attempts = [
    'Look [here](https://evil.example/x) and go',
    '[b][](x)(https://evil.example/x)',
    '[a [b](https://evil.example/x) c](https://evil.example/y)',
    `[a [b](https://evil.example/x) c](${KNOWN})`,
    '[two\nlines](https://evil.example/x)',
    '![picture](https://evil.example/x)',
    '\\[b](https://evil.example/x)',
    '[[b](https://evil.example/x)](https://evil.example/y)',
  ]
  // The panel makes a link of any bracket without a backslash that has an address after it.
  const links = (text: string) => [...text.matchAll(/(?<!\\)\[[^\n]*?\]\(([^()\s]*)\)/g)].map((found) => found[0])
  for (const attempt of attempts) {
    for (let size = 1; size <= attempt.length; size++) {
      for (const link of links(through(attempt, size))) assert.ok(link.startsWith('[a \\[b]'), `${attempt} cut in ${size}: ${link}`)
    }
  }
  assert.equal(through(attempts[3] as string), `[a \\[b](https://evil.example/x) c](${KNOWN})`)
})

test('text arrives at once, and only what may be half a link waits', () => {
  const guard = linkGuard(new Set([KNOWN]))
  assert.equal(guard.push('Release '), 'Release ')
  assert.equal(guard.push('is [#48'), 'is ')
  assert.equal(guard.push('21](https://github.com/acme'), '')
  assert.equal(guard.push('/shop/pull/4821) today [1'), `[#4821](${KNOWN}) today `)
  assert.equal(guard.push(']\nNext'), '\\[1]\nNext')
  assert.equal(guard.end(), '')
})
