import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'vitest'
import example from '../config/example.json' with { type: 'json' }
import minimal from '../config/minimal.json' with { type: 'json' }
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

test('a merge queue needs patterns that work, and steps for when it does not move', () => {
  const problem = (change: (copy: Example) => void) => refused(changed(change))
  const queue = (over: object) => (copy: Example) => void Object.assign(copy.products[0]?.mergeQueue as object, over)
  assert.match(problem(queue({ tier2TitleRegex: '[#' })), /products\.0\.mergeQueue\.tier2TitleRegex: Write a regular expression/)
  assert.match(problem(queue({ tier1Label: 'bug' })), /products\.0\.mergeQueue: /)
  assert.match(problem(queue({ repairs: { label: ' ' } })), /products\.0\.mergeQueue\.repairs\.label: /)
  const without = (copy: Example) => void (copy.guide.cases = copy.guide.cases.filter(({ id }) => id !== 'merge-queue'))
  assert.match(problem(without), /The case merge-queue is missing\./)
  const noQueues = changed((copy) => {
    without(copy)
    for (const product of copy.products) Object.assign(product, { mergeQueue: null })
  })
  assert.deepEqual(parseSettings(noQueues, 'example').products.map(({ mergeQueue }) => mergeQueue), [null, null, null])
})

test('a merge queue with nothing written has the defaults of the action', () => {
  const bare = changed((copy) => void Object.assign(copy.products[0] as object, { mergeQueue: {} }))
  // The ones of actions/merge-queue/action.yml in howdycom/merge-queue.
  assert.deepEqual(parseSettings(bare, 'example').products[0]?.mergeQueue, {
    readyLabel: 'ready to merge',
    processingLabel: 'merge-queue: processing',
    tier1Labels: ['bug'],
    tier1TitleRegex: '^\\[HOTFIX\\]',
    tier2TitleRegex: '^\\[HCP-',
    deprioritizedTitleRegex: '^\\[TECH\\]',
    deprioritizedAuthors: ['dependabot'],
    blockLabels: ['dont merge', 'do not merge'],
    evictOnRequiredFail: false,
    repairs: null,
  })
  const repaired = changed((copy) => void Object.assign(copy.products[0] as object, { mergeQueue: { repairs: {} } }))
  assert.deepEqual(parseSettings(repaired, 'example').products[0]?.mergeQueue?.repairs, {
    account: 'github-actions',
    label: 'queue repaired',
    holdLabel: 'dont merge',
    attemptText: 'automatic attempt for this pull request',
  })
  const app = changed((copy) => void Object.assign(copy.products[0] as object, { mergeQueue: { repairs: { account: 'acme-repairs[bot]' } } }))
  assert.equal(parseSettings(app, 'example').products[0]?.mergeQueue?.repairs?.account, 'acme-repairs')
})

test('what watches a product elsewhere is optional, and has to say something', () => {
  assert.deepEqual(
    parseSettings(example, 'example').products.map(({ watchedElsewhere }) => watchedElsewhere !== null),
    [false, false, true],
  )
  const empty = changed((copy) => void Object.assign(copy.products[0] as object, { watchedElsewhere: '' }))
  assert.match(refused(empty), /products\.0\.watchedElsewhere/)
})

test('Sentry and Datadog are off by default, and each product says what is its own', () => {
  const settings = parseSettings(example, 'example')
  assert.deepEqual(settings.sentry, { organization: 'acme', environment: 'production', url: 'https://sentry.io' })
  assert.deepEqual(settings.datadog, { site: 'datadoghq.com' })
  const without = parseSettings(minimal, 'minimal')
  assert.deepEqual([without.sentry, without.datadog], [null, null])
  assert.deepEqual([without.products[0]?.sentryProjects, without.products[0]?.datadogMonitors], [[], null])

  const { sentry: _sentry, datadog: _datadog, ...rest } = example
  const missing = refused(rest)
  assert.match(missing, /products\.0\.sentryProjects: The part sentry is missing\./)
  assert.match(missing, /products\.2\.datadogMonitors: The part datadog is missing\./)
  const twice = changed((copy) => void copy.products[1]?.sentryProjects.push('shop-web'))
  assert.match(refused(twice), /The project shop-web of Sentry is twice\./)
})

test('a key of Sentry or Datadog only goes to an address of theirs, with encryption', () => {
  const sentry = (over: object) => ({ ...example, sentry: { organization: 'acme', ...over } })
  assert.equal(parseSettings(sentry({ url: 'https://sentry.acme.test/' }), 'example').sentry?.url, 'https://sentry.acme.test')
  assert.equal(parseSettings(sentry({ environment: null }), 'example').sentry?.environment, null)
  for (const url of ['http://sentry.acme.test', 'sentry.io', 'javascript:alert(1)']) {
    assert.match(refused(sentry({ url })), /sentry\.url: Write a full address that starts with https/)
  }
  assert.match(refused(sentry({ organization: 'acme/../other' })), /sentry\.organization: /)
  for (const site of [
    'datadoghq.com',
    'us3.datadoghq.com',
    'datadoghq.eu',
    'ap1.datadoghq.com',
    'ddog-gov.com',
    'us2.ddog-gov.com',
  ]) {
    assert.equal(parseSettings({ ...example, datadog: { site } }, 'example').datadog?.site, site)
  }
  for (const site of [
    'evil.test',
    'datadoghq.com.evil.test',
    'evil.test/datadoghq.com',
    'https://datadoghq.com',
    'app.datadoghq.com',
    '',
  ]) {
    assert.match(refused({ ...example, datadog: { site } }), /datadog\.site: Write the site of Datadog/)
  }
})

test('the calls after hours need hours that make sense, and alerts that exist once', () => {
  const calls = (over: object) => refused(changed((copy) => void Object.assign(copy.onCall.calls, over)))
  assert.match(calls({ from: 9, to: 18 }), /onCall\.calls: After hours has to start later in the day than it ends/)
  assert.match(calls({ from: 24 }), /onCall\.calls\.from: /)
  assert.match(calls({ alerts: [] }), /onCall\.calls\.alerts: /)
  assert.match(calls({ alerts: [{ alert: 'The shop is down', says: 'Hi' }] }), /alerts\.0\.alert: Write where it comes from and its id/)
  assert.match(calls({ alerts: [{ alert: 'uptime-Shop', says: ' ' }] }), /alerts\.0\.says: /)
  const twice = { alert: 'uptime-Shop', says: 'The shop is down' }
  assert.match(calls({ alerts: [twice, twice] }), /onCall\.calls\.alerts: The alert uptime-Shop is twice\./)
  assert.equal(parseSettings({ ...example, onCall: {} }, 'example').onCall.calls, null)
  const { from, to } = parseSettings({ ...example, onCall: { calls: { alerts: [twice] } } }, 'example').onCall.calls ?? {}
  assert.deepEqual([from, to], [18, 9])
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
