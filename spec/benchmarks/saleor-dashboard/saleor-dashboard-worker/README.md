# Saleor Dashboard Worker Docker Image

`pegasis0/saleor-dashboard-worker:latest`

A specialization of [`pegasis0/pegaswarm-worker:latest`](../../../worker) pre-configured for agents working on the [saleor/saleor-dashboard](https://github.com/saleor/saleor-dashboard) codebase for [this benchmark suite](..).

## What it adds on top of the base worker

- **Node 24** — installed system-wide from NodeSource's apt repo (`/usr/bin/node`). The base bundles a portable install at `~/.local/lib/node24/` but reserves it for the chrome-devtools-mcp wrapper; this image installs a separate system Node so `node` / `npm` / `npx` / `pnpm` are on the default `PATH` for everyone else.
- **pnpm 10.28.2** — enabled and activated via Corepack, matching saleor-dashboard's `package.json` pin.

Saleor Dashboard is a frontend-only single-app repo (Vite + React 18 + TypeScript + Storybook 10) and talks to a remote Saleor GraphQL endpoint; no Postgres or other database client is needed at the worker level. The schema files are committed at the pinned SHA (`schema-main.graphql`, `schema-staging.graphql`), so `pnpm run generate` works offline.

Everything else (Chrome, Docker-in-Docker, MCP tools, `gh`, etc.) is inherited from the base.

## Build

```bash
cd spec/benchmarks/saleor-dashboard/saleor-dashboard-worker
bash build.sh             # build only
bash build.sh --push      # build + push to Docker Hub
```
