# Testing and coverage

On-call Portal is one npm package. Vitest counts all executable application modules under `src/`, including modules tests never import. Statements, branches, functions, and lines must each reach 100%. There are no application coverage exclusions. Tests and build and enforcement tooling live outside the application source inventory. The suite runs as one job without shards.

Run `nvm use`, `npm ci`, and `npm run test:coverage`. CI includes the coverage summary and uploads available reports on failed runs as well. Run `node scripts/check-test-mocks.mjs --base origin/main` to check the test-double inventory. When removing a legacy test double, regenerate the inventory with `node scripts/check-test-mocks.mjs --write-baseline` and inspect the diff for removals only. A new external boundary replacement should identify the provider and exercise the real first-party wrapper. Tests use synthetic fixtures and isolated storage.

Install the local checks from the repository root.

```sh
git config core.hooksPath .githooks
```

Pre-commit tests the index. Pre-push tests each distinct commit at the tip of a pushed ref. Both check Git whitespace formatting on the relevant diff, verify the pinned runtime, install from the snapshot lockfile, lint, and run full unit coverage in a temporary copy.

## Required GitHub check

Require **Unit coverage gate** from GitHub Actions in the ruleset for `main`. Require pull requests and either require branches to be up to date before merging or use the merge queue so checks cover the proposed merge tree. Apply the rule without bypass for normal merges and retain any existing required checks. The workflow runs for all pull requests, merge groups, and pushes to `main`.

## The demo

`npm run test:gates` also runs the real sources of the portal against the made-up company of the demo, without any network. A new request that `demo/company.mjs` cannot answer fails there.

The tests of the copilot ask that same company, through `connect` in `demo/network.mjs`. They only write by hand what Claude and the Google sign-in answer.

## Deployments

`./deploy.sh` requires the checked-out commit to match the remote `main` head and its latest trusted main-push CI run to have passed the coverage gate. The script submits an archive of that commit to Cloud Build. `./deploy.sh plan` changes nothing.
