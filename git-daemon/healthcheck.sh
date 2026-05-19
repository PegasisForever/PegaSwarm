#!/bin/sh
# Healthy = the daemon answers a real git-protocol request and the repo
# is exported. `git ls-remote` does an upload-pack info-refs round trip.
set -eu

: "${REPO_URL:?}"
REPO_NAME="$(basename "$REPO_URL" .git)"

git ls-remote "git://127.0.0.1:9418/${REPO_NAME}.git" >/dev/null 2>&1