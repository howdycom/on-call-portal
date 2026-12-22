import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const workflow = '.github/workflows/ci.yml'
const gate = 'Unit coverage gate'

/** The GitHub repository of an address of Git, as in "acme/on-call-portal". */
export function repositoryOf(address) {
  const [, repository] = address.trim().match(/^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/) ?? []
  if (!repository) throw new Error('The origin of this copy is not a GitHub repository.')
  return repository
}

const reader = (repository) => (path) =>
  JSON.parse(execFileSync('gh', ['api', `repos/${repository}/${path}`], { encoding: 'utf8' }))

export function verifyReleaseCI(sha, repository, request = reader(repository)) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Supply a full commit SHA.')
  if (request('git/ref/heads/main').object?.sha !== sha) {
    throw new Error(`Deploy the current main commit from ${repository}.`)
  }

  const { workflow_runs: runs } = request(`actions/workflows/ci.yml/runs?head_sha=${sha}&branch=main&event=push&per_page=100`)
  const latest = runs
    .filter((run) =>
      run.head_sha === sha &&
      run.head_branch === 'main' &&
      run.event === 'push' &&
      run.head_repository?.full_name === repository &&
      run.path === workflow)
    .sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt)[0]
  if (latest?.status !== 'completed' || latest.conclusion !== 'success') {
    throw new Error(`No successful latest main push CI run for ${sha}.`)
  }

  const { jobs } = request(`actions/runs/${latest.id}/attempts/${latest.run_attempt}/jobs`)
  const required = jobs.filter((job) => job.name === gate)
  if (required.length !== 1 || required[0].head_sha !== sha ||
      required[0].status !== 'completed' || required[0].conclusion !== 'success') {
    throw new Error(`CI run ${latest.id} has no successful ${gate} for ${sha}.`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sha = process.argv[2]
    verifyReleaseCI(sha, repositoryOf(execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' })))
    console.log(`GitHub Actions coverage gate passed for ${sha}.`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
