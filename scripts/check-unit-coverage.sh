#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

snapshot=$(mktemp -d "${TMPDIR:-/tmp}/on-call-portal-check.XXXXXXXX")
trap 'rm -rf "$snapshot"' EXIT
case "${1:-}" in
  index)
    git -c core.whitespace=blank-at-eol,blank-at-eof,space-before-tab diff --cached --check
    git checkout-index --all --ignore-skip-worktree-bits --prefix="$snapshot/"
    ;;
  *)
    commit=$(git rev-parse --verify "${1:?Pass index or a commit SHA}^{commit}")
    git -c core.whitespace=blank-at-eol,blank-at-eof,space-before-tab show --format= --check "$commit"
    git archive "$commit" | tar -xf - -C "$snapshot"
    ;;
esac

# Commit hooks may inherit an alternate Git index and worktree.
while IFS= read -r variable; do
  unset "$variable"
done < <(git rev-parse --local-env-vars)

cd "$snapshot"
expected=$(cat .nvmrc)
actual=$(node -p 'process.versions.node')
if [[ "$actual" != "$expected" ]]; then
  echo "Node $expected is required for this snapshot (found $actual). Run nvm use." >&2
  exit 1
fi

npm ci --prefer-offline --no-audit --no-fund
npm run lint
npm run test:gates
npm run test:coverage
