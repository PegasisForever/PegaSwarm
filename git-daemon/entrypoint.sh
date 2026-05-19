#!/bin/sh
# Clone the repo on first run, fetch latest on every subsequent run,
# then hand off (exec) to git daemon so it becomes PID 1 and gets signals.
set -eu

: "${REPO_URL:?REPO_URL is required (e.g. owner/repo or https://github.com/owner/repo)}"
: "${GH_TOKEN:?GH_TOKEN is required (GitHub token with read access to the repo)}"

REPO_DIR="${REPO_DIR:-/srv/repos}"
REPO_NAME="$(basename "$REPO_URL" .git)"
BARE="${REPO_DIR}/${REPO_NAME}.git"

mkdir -p "$REPO_DIR"

# Let plain `git` authenticate to github.com using the token.
# `gh` reads GH_TOKEN from the environment, so this helper needs no secrets on disk.
git config --global credential.helper '!gh auth git-credential'

if [ -d "$BARE" ]; then
  echo "[startup] Found existing repo at $BARE — fetching latest from GitHub..."
  # NOTE: this force-updates local branches to match GitHub (GitHub wins).
  if git -C "$BARE" fetch --prune origin '+refs/heads/*:refs/heads/*'; then
    echo "[startup] Fetch complete."
  else
    echo "[startup] WARNING: fetch failed — serving the existing local copy as-is."
  fi
else
  echo "[startup] Cloning $REPO_URL into $BARE (bare)..."
  gh repo clone "$REPO_URL" "$BARE" -- --bare
  echo "[startup] Clone complete."
fi

echo "[startup] Starting git daemon on :9418 (serving $REPO_DIR)"
exec git daemon \
  --reuseaddr \
  --verbose \
  --informative-errors \
  --base-path="$REPO_DIR" \
  --export-all \
  --enable=receive-pack \
  "$REPO_DIR"