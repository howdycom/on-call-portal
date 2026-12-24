import { graphql } from './github-client.ts'

export interface CheckNode {
  __typename: string
  databaseId?: number
  name?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  /** When a check run finished, and when a commit status was written. */
  completedAt?: string | null
  createdAt?: string
  isRequired: boolean
}

export interface Check {
  name: string
  node: CheckNode
  outcome: string
}

interface CheckPage {
  repository: {
    pullRequest: {
      commits: {
        nodes: {
          commit: {
            statusCheckRollup: {
              contexts: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: CheckNode[] }
            } | null
          }
        }[]
      }
    }
  }
}

const CHECKS = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{databaseId name status conclusion completedAt isRequired(pullRequestNumber:$number)} ... on StatusContext{context state createdAt isRequired(pullRequestNumber:$number)}}}}}}}}}}`

/** Every check of the last commit of a pull request. */
export async function readChecks(repo: string, number: number): Promise<CheckNode[]> {
  const [owner, name] = repo.split('/')
  const nodes: CheckNode[] = []
  let after: string | null = null
  do {
    const page: CheckPage = await graphql<CheckPage>(CHECKS, { owner, name, number, after })
    const contexts = page.repository.pullRequest.commits.nodes[0]?.commit.statusCheckRollup?.contexts
    nodes.push(...(contexts?.nodes ?? []))
    after = contexts?.pageInfo.hasNextPage ? contexts.pageInfo.endCursor : null
  } while (after)
  return nodes
}

/** GitHub lists every attempt of a check, so only the newest one of each name counts. */
export function newestChecks(nodes: CheckNode[]): Check[] {
  const newest = new Map<string, CheckNode>()
  for (const node of nodes) {
    const name = node.name ?? node.context ?? ''
    const known = newest.get(name)
    if (!known || (node.databaseId ?? 0) >= (known.databaseId ?? 0)) newest.set(name, node)
  }
  return [...newest.entries()].map(([name, node]) => ({
    name,
    node,
    outcome:
      node.__typename === 'CheckRun' ? (node.status === 'COMPLETED' ? (node.conclusion ?? '') : 'PENDING') : (node.state ?? ''),
  }))
}

export const requiredChecks = async (repo: string, number: number): Promise<Check[]> =>
  newestChecks(await readChecks(repo, number)).filter(({ node }) => node.isRequired)

const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED'])

const RUNNING = new Set(['PENDING', 'EXPECTED'])

export const runningIn = (checks: Check[]): string[] => checks.flatMap(({ name, outcome }) => (RUNNING.has(outcome) ? [name] : []))

/** The queue tries again a check that was cancelled, so that one is not a failure. */
export const failedIn = (checks: Check[]): string[] => checks.flatMap(({ name, outcome }) => (FAILED.has(outcome) ? [name] : []))
