# Twenty Worker Docker Image

`pegasis0/twenty-worker:latest`

A specialization of [`pegasis0/pegaswarm-worker:latest`](../../../worker) pre-configured for agents working on the [twentyhq/twenty](https://github.com/twentyhq/twenty) codebase for [this benchmark suite](..).

## What it adds on top of the base worker

- **Node 24** — installed system-wide from NodeSource's apt repo (`/usr/bin/node`). The base bundles a portable install at `~/.local/lib/node24/` but reserves it for the chrome-devtools-mcp wrapper; this image installs a separate system Node so `node` / `npm` / `npx` are on the default `PATH` for everyone else.
- **Yarn 4.13.0** — enabled and activated via Corepack, matching Twenty's `package.json` pin.
- **`postgresql-client`** — `psql` for interacting with the Postgres container Twenty spins up via docker-compose for local dev / tests.

Everything else (Chrome, Docker-in-Docker, MCP tools, `gh`, etc.) is inherited from the base.

## Build

```bash
cd spec/benchmarks/twenty-worker
bash build.sh             # build only
bash build.sh --push      # build + push to Docker Hub
```
