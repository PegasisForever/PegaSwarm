# Benchmark runbook

How a Claude Code agent drives one PegaSwarm benchmark ticket through the full pipeline — from Linear ticket creation, through every agentRun, to PR open + report — in one session.

**Goal:** point a fresh Claude Code instance at this file plus one ticket file (e.g. [`saleor-dashboard/SLRD-001-copy-link-order-topnav.md`](saleor-dashboard/SLRD-001-copy-link-order-topnav.md)), and have it run the whole pipeline and write a benchmark report.

This file is the *operational* playbook. The pipeline itself is specified in [`spec/orchestrator.md`](../orchestrator.md) and [`spec/agent-description.md`](../agent-description.md); read those first so the agent-status log lines (`[agent] starting run { name: 'Step 2 UI Design (iter 1)', ... }`) are meaningful.

---

## What this RUNBOOK assumes

You have:

- A devcontainer with this repo at `/workspaces/PegaSwarm` (Node 24 available at `/usr/local/share/nvm/versions/node/v24.16.0/bin/node`, Docker, gh CLI, the Linear/Chrome-DevTools MCP servers loadable via `ToolSearch`).
- A populated `apps/backend/.env` (see § Pre-flight).
- A running ngrok tunnel forwarding the public Linear webhook URL → `localhost:3000/api/linear/webhook`. The tunnel is started by the human, not you — confirm before triggering.
- All compose-network support services already running as pre-built images (`pegasis0/comment-md`, `pegasis0/git-daemon`, `pegasis0/local-deploy`, `pegasis0/logs-drain`, plus `postgres` and `minio`).
- The benchmark worker image (`pegasis0/saleor-dashboard-worker:latest` for saleor-dashboard) already built locally.

The pipeline only needs the **backend** and **workflows** dev servers started — everything else is already running.

---

## High-level shape

1. **Orient** — skim spec (under 5 min reading).
2. **Pre-flight** — verify env, gh auth, services, image, Node 24.
3. **Start dev servers** — backend + workflows, watching for ready signals.
4. **Confirm ngrok with the user.**
5. **Create Linear ticket + post `@pegaswarm` trigger comment.**
6. **Monitor the run** — heartbeat + log-event monitors, logs-drain for per-agent detail.
7. **Answer Router questions when they come** — rewrite localhost URLs, open with chrome-devtools MCP, reply via Linear MCP.
8. **When the PR opens, inspect + write the report.**
9. **Teardown.**

Track progress with `TodoWrite`.

---

## 1. Orient

Read these before doing anything operational:

- [`spec/orchestrator.md`](../orchestrator.md) — top-level pipeline shape (11 steps, iteration counters, the open-questions short-circuit, the Router modes, branch chaining, file lifecycle).
- [`spec/agent-description.md`](../agent-description.md) — per-agent contracts (PRD, UI Design, Tech Plan, reviewers, Router, Task agent, Shallow Review, Deep Review, PR agent).
- The ticket file you'll run (e.g. [`saleor-dashboard/SLRD-001-...md`](saleor-dashboard/SLRD-001-copy-link-order-topnav.md)) and the benchmark suite [`saleor-dashboard/README.md`](saleor-dashboard/README.md) (the per-task answer keys are in there — you'll need them at the end).

You don't need to memorize the design — just enough that lines like `[agent] starting run { hookToken: '086a4...', name: 'Step 2 UI Design (iter 1)', ... }` map to the right step.

---

## 2. Pre-flight verification

Run these in parallel — they have no dependencies. Stop and ask the user if any fails.

```bash
# .env exists + key vars set
ls -la /workspaces/PegaSwarm/apps/backend/.env && \
  grep -E '^(AGENT_IMAGE|PROJECT_GITHUB_URL|LINEAR_API_KEY|LINEAR_WEBHOOK_SECRET|GITHUB_TOKEN|OPENCODE_AUTH|CURSOR_API_KEY|CONTEXT7_API_KEY|POSTGRES_URL|WORKFLOWS_URL|GIT_DAEMON|COMMENT_MD_SERVER_URL|LOGS_DRAIN_URL)=' \
  /workspaces/PegaSwarm/apps/backend/.env | sed 's/=.*$/=<set>/'

# gh CLI authed as the fork owner (PegasisForever for saleor-dashboard)
gh auth status

# Compose services healthy
docker compose -f /workspaces/PegaSwarm/docker-compose.dev.yml ps

# Worker image present (saleor-dashboard example; adapt per benchmark)
docker images pegasis0/saleor-dashboard-worker:latest

# Node 24 install dir name (the v24.<minor>.<patch> directory under nvm).
# The exact patch varies between devcontainer rebuilds — discover it, don't
# hardcode it. § 3 captures this into $NODE24 and uses it in the PATH prefix.
ls /usr/local/share/nvm/versions/node/ | grep '^v24\.'
```

**Required `.env` values for the saleor-dashboard run:**

```
AGENT_IMAGE=pegasis0/saleor-dashboard-worker:latest
PROJECT_GITHUB_URL=PegasisForever/saleor-dashboard
LINEAR_API_KEY=…
LINEAR_WEBHOOK_SECRET=…
GITHUB_TOKEN=…
OPENCODE_AUTH=…
CURSOR_API_KEY=…
CONTEXT7_API_KEY=…
POSTGRES_URL=…
WORKFLOWS_URL=http://localhost:3002
GIT_DAEMON_…=…
COMMENT_MD_SERVER_URL=http://comment-md:3210
LOGS_DRAIN_URL=http://logs-drain:12000
```

`.env` is gitignored — if it's missing, ask the user rather than guessing.

If the worker image is absent, build it with `cd spec/benchmarks/<suite>/<suite>-worker && bash build.sh`. The base `pegasis0/pegaswarm-worker:latest` is pulled automatically on first build.

---

## 3. Start the dev servers

### Node 24 PATH trap (read this — it is the #1 reason runs fail to start)

The default `node` on `PATH` in this devcontainer is Cursor's bundled Node 20, which breaks `@workflow/*` with `ERR_REQUIRE_ESM` / `ERR_UNKNOWN_FILE_EXTENSION ".ts"`. `nvm use 24` is **not reliable** because cursor-server re-injects PATH into subprocesses. Always prefix dev-server commands with the explicit Node 24 PATH.

The exact Node 24 patch version installed under nvm changes between devcontainer rebuilds (you'll see `v24.15.0`, `v24.16.0`, etc.). **Don't hardcode it — discover it.** Use the directory name under `/usr/local/share/nvm/versions/node/` that starts with `v24`. The snippets below capture it into `NODE24` once and reuse:

```bash
NODE24=$(ls /usr/local/share/nvm/versions/node/ | grep '^v24\.' | sort -V | tail -1)
echo "using Node $NODE24"
test -x "/usr/local/share/nvm/versions/node/$NODE24/bin/node" || echo "ERROR: Node 24 not found under nvm"
```

If `NODE24` comes back empty or the test fails, no Node 24 is installed under nvm — stop and tell the user; don't fall back to system `node`.

The prefix to use is then:

```bash
PATH=/usr/local/share/nvm/versions/node/$NODE24/bin:$PATH yarn dev
```

### Start commands

```bash
mkdir -p /tmp/pegaswarm-logs
> /tmp/pegaswarm-logs/backend.log
> /tmp/pegaswarm-logs/workflows.log

# Re-export NODE24 in this shell if you didn't already (or run the discovery
# inline as part of the same command):
NODE24=$(ls /usr/local/share/nvm/versions/node/ | grep '^v24\.' | sort -V | tail -1)

cd /workspaces/PegaSwarm/apps/backend && \
  PATH=/usr/local/share/nvm/versions/node/$NODE24/bin:$PATH \
  nohup yarn dev > /tmp/pegaswarm-logs/backend.log 2>&1 & disown

cd /workspaces/PegaSwarm/apps/workflows && \
  PATH=/usr/local/share/nvm/versions/node/$NODE24/bin:$PATH \
  nohup yarn dev > /tmp/pegaswarm-logs/workflows.log 2>&1 & disown
```

`NODE24` is a shell variable, not an env var the dev servers read — it just keeps the PATH prefix readable. If you split the commands into separate Bash tool calls (no shared shell state), re-run the discovery line at the top of each call.

### Wait for ready signals

Use Bash `run_in_background` with an `until` loop. **Don't** sleep-poll in a foreground loop — you'll wait blind.

```bash
until grep -q "Listening on: http://localhost:3000" /tmp/pegaswarm-logs/backend.log \
   && grep -q "Listening on: http://localhost:3002" /tmp/pegaswarm-logs/workflows.log; do
  sleep 1
done
```

Also confirm Linear adapter init in `backend.log`:

```
[chat-sdk:linear] Linear auth completed { displayName: 'pegaswarm', ... }
```

If `workflows.log` shows a Vercel-Workflow build error like *"You are attempting to use 'node:crypto' which is a Node.js module. Node.js modules are not available in workflow functions"*, a recent commit landed a `node:*` import inside a `"use workflow"` function — that's a separate bug, not a transient. Stop and tell the user; the pipeline can't start until it's fixed.

---

## 4. Confirm ngrok with the user

Use `AskUserQuestion`. Don't trigger the bot until they confirm.

Example:

> Is the ngrok tunnel currently live and pointing at `localhost:3000`? The Linear workspace webhook URL needs to match the active ngrok URL — otherwise the `@pegaswarm` mention won't trigger anything.

Options: "Yes, ngrok is live and Linear webhook matches" / "Wait — let me check".

---

## 5. Create the Linear ticket and trigger

The ticket-file body (everything **below** the YAML frontmatter and the `H1` line) becomes the issue description; the `H1` is the title.

1. **Find the Dev team id:** Linear MCP `list_teams` with `query: "Dev"`.
2. **Create the issue:** Linear MCP `save_issue` with `team: <Dev-team-id>`, `title: <H1>`, `description: <body-after-H1>`.
3. **Post the trigger comment:** Linear MCP `save_comment` with `issueId: <new-issue-id>`, `body: "@pegaswarm please pick this up."`

Mentioning `@pegaswarm` **in the description does not trigger anything** — only mentions in a *comment* match the regex (`/@pegaswarm/i` in [apps/backend/src/linear/bot.ts:22](../../apps/backend/src/linear/bot.ts#L22)).

Within ~10 seconds you should see:

- Backend log: `new message linear:<channelId>`
- Linear bot: 👀 reaction on your comment, plus a thread reply `:loading: Initializing....`
- Backend log: `[agent] starting run { hookToken: '<32-hex-md5>', name: 'Step 1 PRD (iter 1)', ... }`

If you don't see `new message linear:` within ~30s, the ngrok tunnel isn't reaching backend — confirm with the user.

If the bot replies `:x: Failed to start the run.\n> <reason>` immediately, surface the reason — workflows server is likely down or misconfigured. Restart it if appropriate, or stop and ask the user.

**Old failed runs leave no resume path.** If a run errors out (`[agent] run failed`, `[Workflow] Error while running workflow`), post a fresh `@pegaswarm` comment to start a new run. There is no "retry" — the dead workflow can't be resumed.

---

## 6. Monitor the run

The pipeline runs over ~tens of minutes per ticket. Don't sit and tail by hand — set up two persistent monitors and let event notifications wake you up. The harness automatically re-engages you when a Monitor event fires; you don't need to poll.

### 6a. The two-Monitor pattern

Set up both at the start of the run:

**Heartbeat monitor** — fires every 10 min so you do a periodic progress sweep even when the pipeline is quiet:

```js
Monitor({
  description: "10-min heartbeat for <ticketId>",
  command: "while true; do sleep 600; echo \"heartbeat: $(date -u +%H:%M:%SZ)\"; done",
  timeout_ms: 3600000,
  persistent: true,
})
```

**Pipeline-events monitor** — fires on every interesting log line (new agentRun, failure, comment-md/local-deploy URL posted, reviewer verdict, PR open):

```js
Monitor({
  description: "<ticketId> key pipeline events",
  command: "tail -F /tmp/pegaswarm-logs/backend.log /tmp/pegaswarm-logs/workflows.log 2>/dev/null | grep -E --line-buffered \"new message|\\[agent\\] starting run|\\[agent\\] run failed|\\[agent\\] resuming workflow hook with error|\\[Workflow\\] Error|comment-md|local-deploy|BLOCKER|verdict|pull request|gh pr create\"",
  timeout_ms: 3600000,
  persistent: true,
})
```

Stop both with `TaskStop` when the PR opens or the run aborts.

**Why two:** the events monitor is push-driven (your real signal); the heartbeat is the safety net in case events go silent — it forces a periodic look. `CronCreate` is unreliable for this — it only fires when the REPL is idle, and the harness's idleness detection misses wake windows. Use Monitor.

### 6b. Per-agent detail via logs-drain

The harness streams each agentRun's status text and the cursor stdout to `logs-drain`. The key is the **MD5-hashed hookToken** that appears in `backend.log` (32 hex chars per agentRun). To pull the latest activity for a specific agentRun:

```bash
# From inside the devcontainer (raw JSON, oldest first)
curl -sS http://logs-drain:12000/api/logs/<hookToken> | jq -r '.logs[].message' | tail -50

# Browser (auto-refresh every 10s, clickable URLs, substring filter):
# http://localhost:12000/logs/<hookToken>
```

Use this when the events monitor shows an agentRun has been running for a while and you want to know what it's actually doing inside.

The Linear thread message also reflects current status — the bot edits its `:loading: …` reply as agents progress, complete, or fail. If the Linear message stops updating but the container is still running, check logs-drain.

### 6c. Per-heartbeat progress check

Every time the heartbeat fires (and any time you're curious), run a quick sweep:

```bash
echo "=== backend tail ===" ; tail -20 /tmp/pegaswarm-logs/backend.log
echo "=== container ==="    ; docker ps --filter ancestor=pegasis0/saleor-dashboard-worker:latest --format "{{.Names}}\t{{.Status}}"
echo "=== CPU/MEM ==="      ; docker stats --no-stream --format "{{.Name}} CPU={{.CPUPerc}} MEM={{.MemUsage}}" \
                              $(docker ps -q --filter ancestor=pegasis0/saleor-dashboard-worker:latest) 2>/dev/null
echo "=== workload inside container ==="
for c in $(docker ps -q --filter ancestor=pegasis0/saleor-dashboard-worker:latest); do
  docker exec $c bash -c "ps -eo etime,pcpu,args --sort=-pcpu 2>/dev/null | grep -E 'cursor-sdk|pnpm|yarn|tsx |node \\./node_modules|vite|storybook' | grep -v grep | head -8"
done
```

Plus a logs-drain tail for the *current* hookToken to see what the agent is actually saying.

### 6d. Stuck-agent detection

The pipeline is push-driven; nothing polls. "Stuck" means **all four** at once:

1. No new backend.log lines for 10+ min.
2. Container CPU < 1% sustained.
3. No new files in the agent workdir:
   ```bash
   docker exec <container> bash -c \
     "find /home/kasm-user/*-*-*-*-*/ -mmin -10 -type f -not -path '*/node_modules/*' -not -path '*/.git/*'"
   ```
4. logs-drain hasn't gained new lines for the current hookToken.

If all four hold, note it. **Don't kill the container without asking the user** — the agent's working state lives inside it.

---

## 7. URL rewriting (every time you see a localhost link)

Agents post URLs as `http://localhost:<port>/<path>`. Those are the **public** addresses for the human approver. To open them with the chrome-devtools MCP from *inside* this devcontainer or *across containers*, you have to rewrite the host to the compose alias:

| Posted (public, keep verbatim in artifacts) | Use instead (from devcontainer / docker network) |
|---|---|
| `http://localhost:3210/…` (comment-md) | `http://comment-md:3210/…` |
| `http://localhost:11000/…` (local-deploy) | `http://local-deploy:11000/…` |
| `http://localhost:12000/…` (logs-drain)  | `http://logs-drain:12000/…` |
| `http://localhost:9000/…` (minio)         | `http://minio:9000/…` |

Path / query / UUID stay identical. Port stays the same. Only the hostname changes.

For an actual browser on the host (the user's screen), the published `localhost:<port>` forms work — docker-compose exposes the ports there.

---

## 8. Answer Router questions

The Router (Mode B inline approval gate at step 6, Mode A escalations when it can't self-resolve from the codebase, Mode C on errors) posts a `comment-md` URL to the Linear thread when it needs a human.

Workflow:

1. **Spot the new comment:** Linear MCP `list_comments` with `issueId: <DEV-NN>`. The new top-level or threaded comment from `PegaSwarm` will contain a `comment-md` URL.
2. **Rewrite per § 7.**
3. **Open with the chrome-devtools MCP:** `mcp__chrome-devtools__new_page` + `mcp__chrome-devtools__take_screenshot` + `mcp__chrome-devtools__take_snapshot`. The snapshot is usually the best signal — it includes the structured a11y tree.
4. **Read the question(s)** the Router prepared. For an approval gate, the page typically shows the PRD, the long-living Storybook URL, the tech plan, and the Router's report.
5. **Reply via Linear MCP `save_comment`:**
   - For approval gates: `parentId: <router-comment-id>`, `body: "approve"` (or `ok` / `lgtm` / `ship`).
   - For Mode A info questions: answer plainly, one question per paragraph.
   - For Mode C error escalations: choose `raise-cap` (with a positive integer) / `abort` / `loop-back` (with `jumpTo`) — the Router prompt tells you the schema.
6. **Wait** for the workflow to resume. The events monitor will fire when the next agentRun starts.

---

## 9. When the PR opens

Backend log emits `gh pr create` output / the PR URL; the Linear bot posts the URL into the thread. Pull it down and inspect:

```bash
gh pr view <PR#> --repo <owner>/<repo> --json title,body,additions,deletions,changedFiles,files
gh pr diff <PR#> --repo <owner>/<repo>
```

The PR is from the working branch on the fork (e.g. `PegasisForever/saleor-dashboard`).

Stop the monitors and the dev servers:

```bash
TaskStop the two Monitor tasks
pkill -f "nitro dev"
pkill -f "yarn dev"
pkill -f "dotenvx.*nitro"
```

If you want to keep the worker containers for forensics, leave them. Otherwise:

```bash
docker ps -aq --filter ancestor=pegasis0/saleor-dashboard-worker:latest | xargs -r docker rm -f
```

Confirm with the user before mass-removing containers.

---

## 10. Write the report

Compare what happened to the per-task answer key in the benchmark suite README (e.g. [`saleor-dashboard/README.md`](saleor-dashboard/README.md) § "Per-task answer key"). The answer key lists, per ticket:

- Code-readable vs human-only questions.
- Files likely touched.
- Failure modes to watch for.

For the report, cover:

- **Question quality** — decision-shaped vs essay-shaped. 3-6 questions is the sweet spot. 1 catch-all "what do you want?" is a failure mode, as is 15 granular yes/no questions.
- **Code-reading vs asking** — did the agent ask a human something it could have learned by reading the codebase? Did it silently assume something a human should have decided? (The latter is fatal per the suite README.)
- **Provenance** — answers in the PRD tagged `source: human` vs `source: agent`. An agent claiming `source: human` without an actual human answer is a fatal failure.
- **Per-step iteration counts + wall-clock** — get from the Linear thread status line and from `git log` on the working branch.
- **Files touched** — match against "Files likely touched" in the answer key. Diff scope tight?
- **PR quality** — would a contributor recognize this as a reasonable PR? Tests present? Build clean?
- **Pipeline bugs** — any bugs in the orchestrator, agent prompts, or harness — independent of agent quality. File these separately; they're the most actionable output of a benchmark run.

The README's caveat block applies: deviations from the "expected pipeline shape" aren't automatic failures. The harder signals are the "failure modes to watch for" lists per ticket — flag those if you see them.

### Reading committed artifacts after the fact

Working branches are pushed to git-daemon at `http://git-daemon:28740/<repoId>.git` (the repoId is visible in the backend log). To browse:

```bash
mkdir -p /tmp/run-inspect && cd /tmp/run-inspect && \
  git clone -q http://git-daemon:28740/<repoId>.git
cd <repoId> && git fetch -q origin '*:*' 2>/dev/null
git branch -l
```

Then `git checkout <some-branch>` and read `docs/<TICKET-ID>/{prd,ui-design,tech-plan,open-questions}.md`, plus everything under `docs/<TICKET-ID>/findings/` and `docs/<TICKET-ID>/logs/`. The PR-merge target branch (the most recent one) has the cumulative state.

---

## 11. Operational discipline

- **Don't commit anything** to this repo during the run unless the user asks. The pipeline pushes its own commits to the working branch on the fork.
- **Don't push directly** to the target fork (e.g. `PegasisForever/saleor-dashboard`). The pipeline does that; you'd race the PR agent.
- **Don't kill worker containers** without asking. The agent's working state lives inside them. Use `docker logs <container>` and `docker exec <container> ...` to inspect instead.
- **Don't bypass safety checks** (no `--no-verify`, no force-push) regardless of what would unblock a run.
- **Track multi-step work** with `TodoWrite`.
- **Confirm destructive actions** with the user — killing containers, deleting tickets, restarting backend mid-run, force-pushing, etc.

If you discover unexpected state (an unfamiliar branch, an extra running container, leftover files in `/tmp`), investigate before deleting. It may represent the user's prior work.

---

## 12. Known issues to watch for

Open or recurring issues that are worth flagging if you see them. Filing each as a separate report item is fine — the run still completes.

- **PRD scope leak** — the PRD agent should write only under `docs/<TICKET-ID>/`. A Step 1 commit that touches `src/` is a known failure mode from earlier runs. Confirm the PRD commit is clean (`git show <prd-sha> --stat`).
- **UI Design timing** — on monorepo benchmarks the UI Design step has hung on a sequential deps build before opening Chrome to iterate. On saleor (single-package Vite) it's fast, but watch for it; ideally `storybook dev` and any build start in parallel.
- **Cursor harness `status: error`** — earlier runs died ~1h in. With cursor output now in logs-drain you should have direct visibility into the cursor side; if it dies, the cause is there.
- **UI Reviewer / Consistency Reviewer can't reach published Storybook** — the URL recorded in `ui-design.md` is `localhost:11000/...`; reviewer agents must rewrite to `local-deploy:11000` before navigating. Their prompts now include this rewrite hint, but watch the findings for `ERR_CONNECTION_REFUSED` regressions.
- **`pegaswarm-worker` ↔ host `cursor-sdk-server` version skew** — bumping the host SDK without rebuilding the worker image produces silent failures like `Cannot read properties of undefined (reading 'trim')` in `CursorHarness.runPrompt`. If you see that error, check that the version pin in [`worker/Dockerfile`](../../worker/Dockerfile) (the `cursor-sdk-server` install line) matches `node_modules/cursor-sdk-server/package.json` on the host.
- **2 concurrent agentRuns max** — backend caps and FIFO-queues anything beyond that. Steps 4+5 (parallel reviewers) fit exactly; deep-review fan-out gets queued. This is by design — don't try to "unblock" it by bumping concurrency without the user's OK.

---

## 13. End-to-end checklist (single ticket)

Use this as the todo skeleton:

- [ ] Read spec/orchestrator.md + spec/agent-description.md + ticket file + benchmark README
- [ ] Pre-flight verification (env, gh, services, image, Node 24)
- [ ] Start backend + workflows; both ready signals seen; Linear auth completed
- [ ] Confirm ngrok with user
- [ ] Create Linear ticket (Dev team) + post `@pegaswarm` trigger comment
- [ ] Confirm bot reacted 👀 + posted `:loading: Initializing....` + `[agent] starting run` in backend.log
- [ ] Arm heartbeat + pipeline-events monitors
- [ ] Wait through prototype loop (steps 1-6). Answer any Router questions per § 8.
- [ ] Wait through implementation loop (steps 7-8a/8b).
- [ ] Wait through deep review (step 9) + Router post-deep-review (step 10).
- [ ] PR opened (step 11). Inspect via `gh pr view` + `gh pr diff`.
- [ ] Write the report comparing to the answer key.
- [ ] Stop monitors, dev servers; confirm container cleanup with user.

Total wall-clock varies per ticket — small tickets (SLRD-001) ~30-60 min through prototype, several hours to PR; medium tickets longer.

---

## 14. Quick-reference: tools you will use

Loaded via `ToolSearch` at session start (the harness lists them as deferred):

- `TodoWrite` — track the checklist above.
- `Monitor` / `TaskStop` — the two-Monitor wake pattern.
- `Bash` (with `run_in_background`) — start dev servers, ready loops, progress sweeps, git inspection.
- `Read` / `Edit` / `Write` — only if asked (typically you're operating, not patching).
- `AskUserQuestion` — confirm ngrok before triggering, confirm any destructive action.
- `mcp__linear-server__list_teams` / `save_issue` / `save_comment` / `list_comments` — ticket + Router-answer flow.
- `mcp__chrome-devtools__new_page` / `navigate_page` / `take_screenshot` / `take_snapshot` — opening comment-md URLs and (occasionally) the published Storybook to verify a Router question.
- `ToolSearch` — load any of the above on demand.
