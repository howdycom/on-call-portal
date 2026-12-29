// A made-up company, Acme, in the words of GitHub, Google Cloud, Slack, Sentry and Datadog. It is the one of config/example.json. Everything is
// worked out from the time at which the demo starts, so it always looks like today.
import { createHash } from 'node:crypto'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A bit more than the eight weeks of the page of times, so that the first ones also have their release. */
const HISTORY_DAYS = 63

const iso = (time) => new Date(time).toISOString()
/** A number from 0 to 1 that is always the same for the same words, so that a chart does not change on every refresh. */
const chance = (...words) => createHash('sha256').update(words.join(' ')).digest().readUInt32BE(0) / 2 ** 32
const pick = (list, ...words) => list[Math.floor(chance(...words) * list.length)]

const PEOPLE = ['ada', 'grace', 'linus', 'margaret', 'dennis']
const SLACK = { ada: 'UADA00001', grace: 'UGRACE001', linus: 'ULINUS001', margaret: 'UMARGAR01' }
const TITLES = {
  'acme/shop': [
    'Show the delivery date in the cart',
    'Keep the discount when a product changes size',
    'Send the invoice again from the order page',
    'Load the product photos faster',
    'Let support cancel part of an order',
    'Remember the last address at checkout',
    'Fix the tax of gift cards',
    'Search orders by phone number',
  ],
  'acme/studio': [
    'Export videos in the background',
    'Add captions in Portuguese',
    'Undo more than one change',
    'Warn before a project is deleted',
    'Share a project with a link',
    'Fix the sound of long videos',
    'Choose the cover of a video',
    'Show how much space is left',
  ],
  'acme/finder': [
    'Rank new products higher',
    'Understand searches with typos',
    'Hide products without stock',
    'Update the index after each price change',
    'Explain why there are no results',
    'Search by color',
  ],
}

const READY = 'ready to merge'
const IN_TURN = 'merge-queue: processing'
const REPAIRED = 'queue repaired'
const HOLD = 'do not merge'
const TRIED = 'I changed nothing. This was the only automatic attempt for this pull request.'
const able = { reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', checks: 'SUCCESS' }
/** The open pull requests that are in a merge queue, that a bot repaired for it, or that are stuck, by their place in the list of open ones. */
const QUEUED = {
  'acme/shop': {
    0: { ...able, queued: true },
    1: { ...able, queued: true, labels: ['bug'] },
    2: { ...able, queued: true, title: '[SHOP-418] Remember the last address at checkout' },
    3: { ...able, queued: true, checks: 'FAILURE' },
    4: { ...able, queued: true, title: '[TECH] Update the payment library' },
    5: { ...able, queued: true, mergeable: 'CONFLICTING' },
    6: { ...able, queued: true, title: '[SHOP-422] Load the product photos faster' },
    7: { ...able, queued: true, labels: ['checkout'] },
    8: { ...able, queued: true, author: 'dependabot', title: 'Update 6 libraries' },
    9: { ...able, repairedAt: 52, title: '[SHOP-409] Pay with two cards', labels: [HOLD] },
    10: { ...able, repairedAt: 27, title: '[SHOP-415] Show the stock of each size', labels: [HOLD], checks: 'FAILURE' },
    11: { ...able, repairedAt: 1, title: 'Say when a coupon ends', labels: [HOLD], checks: 'PENDING' },
    12: { ...able, readyFor: 90 },
    13: { ...able, readyFor: 130, mergeable: 'CONFLICTING' },
  },
  'acme/studio': {
    0: { ...able, readyFor: 75 },
    1: { ...able, readyFor: 110, mergeable: 'CONFLICTING' },
  },
  'acme/finder': {
    0: { ...able, queued: true, turnAt: 14, title: '[FND-97] Rank new products higher' },
    1: { ...able, queued: true, title: '[FND-102] Search by color' },
    2: { ...able, queued: true },
    4: { ...able, queued: true, reviewDecision: 'REVIEW_REQUIRED' },
  },
}

/** A zip with one file and no compression, which is how GitHub hands over what a run saved. */
export function zipOf(name, text) {
  const content = Buffer.from(text)
  const title = Buffer.from(name)
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt32LE(content.length, 18)
  header.writeUInt32LE(content.length, 22)
  header.writeUInt16LE(title.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50, 0)
  directory.writeUInt32LE(content.length, 20)
  directory.writeUInt32LE(content.length, 24)
  directory.writeUInt16LE(title.length, 28)
  return Buffer.concat([header, title, content, directory, title])
}

/** The number of the last pull request that was merged in each product. */
const NEWEST = { 'acme/shop': 1481, 'acme/studio': 1385, 'acme/finder': 1300 }

/** How much longer than before an approved change waits to be merged in the last two weeks. */
const LATELY = { 'acme/shop': 5, 'acme/studio': 0.4, 'acme/finder': 1 }

/** Every change of a product in the last weeks, with the newest first. Fewer are merged at the weekend. */
function changesOf(repo, now, perDay) {
  const changes = []
  const midnight = Math.floor(now / DAY) * DAY
  for (let day = 0; day < HISTORY_DAYS; day++) {
    const weekend = [0, 6].includes(new Date(now - day * DAY).getUTCDay())
    const count = Math.round(perDay * (weekend ? 0.2 : 0.7 + chance(repo, day, 'count') * 0.6))
    for (let index = 0; index < count; index++) {
      const turn = (0.3 + index + chance(repo, day, index, 'merged') * 0.6) / count
      // The last ones came in the hours before now, so that there is always something new. The others, from 8:00 to 20:00 in Buenos Aires.
      const mergedAt = day < 2 ? now - day * DAY - turn * 10 * HOUR : midnight - day * DAY + (11 + turn * 12) * HOUR
      const wait = (0.5 + chance(repo, day, index, 'wait') ** 3 * 24) * HOUR * (day < 14 ? LATELY[repo] : 1)
      const again = chance(repo, day, index, 'again') < 0.35 ? chance(repo, day, index, 'more') * 12 * HOUR : 0
      const review = (0.2 + chance(repo, day, index, 'review') ** 3 * 16) * HOUR
      const approvals = [mergedAt - wait - again, mergedAt - wait]
      changes.push({ mergedAt, approvals, readyAt: mergedAt - wait - again - review })
    }
  }
  return changes
    .sort((a, b) => b.mergedAt - a.mergedAt)
    .map((change, index) => ({
      ...change,
      number: NEWEST[repo] - index,
      sha: createHash('sha1').update(`${repo} ${index} ${change.mergedAt}`).digest('hex'),
      title: TITLES[repo][index % TITLES[repo].length],
      author: pick(PEOPLE, repo, index, 'author'),
    }))
}

const runOf = (repo, id, over) => ({
  id,
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
  display_title: 'Release',
  actor: { login: 'acme-release-bot' },
  ...over,
})

/** The newest change that was already merged at a moment. */
const changeAt = (changes, time) => changes.find((change) => change.mergedAt <= time) ?? changes.at(-1)

/** Two releases each working day, at the times of config/example.json. */
function windowTimes(now) {
  const midnight = Math.floor(now / DAY) * DAY
  return Array.from({ length: HISTORY_DAYS }, (_, day) => midnight - day * DAY)
    .filter((day) => ![0, 6].includes(new Date(day).getUTCDay()))
    .flatMap((day) => (new Date(day).getUTCDay() === 5 ? [day + 11 * HOUR] : [day + 19 * HOUR, day + 11 * HOUR]))
    .filter((time) => time < now - 4 * HOUR)
}

export function company(now) {
  const changes = {
    'acme/shop': changesOf('acme/shop', now, 9),
    'acme/studio': changesOf('acme/studio', now, 6),
    'acme/finder': changesOf('acme/finder', now, 3),
  }
  const shaTimes = new Map(Object.values(changes).flatMap((list) => list.map((change) => [change.sha, change.mergedAt])))
  const tagTimes = new Map()
  const windows = windowTimes(now)

  const shopDeploys = windows.map((time, index) => {
    const failed = index % 17 === 5
    const startedAt = time + (40 + chance('shop', time) * 90) * MINUTE
    return runOf('acme/shop', 700_000 - index, {
      created_at: iso(startedAt),
      updated_at: iso(startedAt + (14 + chance('shop', time, 'long') * 8) * MINUTE),
      head_sha: changeAt(changes['acme/shop'], time).sha,
      conclusion: failed ? 'failure' : 'success',
    })
  })

  const studioReleases = windows.map((time, index) => {
    const publishedAt = time + (150 + chance('studio', time) * 20) * MINUTE
    const { sha } = changeAt(changes['acme/studio'], time)
    const tag = `v${iso(time).slice(0, 10).replaceAll('-', '.')}-${new Date(time).getUTCHours() < 15 ? 1 : 2}`
    tagTimes.set(tag, shaTimes.get(sha))
    return {
      id: 500_000 - index,
      tag_name: tag,
      target_commitish: sha,
      created_at: iso(time),
      published_at: iso(publishedAt),
      html_url: `https://github.com/acme/studio/releases/tag/${tag}`,
    }
  })
  const studioDeploys = studioReleases.map((release, index) =>
    runOf('acme/studio', 600_000 - index, {
      event: 'workflow_dispatch',
      created_at: iso(Date.parse(release.published_at) - (17 + chance('studio', index, 'long') * 9) * MINUTE),
      updated_at: iso(Date.parse(release.published_at) - MINUTE),
      head_sha: release.target_commitish,
    }),
  )
  // Studio said what is about to go out, and nobody objected yet. The decision is on the hour, so an earlier announcement
  // would be over in the first minutes of each hour.
  const announcedAt = now - 25 * MINUTE
  const announced = runOf('acme/studio', 610_000, {
    event: 'schedule',
    created_at: iso(announcedAt),
    updated_at: iso(announcedAt + 3 * MINUTE),
    head_sha: changes['acme/studio'][0].sha,
  })
  const failedGate = runOf('acme/studio', 609_000, {
    event: 'schedule',
    created_at: iso(now - 9 * DAY),
    updated_at: iso(now - 9 * DAY + 6 * MINUTE),
    head_sha: changeAt(changes['acme/studio'], now - 9 * DAY).sha,
    conclusion: 'failure',
  })

  const finderDeploys = changes['acme/finder'].map((change, index) =>
    runOf('acme/finder', 800_000 - index, {
      created_at: iso(change.mergedAt + MINUTE),
      updated_at: iso(change.mergedAt + (12 + chance('finder', index) * 6) * MINUTE),
      head_sha: change.sha,
      actor: { login: change.author },
      conclusion: index % 13 === 4 ? 'failure' : 'success',
    }),
  )

  const release = {
    number: 4821,
    url: 'https://github.com/acme/shop/pull/4821',
    createdAt: iso(now - 95 * MINUTE),
    headRefOid: changes['acme/shop'][0].sha,
    mergeable: 'MERGEABLE',
    reviewDecision: 'REVIEW_REQUIRED',
  }

  const pullNode = (repo, change) => ({
    number: change.number,
    title: change.title,
    url: `https://github.com/${repo}/pull/${change.number}`,
    createdAt: iso(change.readyAt - 2 * HOUR),
    mergedAt: change.mergedAt ? iso(change.mergedAt) : null,
    closedAt: change.mergedAt ? iso(change.mergedAt) : null,
    author: { login: change.author, __typename: 'User' },
    timelineItems: { nodes: [{ createdAt: iso(change.readyAt) }] },
    reviews: { nodes: change.approvals.map((time) => ({ createdAt: iso(time), author: { __typename: 'User' } })) },
    labels: { nodes: [...(change.queued ? [READY] : []), ...(change.labels ?? [])].map((name) => ({ name })) },
    baseRefName: { 'acme/shop': 'develop', 'acme/studio': 'main', 'acme/finder': 'staging' }[repo],
    isDraft: false,
    mergeCommit: change.sha ? { oid: change.sha } : null,
    reviewDecision: change.reviewDecision ?? 'APPROVED',
    mergeable: change.mergeable ?? 'MERGEABLE',
    commits: { nodes: [{ commit: { statusCheckRollup: { state: change.checks ?? 'SUCCESS' } } }] },
  })
  const openChanges = Object.fromEntries(
    Object.keys(changes).map((repo) => [
      repo,
      Array.from({ length: { 'acme/shop': 14, 'acme/studio': 9, 'acme/finder': 5 }[repo] }, (_, index) => {
        const readyAt = now - (QUEUED[repo]?.[index]?.readyFor ?? 2 + chance(repo, index, 'age') ** 3 * 400) * HOUR
        const change = {
          number: 1700 + index * 3,
          title: TITLES[repo][(index * 3 + 1) % TITLES[repo].length],
          author: pick(PEOPLE, repo, index, 'open'),
          readyAt,
          reviewDecision: pick(['APPROVED', 'REVIEW_REQUIRED', 'REVIEW_REQUIRED', 'CHANGES_REQUESTED'], repo, index, 'review'),
          mergeable: index % 6 === 5 ? 'CONFLICTING' : 'MERGEABLE',
          checks: index % 7 === 3 ? 'FAILURE' : 'SUCCESS',
          ...QUEUED[repo]?.[index],
        }
        const approvedAt = readyAt + (now - readyAt) * (0.1 + chance(repo, index, 'approved') * 0.4)
        return { ...change, approvals: change.reviewDecision === 'APPROVED' ? [approvedAt] : [] }
      }),
    ]),
  )

  /** A pull request as the merge queue sees it. It was marked as ready a while after its approval. */
  const queueNode = (repo, change) => {
    const { labels = [], turnAt = null } = change
    const label = (name, time) => ({ __typename: 'LabeledEvent', createdAt: iso(time), label: { name } })
    const readyAt = now - 70 * MINUTE
    return {
      ...pullNode(repo, change),
      labels: { nodes: [READY, ...labels, ...(turnAt ? [IN_TURN] : [])].map((name) => ({ name })) },
      reviews: { nodes: [{ submittedAt: iso(readyAt - 20 * MINUTE) }] },
      timelineItems: { nodes: [label(READY, readyAt), ...(turnAt ? [label(IN_TURN, now - turnAt * MINUTE)] : [])] },
      commits: { nodes: [{ commit: { committedDate: iso(change.readyAt), statusCheckRollup: { state: change.checks } } }] },
    }
  }

  /** A pull request that a bot repaired some hours ago. It holds some of them until somebody reads the change. */
  const repairNode = (repo, change) => {
    const { labels = [], held = labels.includes(HOLD), repairedAt } = change
    const put = (name) => ({ createdAt: iso(repairedAt), actor: { login: 'github-actions' }, label: { name } })
    return {
      ...pullNode(repo, change),
      state: change.mergedAt ? 'MERGED' : 'OPEN',
      labels: { nodes: [...labels, REPAIRED].map((name) => ({ name })) },
      timelineItems: { nodes: [...(held ? [HOLD] : []), REPAIRED].map(put) },
      reviews: { nodes: change.approvedAgainAt ? [{ submittedAt: iso(change.approvedAgainAt), author: { login: 'ada', __typename: 'User' } }] : [] },
    }
  }

  /** The open ones, or some of the ones that were merged in the last days. */
  function repairsOf(q) {
    const repo = q.match(/repo:(\S+)/)[1]
    const found = q.includes('is:open')
      ? openChanges[repo].flatMap((change) => (change.repairedAt ? { ...change, repairedAt: now - change.repairedAt * HOUR } : []))
      : changes[repo]
          .slice(0, 60)
          .flatMap((change, index) =>
            index % 7 === 3
              ? {
                  ...change,
                  held: index % 14 === 3,
                  approvedAgainAt: index % 28 === 3 ? change.mergedAt - HOUR : null,
                  repairedAt: change.mergedAt - (2 + chance(repo, index, 'read') * 14) * HOUR,
                }
              : [],
          )
    return { pageInfo: { hasNextPage: false, endCursor: null }, nodes: found.map((change) => repairNode(repo, change)) }
  }

  /** What the bot wrote in the ones that it could not repair. */
  const triedOf = () => ({
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [20, 90, 200].map((hours) => ({
      comments: {
        nodes: [{ createdAt: iso(now - hours * HOUR), author: { login: 'github-actions' }, body: TRIED }],
      },
    })),
  })

  function search(q) {
    if (q.includes('in:comments')) return triedOf()
    if (q.includes(`label:"${REPAIRED}"`)) return repairsOf(q)
    const repo = q.match(/repo:(\S+)/)[1]
    const [, from, to] = q.match(/(?:merged|created):(?:>=)?([^.\s<]+)?(?:\.\.)?(?:<=)?(\S+)?/)
    const start = from ? Date.parse(from) : 0
    const end = to ? Date.parse(to) + 999 : Infinity
    const within = (time) => time >= start && time <= end
    const found = q.includes('is:merged')
      ? changes[repo].filter((change) => within(change.mergedAt))
      : openChanges[repo].filter((change) => within(change.readyAt - 2 * HOUR))
    return { pageInfo: { hasNextPage: false, endCursor: null }, nodes: found.map((change) => pullNode(repo, change)) }
  }

  function queueOf({ owner, name }) {
    const repo = `${owner}/${name}`
    const nodes = openChanges[repo].filter((change) => change.queued)
    return {
      repository: { ref: { target: { committedDate: iso(changes[repo][0].mergedAt) } }, object: { text: '{}' } },
      search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: nodes.map((change) => queueNode(repo, change)) },
    }
  }

  function graphql({ query, variables }) {
    if (query.includes('merge-queue-state')) return queueOf(variables)
    if (query.includes('issueOrPullRequest')) {
      const repo = `${variables.owner}/${variables.name}`
      const change = [...changes[repo], ...openChanges[repo]].find((item) => item.number === variables.number)
      return { repository: { issueOrPullRequest: change ? pullNode(repo, change) : null } }
    }
    if (query.includes('pullRequests(states:OPEN')) return { repository: { pullRequests: { nodes: [release] } }, search: { nodes: [] } }
    if (query.includes('pullRequests(states:MERGED')) {
      // Each release of Shop is a merge into its main branch, and each merge of Finder is a release.
      const deploys = variables.name === 'shop' ? shopDeploys : finderDeploys
      const nodes = deploys.map((run) => ({ mergedAt: run.created_at, mergeCommit: { oid: run.head_sha } }))
      return { repository: { pullRequests: { nodes } } }
    }
    if (query.includes('contexts(')) {
      const pull = openChanges[`${variables.owner}/${variables.name}`].find((change) => change.number === variables.number)
      const nodes = Array.from({ length: 24 }, (_, index) => ({
        __typename: 'CheckRun',
        databaseId: index + 1,
        name: `Check ${index + 1}`,
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        isRequired: true,
      }))
      if (pull?.checks === 'FAILURE') Object.assign(nodes[0], { name: 'End-to-end tests', conclusion: 'FAILURE' })
      if (pull?.checks === 'PENDING') Object.assign(nodes[0], { name: 'End-to-end tests', status: 'IN_PROGRESS', conclusion: null })
      const contexts = { pageInfo: { hasNextPage: false, endCursor: null }, nodes }
      return { repository: { pullRequest: { commits: { nodes: [{ commit: { statusCheckRollup: { contexts } } }] } } } }
    }
    return { search: search(variables.q) }
  }

  const runs = {
    'deploy.yml': shopDeploys,
    'open-release.yml': [runOf('acme/shop', 710_000, { created_at: release.createdAt, updated_at: release.createdAt, head_sha: release.headRefOid })],
    'production-release.yml': [announced, failedGate],
    'deploy-production.yml': studioDeploys,
    'deploy-on-merge.yml': finderDeploys,
  }

  function compare(repo, from, to) {
    const list = changes[repo]
    const since = shaTimes.get(from) ?? tagTimes.get(from) ?? 0
    const until = shaTimes.get(to) ?? now
    const between = list.filter((change) => change.mergedAt > since && change.mergedAt <= until)
    return {
      status: until === since ? 'identical' : until > since ? 'ahead' : 'behind',
      html_url: `https://github.com/${repo}/compare/${from}...${to}`,
      ahead_by: between.length,
      commits: between.toReversed().map((change) => ({
        sha: change.sha,
        html_url: `https://github.com/${repo}/commit/${change.sha}`,
        parents: [{}],
        author: { login: change.author },
        commit: { message: `${change.title} (#${change.number})`, author: { name: change.author }, committer: { date: iso(change.mergedAt) } },
      })),
    }
  }

  function github(path, query, body) {
    if (path === '/graphql') return { data: graphql(body) }
    const [, repo, rest] = path.match(/^\/repos\/([^/]+\/[^/]+)\/(.+)$/) ?? []
    if (!repo) return null
    const [, file] = rest.match(/^actions\/workflows\/([^/]+)\/runs$/) ?? []
    if (file) {
      const event = query.get('event')
      const found = runs[file].filter((run) => !event || run.event === event)
      return { workflow_runs: found.slice(0, Number(query.get('per_page'))) }
    }
    const [, from, to] = rest.match(/^compare\/(.+?)\.\.\.(.+)$/) ?? []
    if (from) return compare(repo, from, to)
    if (rest === 'pulls') return [{ number: release.number, html_url: release.url, state: 'open', closed_at: null }]
    if (rest === 'releases') return studioReleases.slice(0, Number(query.get('per_page')))
    if (rest === 'actions/artifacts') return { artifacts: [] }
    if (rest === 'actions/artifacts/1/zip') {
      const record = { sha: announced.head_sha, channel: 'C0000000005', thread_ts: `${Math.floor(announcedAt / 1000)}.000100` }
      return zipOf('state.json', JSON.stringify(record))
    }
    const [, run, what] = rest.match(/^actions\/runs\/(\d+)\/(\w+)$/) ?? []
    if (what === 'artifacts') {
      const state = { id: 1, name: 'production-release-state', created_at: announced.updated_at, expired: false }
      return { artifacts: Number(run) === announced.id ? [state] : [] }
    }
    if (what === 'jobs') {
      const steps = [{ name: 'Wait for the service to answer', status: 'completed', conclusion: 'failure' }]
      return { jobs: [{ id: Number(run), name: 'Deploy', status: 'completed', conclusion: 'failure', steps }] }
    }
    if (rest.endsWith('/annotations')) {
      return [{ annotation_level: 'failure', message: 'The new version did not answer in 5 minutes, so the one before it was kept.' }]
    }
    if (rest.endsWith('/status')) return { statuses: [] }
    return null
  }

  const services = {
    'acme-studio': ['studio-web', 'studio-captions', 'studio-export-render'],
    'acme-finder': ['finder-web', 'finder-api'],
  }
  const requests = { 'studio-web': 5200, 'studio-captions': 310, 'studio-export-render': 140, 'finder-web': 1900, 'finder-api': 7400 }
  /** Each task with how often it runs, in minutes, and how many of its last runs failed. */
  const tasks = {
    'acme-studio': [
      { name: 'studio-export-license', every: 60, schedule: '0 * * * *', failing: 4 },
      { name: 'studio-thumbnails', every: 30, schedule: '*/30 * * * *', failing: 0 },
    ],
    'acme-finder': [{ name: 'finder-index-freshness', every: 15, schedule: '*/15 * * * *', failing: 0 }],
  }
  const databases = {
    'acme-shop': [
      { name: 'shop-mysql', version: 'MYSQL_8_4', cpu: 0.34, disk: 0.61 },
      { name: 'shop-mysql-replica', version: 'MYSQL_8_4', cpu: 0.12, disk: 0.61 },
    ],
    'acme-studio': [{ name: 'studio-postgres-production', version: 'POSTGRES_17', cpu: 0.22, disk: 0.48 }],
    'acme-finder': [{ name: 'finder-postgres-production', version: 'POSTGRES_17', cpu: 0.41, disk: 0.35 }],
  }
  const production = (name) => `${name}-production`

  function requestSeries(project, params) {
    const start = Date.parse(params.get('interval.startTime'))
    return services[project].flatMap((name) => {
      const hourly = (share, kind) =>
        Array.from({ length: 24 }, (_, hour) => {
          const end = start + (hour + 1) * HOUR
          const daylight = 0.35 + 0.65 * Math.max(0, Math.sin(((new Date(end).getUTCHours() - 9) / 14) * Math.PI))
          const value = Math.round((requests[name] * daylight * share * (0.8 + chance(name, kind, Math.floor(end / HOUR)) * 0.4)) / 4)
          return { interval: { endTime: iso(end) }, value: { int64Value: String(value) } }
        })
      const series = (kind, share) => ({
        resource: { labels: { service_name: production(name) } },
        metric: { labels: { response_code_class: kind } },
        points: hourly(share, kind),
      })
      return name === 'studio-captions' ? [series('2xx', 0.98), series('5xx', 0.02)] : [series('2xx', 1)]
    })
  }

  const lastRun = ({ every }) => Math.floor(now / (every * MINUTE)) * every * MINUTE

  function google(host, path, query) {
    const project = path.match(/\/projects\/([^/]+)/)?.[1]
    const place = `projects/${project}/locations/us-central1`
    if (host === 'monitoring.googleapis.com') {
      const filter = query.get('filter')
      if (filter.includes('run.googleapis.com')) return { timeSeries: requestSeries(project, query) }
      const kind = filter.includes('/cpu/') ? 'cpu' : 'disk'
      return {
        timeSeries: databases[project].map((database) => ({
          resource: { labels: { database_id: `${project}:${database.name}` } },
          metric: {},
          points: [{ interval: { endTime: iso(now) }, value: { doubleValue: database[kind] } }],
        })),
      }
    }
    if (host === 'sqladmin.googleapis.com') {
      return { items: databases[project].map(({ name, version }) => ({ name, state: 'RUNNABLE', databaseVersion: version })) }
    }
    if (host === 'cloudscheduler.googleapis.com') {
      return {
        jobs: tasks[project].map((task) => ({
          name: `${place}/jobs/${production(task.name)}`,
          schedule: task.schedule,
          timeZone: 'Etc/UTC',
          state: 'ENABLED',
          lastAttemptTime: iso(lastRun(task)),
          httpTarget: { uri: `https://run.googleapis.com/v2/${place}/jobs/${production(task.name)}:run` },
        })),
      }
    }
    if (path.endsWith('/services')) {
      return {
        services: services[project].map((name) => ({
          name: `${place}/services/${production(name)}`,
          updateTime: iso(now - (5 + chance(name, 'updated') * 40) * HOUR),
          terminalCondition: { state: 'CONDITION_SUCCEEDED' },
        })),
      }
    }
    if (path.endsWith('/jobs')) {
      return {
        jobs: tasks[project].map((task) => ({
          name: `${place}/jobs/${production(task.name)}`,
          latestCreatedExecution: {
            createTime: iso(lastRun(task)),
            completionStatus: task.failing > 0 ? 'EXECUTION_FAILED' : 'EXECUTION_SUCCEEDED',
          },
        })),
      }
    }
    const task = tasks[project]?.find(({ name }) => path.endsWith(`/jobs/${production(name)}/executions`))
    if (!task) return null
    return {
      executions: Array.from({ length: 40 }, (_, index) => {
        const time = lastRun(task) - index * task.every * MINUTE
        const result = index < task.failing ? { failedCount: 1 } : { succeededCount: 1 }
        return { createTime: iso(time), completionTime: iso(time + 40_000), ...result }
      }),
    }
  }

  const alert = (minutes, text, over = {}) => ({
    ts: `${Math.floor((now - minutes * MINUTE) / 1000)}.000200`,
    type: 'message',
    bot_id: 'B0000000001',
    text,
    ...over,
  })
  const reacted = (name, who) => ({ reactions: [{ name, count: 1, users: [SLACK[who]] }] })
  const said = (who, minutes, text) => ({ ts: `${Math.floor((now - minutes * MINUTE) / 1000)}.000300`, type: 'message', user: SLACK[who], text })
  const withThread = (message, ...replies) => ({ ...message, reply_count: replies.length, replies })
  const messages = {
    C0000000001: [],
    C0000000002: [
      alert(24, '<https://acme.sentry.io/issues/5501|TypeError>\n```The cart could not be saved because the address is empty```'),
      withThread(
        alert(190, '<https://app.datadoghq.com/monitors/8801|Triggered: [Shop] Payments take longer than 5 seconds>', reacted('eyes', 'ada')),
        said('ada', 184, 'Payments go through, but they are slow. The bank says that it is them, and that it takes them a few hours.'),
        said('grace', 170, `<@${SLACK.ada}> should we tell support?`),
        said('ada', 168, 'Yes, I told them. With <https://github.com/acme/shop/pull/1712|#1712> a slow payment tries again by itself.'),
      ),
      withThread(
        alert(
          26 * 60,
          '<https://acme.sentry.io/issues/5498|RangeError>\n```The invoice has no lines```',
          reacted('white_check_mark', 'grace'),
        ),
        said('grace', 25 * 60, 'Only one invoice, made by hand without lines. I corrected it.'),
      ),
    ],
    C0000000003: [
      withThread(
        alert(
          205,
          '<https://app.datadoghq.com/monitors/8802|Triggered: [Studio] studio-export-license keeps failing>',
          reacted('eyes', 'ada'),
        ),
        said('ada', 200, 'The license of the export expired this morning. New exports wait, and nothing is lost.'),
        said('linus', 190, 'I asked the provider for a new one.'),
      ),
    ],
    C0000000004: [],
  }

  /** The messages of a channel, or one of them with its replies, as Slack gives each. */
  const slack = (method, query) => {
    const channel = messages[query.get('channel')] ?? []
    if (method !== 'conversations.replies') return { ok: true, messages: channel.map(({ replies: _replies, ...message }) => message) }
    const found = channel.find(({ ts }) => ts === query.get('ts'))
    if (!found) return { ok: false, error: 'thread_not_found' }
    const { replies = [], ...message } = found
    return { ok: true, messages: [message, ...replies] }
  }

  /**
   * The open errors. The first number of each list of days is the oldest one, and the last hours are the ones of the last 24.
   * What the list does not say is how Sentry leaves it: a level, a page of its own and how many times since it exists.
   */
  const errors = [
    {
      id: '5501',
      shortId: 'SHOP-WEB-3F',
      project: 'shop-web',
      title: 'TypeError: The cart could not be saved because the address is empty',
      culprit: '/cart/save',
      substatus: 'new',
      days: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9],
      last: 9,
      users: 6,
      seen: 24,
      minutes: 3,
    },
    {
      id: '5312',
      shortId: 'SHOP-ADMIN-21',
      project: 'shop-admin',
      title: 'Error: The order list draws itself again without end',
      culprit: '/orders/:id/edit',
      substatus: 'ongoing',
      days: [6, 11, 9, 2, 0, 14, 21, 18, 12, 3, 1, 26, 34, 31],
      last: 47,
      users: 4,
      seen: 49 * 24 * 60,
      minutes: 12,
      before: 240,
    },
    {
      id: '5177',
      shortId: 'STUDIO-8K',
      project: 'studio',
      title: 'UploadError: The last part of the video did not arrive',
      culprit: 'POST /api/uploads/:id/finish',
      substatus: 'regressed',
      days: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 8],
      last: 11,
      users: 5,
      seen: 80 * 24 * 60,
      minutes: 41,
      before: 65,
      resolved: 20 * 24 * 60,
      back: 27 * 60,
    },
    {
      id: '5420',
      shortId: 'FINDER-2C',
      project: 'finder',
      title: 'TimeoutError: The price service did not answer in 5 seconds',
      culprit: 'search.prices',
      substatus: 'escalating',
      days: [2, 1, 3, 2, 0, 1, 2, 4, 2, 3, 1, 2, 19, 58],
      last: 71,
      users: 0,
      seen: 33 * 24 * 60,
      minutes: 2,
      before: 30,
    },
    {
      id: '5204',
      shortId: 'SHOP-WEB-1A',
      project: 'shop-web',
      title: 'HTTP 403 GET /api/orders/:id',
      culprit: null,
      substatus: 'ongoing',
      days: [1, 0, 2, 1, 0, 0, 1, 1, 0, 2, 0, 1, 0, 1],
      last: 1,
      users: 0,
      seen: 120 * 24 * 60,
      minutes: 300,
      before: 88,
    },
    {
      id: '5230',
      shortId: 'SHOP-WEB-1D',
      project: 'shop-web',
      title: 'ChunkLoadError: Loading a part of the page failed',
      culprit: '/products/:id',
      substatus: 'ongoing',
      days: [0, 1, 0, 0, 1, 0, 0, 2, 0, 0, 1, 0, 0, 0],
      last: 0,
      users: 3,
      seen: 100 * 24 * 60,
      minutes: 3 * 24 * 60,
      before: 41,
    },
    {
      id: '5388',
      shortId: 'STUDIO-7B',
      project: 'studio',
      title: 'LoadError: The small picture of a video could not be loaded',
      culprit: '/projects/:id',
      substatus: 'ongoing',
      days: [15, 18, 17, 16, 19, 18, 16, 17, 20, 18, 19, 17, 21, 14],
      last: 19,
      users: 0,
      seen: 60 * 24 * 60,
      minutes: 40,
      before: 610,
    },
    {
      id: '5391',
      shortId: 'FINDER-1Z',
      project: 'finder',
      title: 'ValueError: The search has only spaces',
      culprit: 'search.parse',
      substatus: 'ongoing',
      days: [0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
      last: 1,
      users: 0,
      seen: 45 * 24 * 60,
      minutes: 20 * 60,
      before: 6,
    },
  ]
  const ago = (minutes) => iso(now - minutes * MINUTE)
  const total = (counts) => counts.reduce((sum, count) => sum + count, 0)
  const issue = ({ id, shortId, project, title, culprit, substatus, days, last, users, seen, minutes, before = 0 }, period) => ({
    id,
    shortId,
    title,
    culprit,
    level: 'error',
    status: 'unresolved',
    substatus,
    permalink: `https://acme.sentry.io/issues/${id}/`,
    project: { slug: project },
    count: String(period === '24h' ? last : total(days)),
    userCount: users,
    firstSeen: ago(seen),
    lastSeen: ago(minutes),
    lifetime: { count: String(before + total(days)), firstSeen: ago(seen), lastSeen: ago(minutes) },
    stats: {
      '14d': days.map((count, day) => [Math.floor((now - (13 - day) * DAY) / 1000), count]),
      '24h': Array.from({ length: 24 }, (_, hour) => [
        Math.floor((now - (23 - hour) * HOUR) / 1000),
        hour === 23 - Math.floor(minutes / 60) ? last : 0,
      ]),
    },
  })

  /** The open errors of a period, or one of them with its history. */
  const sentry = (pathname, query) => {
    const [, id] = pathname.match(/^\/api\/0\/organizations\/acme\/issues\/(\d*)\/?$/) ?? []
    if (id === undefined) return null
    if (id === '') {
      const period = query.get('groupStatsPeriod')
      const since = period === '24h' ? 24 * 60 : 14 * 24 * 60
      return errors
        .filter(({ project, minutes }) => query.getAll('project').includes(project) && minutes < since)
        .map((error) => issue(error, period))
    }
    const error = errors.find((one) => one.id === id)
    if (!error) return null
    const { stats, ...rest } = issue(error)
    const change = (type, minutes) => (minutes ? [{ type, dateCreated: ago(minutes) }] : [])
    return {
      ...rest,
      stats: { '24h': stats['24h'], '30d': stats['14d'] },
      firstRelease: { shortVersion: `${error.project}@4.18.0` },
      lastRelease: { shortVersion: `${error.project}@4.31.2` },
      activity: [
        ...change('set_regression', error.back),
        ...change('set_resolved', error.resolved),
        ...change('first_seen', error.seen),
      ],
    }
  }

  const seconds = (minutes) => Math.floor((now - minutes * MINUTE) / 1000)
  const group = (id, name, team, status, minutes, watches = '*') => ({
    team,
    monitor_id: id,
    monitor_name: name,
    group: watches,
    group_tags: [watches],
    status,
    last_triggered_ts: seconds(minutes),
    last_nodata_ts: status === 'No Data' ? seconds(minutes) : 0,
  })
  const monitors = [
    group(8801, '[Shop] Payments take longer than 5 seconds', 'shop', 'Alert', 190),
    group(8802, '[Studio] studio-export-license keeps failing', 'studio', 'Alert', 205),
    group(8807, '[Finder] Searches wait in line for more than 2 minutes', 'finder', 'Alert', 52, 'queue:prices'),
    group(8810, '[Studio] The nightly backup finished', 'studio', 'No Data', 31 * 60),
  ]
  const alarms = {
    8801: [
      ['error', 190],
      ['ok', 3 * 24 * 60],
      ['error', 3 * 24 * 60 + 25],
    ],
    8807: [
      ['error', 52],
      ['ok', 26 * 60],
      ['error', 26 * 60 + 18],
      ['ok', 50 * 60],
      ['error', 50 * 60 + 11],
    ],
  }

  /** The monitors that are not well, or what happened with one of them. */
  const datadog = (pathname, query, body) => {
    if (pathname === '/api/v1/monitor/groups/search') {
      const groups = monitors
        .filter(({ team }) => query.get('query').includes(`team:${team} `))
        .map(({ team: _team, ...rest }) => rest)
      return { groups, metadata: { page: 0, page_count: 1, per_page: 100, total_count: groups.length } }
    }
    if (pathname !== '/api/v2/events/search') return null
    const [, id] = body.filter.query.match(/@monitor\.id:(\d+)/)
    const parts = monitors.filter((monitor) => String(monitor.monitor_id) === id).map((monitor) => monitor.group)
    return {
      data: (alarms[id] ?? []).map(([status, minutes]) => ({
        attributes: { timestamp: ago(minutes), attributes: { status, monitor_groups: parts } },
      })),
    }
  }

  return { github, google, slack, sentry, datadog }
}

/** The team of the demo, with the turns of the coming weeks already confirmed. */
export function schedule(monday) {
  const person = (id, name, lead = false) => ({ id, name, slackId: SLACK[id], email: `${id}@example.com`, lead })
  return {
    version: 1,
    people: [person('ada', 'Ada Reyes', true), person('grace', 'Grace Lin'), person('linus', 'Linus Berg'), person('margaret', 'Margaret Cole')],
    rotations: [{ from: monday, onCall: ['ada', 'grace', 'linus', 'margaret'], releases: ['linus', 'margaret', 'ada', 'grace'] }],
    confirmed: true,
    covers: [],
    changes: [{ at: `${monday}T12:00:00.000Z`, by: 'Ada Reyes', text: 'Confirmed the order' }],
    sent: [],
    seen: {},
    found: {},
    phones: {
      ada: { number: '+15550100142', timeZone: 'America/New_York' },
      linus: { number: '+15550100177', timeZone: 'Europe/Berlin' },
    },
    calls: null,
  }
}
