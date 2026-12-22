import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'vitest'
import example from '../config/example.json' with { type: 'json' }
import { isProductId, loadSettings, productOf } from '../src/lib/config.ts'
import { parseSettings } from '../src/lib/settings.ts'

type Example = typeof example
const changed = (change: (copy: Example) => void): Example => {
  const copy = structuredClone(example)
  change(copy)
  return copy
}
const refused = (content: unknown) => {
  try {
    parseSettings(content, 'mine.json')
  } catch (error) {
    return (error as Error).message
  }
  return assert.fail('It was accepted')
}

test('the example is a valid configuration, and what it leaves out has a value', () => {
  const { products } = parseSettings(example, 'example')
  assert.deepEqual(
    products.map(({ productionBranch, googleCloud }) => [productionBranch, googleCloud?.region ?? null]),
    [
      ['main', null],
      ['main', 'us-central1'],
      ['main', 'us-central1'],
    ],
  )
  const [, studio] = products
  assert.equal(studio?.release.style === 'announced' && studio.release.freezeVariable, 'DEPLOY_FREEZE')
})

test('a configuration says everything that is wrong with it at once', () => {
  const problems = refused(
    changed((copy) => {
      copy.timeZone = 'Mars/Olympus'
      Object.assign(copy.products[0] as object, { repo: 'shop' })
      Object.assign(copy.guide.cases[0] as object, { from: '#nowhere' })
    }),
  )
  assert.match(problems, /^mine\.json is not a valid configuration of the portal\.\n/)
  assert.match(problems, /- timeZone: Use a time zone name, such as America\/New_York\./)
  assert.match(problems, /- products\.0\.repo: Write owner\/repository\./)
  assert.match(refused(null), /- the file: /)
})

test('an address that is not of the web is refused', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,x', '//evil.test', 'ftp://a.test']) {
    const [place, link] = [
      refused(changed((copy) => void Object.assign(copy.products[0]?.endpoints[0] as object, { url }))),
      url === '//evil.test' ? '' : refused(changed((copy) => void Object.assign(copy.guide.releaseLinks[0] as object, { href: url }))),
    ]
    assert.match(place, /products\.0\.endpoints\.0\.url: Write a full address/)
    if (link) assert.match(link, /guide\.releaseLinks\.0\.href: Write a page of the portal/)
  }
})

test('what one part names has to exist in the others', () => {
  const problem = (change: (copy: Example) => void) => refused(changed(change))
  assert.match(problem((copy) => void copy.products.push(copy.products[0] as never)), /Two products have the id shop\./)
  assert.match(
    problem((copy) => void Object.assign(copy.slack.alertChannels[0] as object, { product: 'other' })),
    /slack\.alertChannels\.0\.product: There is no product other\./,
  )
  assert.match(problem((copy) => void Object.assign(copy.guide.runbooks, { other: [] })), /There is no product other\./)
  assert.match(problem((copy) => void copy.guide.cases.push(copy.guide.cases[0] as never)), /Two cases have the id site-down\./)
  assert.match(
    problem((copy) => void (copy.guide.cases = copy.guide.cases.filter(({ id }) => id !== 'background'))),
    /The case background is missing\./,
  )
  assert.match(
    problem((copy) => void Object.assign(copy.guide.cases[0] as object, { from: '#nowhere' })),
    /guide\.cases\.0\.from: There is no channel or place called #nowhere\./,
  )
})

const saved = (name: string, content: unknown) => {
  const file = path.join(process.cwd(), name)
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  return file
}

test('the file of PORTAL_CONFIG comes first, then the one of this folder, and then the example', () => {
  assert.equal(loadSettings({}).company, 'Acme')
  saved('portal.config.json', { ...example, company: 'Local' })
  assert.equal(loadSettings({}).company, 'Local')
  const file = saved('other.json', { ...example, company: 'Chosen' })
  assert.equal(loadSettings({ PORTAL_CONFIG: file, K_SERVICE: 'on-call-portal' }).company, 'Chosen')
})

test('a file that is missing or broken stops the portal and says which one it is', () => {
  assert.throws(() => loadSettings({ PORTAL_CONFIG: '/nowhere/portal.json' }), /could not be read from \/nowhere\/portal\.json/)
  assert.throws(() => loadSettings({ PORTAL_CONFIG: saved('broken.json', '{') }), /broken\.json is not valid JSON/)
  assert.throws(() => loadSettings({ PORTAL_CONFIG: saved('empty.json', {}) }), /empty\.json is not a valid configuration/)
})

test('only products of the configuration exist', () => {
  assert.deepEqual(['shop', 'constructor', undefined].map(isProductId), [true, false, false])
  assert.equal(productOf('shop').name, 'Shop')
  assert.throws(() => productOf('other'), /There is no product other\./)
})
