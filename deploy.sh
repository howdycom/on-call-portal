#!/usr/bin/env bash
# Puts the portal on Cloud Run, behind the Google sign-in. docs/deploy.md has the first steps.
#
#   ./deploy.sh plan   say what would change, and change nothing
#   ./deploy.sh        build the current commit of main and publish it, asking before each change
set -euo pipefail
cd "$(dirname "$0")"

# A path from the terraform folder, or a full one.
VALUES=${PORTAL_TFVARS:-portal.tfvars}
tf() { terraform -chdir=terraform "$@"; }
# What Terraform works out from the values, without the image that is still not known.
value() { tf console -var-file="$VALUES" -var=image=none <<<"$1" | tr -d '"'; }

mode=${1:-deploy}
[[ "$mode" == plan || "$mode" == deploy ]] || { sed -n '2,5s/^# \{0,1\}//p' "$0" >&2; exit 1; }

commit=$(git rev-parse --verify HEAD)
tf init -input=false >/dev/null
project=$(value var.project)
image="$(value local.images):$commit"

if [[ "$mode" == plan ]]; then
  tf plan -var-file="$VALUES" -var="image=$image"
  exit
fi

if ! git diff --quiet "$commit" -- deploy.sh scripts/check-release-ci.mjs terraform; then
  echo "Commit the changes in deploy.sh, terraform and the CI check first." >&2
  exit 1
fi
node scripts/check-release-ci.mjs "$commit"

# The image needs a place before the service can use it.
if ! gcloud artifacts repositories describe "$(value var.name)" --location="$(value var.region)" --project="$project" >/dev/null 2>&1; then
  tf apply -var-file="$VALUES" -var="image=$image" -target=google_artifact_registry_repository.images
fi
if ! gcloud artifacts docker images describe "$image" --project="$project" >/dev/null 2>&1; then
  source=$(mktemp -d "${TMPDIR:-/tmp}/on-call-portal-deploy.XXXXXXXX")
  trap 'rm -rf "$source"' EXIT
  git --no-replace-objects archive "$commit" | tar -xf - -C "$source"
  gcloud builds submit "$source" --tag="$image" --project="$project"
fi
tf apply -var-file="$VALUES" -var="image=$image"
