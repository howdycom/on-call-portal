#!/bin/sh
set -eu

if [ "${1-}" != success ]; then
  echo "Required job checks ended with ${1:-no result}." >&2
  exit 1
fi
