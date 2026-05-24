# Benchmark runbook

How to run one of the benchmark tickets in [`spec/benchmarks/`](.) end-to-end against the PegaSwarm pipeline.

This complements the per-suite README (e.g. [`saleor-dashboard/README.md`](saleor-dashboard/README.md)) which is the spec for what each ticket is testing. Read this RUNBOOK when you actually want to *do a run* and watch it execute.

## One-time setup (do once per environment)

### 1. Build the worker image

The pipeline runs each agentRun in a `pegasis0/saleor-dashboard-worker:latest` container. That image is built from [`saleor-dashboard/saleor-dashboard-worker/`](saleor-dashboard/saleor-dashboard-worker/) and is **not** pre-pulled from any registry. Build it locally:

```bash
cd spec/benchmarks/saleor-dashboard/saleor-dashboard-worker
bash build.sh
```

Verify it exists:

```bash
docker images pegasis0/saleor-dashboard-worker:latest
```

Without this, agentRuns fail with `(HTTP code 404) no such container - No such image: pegasis0/saleor-dashboard-worker:latest`.

### 2. Backend env points at the benchmark

In [`apps/backend/.env`](../../apps/backend/.env):

```
AGENT_IMAGE=pegasis0/saleor-dashboard-worker:latest
PROJECT_GITHUB_URL=PegasisForever/saleor-dashboard
```

### 3. Public webhook URL

Linear webhooks need a public URL pointing at `localhost:3000/api/linear/webhook`. The setup here uses an ngrok tunnel kept running externally — confirm it's up and that the Linear "Webhook URL" in the workspace settings matches the current ngrok URL before triggering a run.

(If you're seeing the bot post `:loading: Initializing....` in the Linear thread after you mention @pegaswarm, the tunnel is working.)

### 4. Docker-compose services

The stack in [`docker-compose.dev.yml`](../../docker-compose.dev.yml) must be up: `db`, `comment-md`, `git-daemon`, `minio` (+ `minio-init`), `local-deploy`. From the devcontainer, services are reachable by their compose hostnames (e.g. `http://comment-md:3210`, `http://local-deploy:11000`).

## Per-run setup

### Start backend + workflows

**Critical:** `node` on the default `PATH` in this devcontainer is Cursor's bundled Node 20, which breaks `@workflow/*` with `ERR_UNKNOWN_FILE_EXTENSION ".ts"`. You MUST prepend Node 24 explicitly — `nvm use 24` is unreliable because the IDE-injected PATH wins inside `nohup`-spawned subprocesses.

```bash
mkdir -p /tmp/pegaswarm-logs
> /tmp/pegaswarm-logs/backend.log
> /tmp/pegaswarm-logs/workflows.log

cd apps/backend && \
  PATH=/usr/local/share/nvm/versions/node/v24.15.0/bin:$PATH \
  nohup yarn dev > /tmp/pegaswarm-logs/backend.log 2>&1 &
disown

cd apps/workflows && \
  PATH=/usr/local/share/nvm/versions/node/v24.15.0/bin:$PATH \
  nohup yarn dev > /tmp/pegaswarm-logs/workflows.log 2>&1 &
disown
```

### Ready signals

Both servers log a `➜ Listening on:` line when ready:

```bash
until grep -q "Listening on: http://localhost:3000" /tmp/pegaswarm-logs/backend.log \
   && grep -q "Listening on: http://localhost:3002" /tmp/pegaswarm-logs/workflows.log; do
  sleep 1
done
```

You also want this in the backend log before triggering — it confirms the Linear adapter initialized:

```
[chat-sdk:linear] Linear auth completed { botUserId: '…', displayName: 'pegaswarm', … }
```

### Confirm docker-hostname reachability

```bash
curl -sS -o /dev/null -w "comment-md: %{http_code}\n" http://comment-md:3210/
curl -sS -o /dev/null -w "local-deploy: %{http_code}\n" http://local-deploy:11000/
```

Both should return `200`. (`db` returns `000` because Postgres doesn't speak HTTP — that's normal.)

## Trigger a run

### Create the ticket

Take the body from a benchmark ticket file (e.g. `saleor-dashboard/SLRD-NNN-*.md`) — strip the YAML frontmatter; the H1 line becomes the issue title; everything else is the description. Create the issue in the **Dev** team via Linear MCP `save_issue`.

### Trigger by mention

Mentioning `@pegaswarm` *in the description doesn't trigger* the bot; you have to post a comment. The trigger is the regex `/@pegaswarm/i` in any new comment body (see [`apps/backend/src/linear/bot.ts:22`](../../apps/backend/src/linear/bot.ts#L22)):

```
@pegaswarm please pick this up.
```

Within a few seconds, the bot should:

1. React 👀 to your mention.
2. Post a thread-reply: `:loading: Initializing....`
3. Backend log emits `new message linear:<channelId>`.
4. Backend log emits `[agent] starting run { hookToken: 'agent:wrun_…', name: 'Step 1 PRD (iter 1)', … }`.

## Monitor the run

### Tail both logs

```bash
tail -F /tmp/pegaswarm-logs/backend.log /tmp/pegaswarm-logs/workflows.log
```

Lines worth watching for:

| Substring | Means |
|---|---|
| `new message linear:` | Webhook fired (Linear → backend) |
| `[agent] starting run` | A new agentRun is spawning a container |
| `[agent] creating sandbox` | Docker container starting up |
| `[agent] run failed:` | Container or agent crashed — read the surrounding lines |
| `[agent] resuming workflow hook with error` | The agent's failure is being propagated to the workflow |
| `[Workflow] Error while running workflow` | Workflow itself errored — pipeline run is dead |
| `Status:` / `status:` | Status updates pushed to Linear |
| `comment-md` / `local-deploy` | A link was generated; you'll need to rewrite it (see below) |
| `BLOCKER` / `verdict:` | A reviewer finding |

### Watch for stuck agents

The pipeline is push-driven (webhook + hook resumes); nothing polls. An "agent stuck and not responding" looks like: no new log lines for a long time, no Linear comments updating, but the container is still up. Two reliable checks:

```bash
# Are any benchmark containers still running?
docker ps --filter ancestor=pegasis0/saleor-dashboard-worker:latest --format "{{.ID}} {{.Names}} {{.Status}}"

# What's the most recent log line on each server?
stat -c '%y' /tmp/pegaswarm-logs/backend.log /tmp/pegaswarm-logs/workflows.log
```

If a container's `Status` is `Up 30+ minutes` for a single agentRun without log activity, it's stuck. Verify with the running KasmVNC desktop (port 6901 inside the container) — see what the agent is actually doing.

### URL rewriting for posted links

PegaSwarm posts links like `http://localhost:3210/abc` (comment-md) and `http://localhost:11000/path` (local-deploy). Those resolve to localhost from inside the agent's container — they don't work from the devcontainer. Rewrite to compose hostnames before opening with chrome-devtools MCP:

| Posted | Use instead |
|---|---|
| `http://localhost:3210/…` | `http://comment-md:3210/…` |
| `http://localhost:11000/…` | `http://local-deploy:11000/…` |

The path/query stays identical.

### Answer questions

The Router posts a comment-md link to the Linear thread when it needs human approval. Workflow:

1. Receive the link in the Linear thread.
2. Rewrite as above.
3. Open with chrome-devtools MCP (`new_page` + `take_screenshot`).
4. Read the questions.
5. Reply in the Linear thread with answers (or "approve" / "ok" / etc. depending on the prompt).
6. Watch the workflow resume.

## When the PR is opened

Backend log will emit lines around opening the PR (look for `gh pr create` output, `pull request`, or the PR agent's status update). On the Linear side, the bot posts the PR URL to the thread.

Verify the PR on the fork: `https://github.com/PegasisForever/saleor-dashboard/pulls`.

## Teardown

```bash
pkill -f "nitro dev"
pkill -f "yarn dev"
pkill -f "dotenvx.*nitro"
# Cleanup any leftover agent containers
docker ps -aq --filter ancestor=pegasis0/saleor-dashboard-worker:latest | xargs -r docker rm -f
```

## Known gotchas

- **Node 20 PATH trap.** As above — always prefix yarn dev with the explicit Node 24 PATH.
- **Image not built.** The `pegasis0/saleor-dashboard-worker:latest` image must be built locally before any run.
- **Webhook tunnel.** ngrok URL changes between sessions unless you have a reserved domain — re-point Linear if you see no `new message` log line after mentioning @pegaswarm.
- **Mention in description doesn't count.** Only mentions inside *comments* trigger `onNewMessage`.
- **Old failed runs leave no resume path.** If a run errors out, post a fresh @pegaswarm comment to start a new run (the existing workflow is dead, not retryable).
