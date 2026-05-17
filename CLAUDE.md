# Node version

This repo requires Node 24 (`engines.node: ">=24"` in [package.json](package.json)).

In this devcontainer, the default `node` on `PATH` resolves to Cursor's bundled Node 20, which breaks `@workflow/*` (and any other ESM-only deps loaded via `createRequire`) with `ERR_REQUIRE_ESM`. Node 24 lives at `/usr/local/share/nvm/versions/node/v24.15.0/bin/node`.

Before running `yarn dev`, `yarn build`, `yarn test`, or any script in [apps/backend](apps/backend), activate Node 24:

```bash
source /usr/local/share/nvm/nvm.sh && nvm use 24
```

Or prefix one-off commands: `PATH=/usr/local/share/nvm/versions/node/v24.15.0/bin:$PATH yarn dev`.

# Before finishing

Always run `yarn type-check-lint` at the repo root before reporting a task complete, and fix anything it surfaces.
