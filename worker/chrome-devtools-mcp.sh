#!/bin/sh
set -e

NODE_HOME="/home/kasm-user/.local/lib/node24"
CACHE_DIR="$HOME/.cache/chrome-devtools-mcp"
ENTRY="$CACHE_DIR/node_modules/chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js"

if [ ! -f "$ENTRY" ]; then
  mkdir -p "$CACHE_DIR"
  PATH="$NODE_HOME/bin:$PATH" "$NODE_HOME/bin/npm" \
    --prefix "$CACHE_DIR" \
    install --omit=dev --no-audit --no-fund --silent chrome-devtools-mcp@latest >&2
fi

exec "$NODE_HOME/bin/node" "$ENTRY" "$@"
