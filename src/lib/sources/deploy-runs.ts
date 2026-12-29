import { mapLimit } from '../http.ts'
import { addRuns, graphql, workflowRuns, type RunList, type WorkflowRun } from './github-client.ts'

const HOUR = 3_600_000
const HISTORY = 100
const COMMITS_AT_ONCE = 20
const QUESTIONS_AT_ONCE = 3

interface Merge {
  sha: string
  at: string
}

const MERGES = `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){pullRequests(states:MERGED,baseRefName:$branch,first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{mergedAt mergeCommit{oid}}}}}`

async function mergesInto(repo: string, branch: string): Promise<Merge[]> {
  const [owner, name] = repo.split('/')
  const { repository } = await graphql<{
    repository: { pullRequests: { nodes: { mergedAt: string; mergeCommit: { oid: string } | null }[] } }
  }>(MERGES, { owner, name, branch })
  return repository.pullRequests.nodes.flatMap(({ mergedAt, mergeCommit }) =>
    mergeCommit ? [{ sha: mergeCommit.oid, at: mergedAt }] : [],
  )
}

interface Suite {
  status: string
  conclusion: string | null
  branch: { name: string } | null
  creator: { login: string } | null
  workflowRun: {
    databaseId: number
    event: string
    createdAt: string
    updatedAt: string
    url: string
    displayTitle: string
    workflow: { resourcePath: string }
  } | null
}

/** Some commits have over a thousand suites. The one that the merge started is among the first. */
const SUITES = `checkSuites(first:50){nodes{status conclusion branch{name} creator{login} workflowRun{databaseId event createdAt updatedAt url displayTitle workflow{resourcePath}}}}`

/** The runs of a workflow that some commits had in a branch, as the commits tell it. */
async function runsOfCommits(repo: string, file: string, branch: string, shas: string[]): Promise<WorkflowRun[]> {
  const [owner, name] = repo.split('/')
  const commits = shas.map((sha, index) => `c${index}:object(oid:${JSON.stringify(sha)}){... on Commit{${SUITES}}}`)
  const { repository } = await graphql<{ repository: Record<string, { checkSuites: { nodes: Suite[] } }> }>(
    `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${commits.join(' ')}}}`,
    { owner, name },
  )
  return Object.entries(repository).flatMap(([key, { checkSuites }]) =>
    checkSuites.nodes.flatMap(({ status, conclusion, branch: ranIn, creator, workflowRun: run }) =>
      run && ranIn?.name === branch && run.workflow.resourcePath.endsWith(`/${file}`)
        ? [
            {
              id: run.databaseId,
              event: run.event,
              status: status.toLowerCase(),
              conclusion: conclusion?.toLowerCase() ?? null,
              created_at: run.createdAt,
              updated_at: run.updatedAt,
              head_sha: shas[Number(key.slice(1))] as string,
              html_url: run.url,
              display_title: run.displayTitle,
              actor: creator,
            },
          ]
        : [],
    ),
  )
}

/** The merges that never started the workflow. */
const withoutRun = new Set<string>()

/**
 * The runs that deploy a branch, with the newest first. GitHub's list of the runs of a branch can leave some out for days, and
 * without a release the changes in it seem to have reached production in a later one. So each merge that is not in the list is
 * asked for its own runs. When that fails nothing is given, because a list with holes looks like a good one.
 */
export async function deployRuns(repo: string, file: string, branch: string): Promise<WorkflowRun[]> {
  const list: RunList = { repo, file, limit: HISTORY, filter: `branch=${branch}` }
  const [runs, merges] = await Promise.all([workflowRuns(list), mergesInto(repo, branch)])
  const listed = new Set(runs.map((run) => run.head_sha))
  const start = runs.at(-1)?.created_at ?? ''
  const keyOf = ({ sha }: Merge) => `${repo}/${file}/${branch}/${sha}`
  const unlisted = merges.filter((merge) => merge.at >= start && !listed.has(merge.sha) && !withoutRun.has(keyOf(merge)))
  const groups = Array.from({ length: Math.ceil(unlisted.length / COMMITS_AT_ONCE) }, (_, index) =>
    unlisted.slice(index * COMMITS_AT_ONCE, (index + 1) * COMMITS_AT_ONCE).map(({ sha }) => sha),
  )
  const leftOut = (await mapLimit(groups, QUESTIONS_AT_ONCE, (shas) => runsOfCommits(repo, file, branch, shas))).flat()
  const found = new Set(leftOut.map((run) => run.head_sha))
  for (const merge of unlisted) {
    // The run of a merge starts in seconds, so an older one without a run is not asked again.
    if (!found.has(merge.sha) && Date.now() - Date.parse(merge.at) > HOUR) withoutRun.add(keyOf(merge))
  }
  if (leftOut.length === 0) return runs
  console.warn(`GitHub left ${leftOut.length} of the runs of ${file} in ${repo} out of its list`)
  return addRuns(list, leftOut)
}
