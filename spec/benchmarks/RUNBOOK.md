# Benchmark runbook

How a Claude Code agent drives one PegaSwarm benchmark ticket through the full pipeline. This file is the *operational* playbook — focused on the traps and counterintuitive bits a fresh Claude Code agent cannot figure out on its own. Standard operating bits (how to read a file, how to use Linear MCP, how to write a report) are intentionally left out — defer to your judgment.

**Goal:** point a fresh Claude Code instance at this file plus one ticket file (e.g. [`saleor-dashboard/SLRD-001-...`](saleor-dashboard/)) and have it run the whole pipeline and write a benchmark report.

---

## High-level shape

1. **Orient** on the pipeline spec.
2. **Pre-flight** — env, services, image, Node 24.
3. **Start dev servers** — backend + workflows.
4. **Confirm ngrok with the user.**
5. **Create Linear ticket + post `@pegaswarm` trigger comment.**
6. **Monitor** with two persistent monitors; use logs-drain for per-agent detail.
7. **Answer Router questions** when they come.
8. **PR opens → inspect → write the report.**
9. **Teardown.**
10. **Update this runbook with anything you discovered.**

Track progress with TodoWrite.

---

## 1. Orient

Read these before doing anything operational:

- [`spec/orchestrator.md`](../orchestrator.md) — pipeline shape (steps, iteration counters, open-questions short-circuit, Router modes, branch chaining, file lifecycle).
- [`spec/agent-description.md`](../agent-description.md) — per-agent contracts.
- The ticket file you'll run and the per-suite README — it contains the **per-task answer key** you need at report time. Don't memorize the spec; just enough to map `[agent] starting run { name: 'Step 2 UI Design (iter 1)', ... }` lines to the right step.

---

## 2. Pre-flight

Verify in parallel (env vars, gh auth, compose service health, worker image, Node 24 install). The compose stack should already be up; only backend + workflows need to be started by you. Required env keys live in [`apps/backend/.env`](../../apps/backend/.env) and [`apps/workflows/.env`](../../apps/workflows/.env). If `.env` is missing, ask the user — don't guess.

If the worker image is absent, the suite directory has a `build.sh` for it.

---

## 3. Start the dev servers

### Node 24 PATH trap (the #1 reason runs fail to start)

The default `node` on `PATH` in this devcontainer resolves to Cursor's bundled Node 20, which breaks `@workflow/*` with `ERR_REQUIRE_ESM` / `ERR_UNKNOWN_FILE_EXTENSION ".ts"`. `nvm use 24` is **not reliable** — cursor-server re-injects `PATH` into subprocesses. **Always prefix dev-server commands with an explicit Node 24 PATH.**

The exact Node 24 patch version varies between devcontainer rebuilds. Discover it under `/usr/local/share/nvm/versions/node/` (the directory starting with `v24`); don't hardcode. If discovery returns empty, stop and ask — don't fall back to system `node`.

Backend listens on `:3000`, workflows on `:3002`. Wait for "Listening on" lines plus `[chat-sdk:linear] Linear auth completed` before triggering.

If `workflows.log` shows *"You are attempting to use 'node:crypto' which is a Node.js module. Node.js modules are not available in workflow functions"*, a recent commit landed a `node:*` import inside a `"use workflow"` function — separate bug, not a transient. Stop and tell the user.

### Re-enqueued zombie runs on restart

On every workflows-server restart, you may see `[world-postgres] Re-enqueued 1 active run(s) on startup` for a run that died in a prior session (e.g. the worker container was removed). Vercel-Workflow's recovery loop re-enqueues anything in `pending`/`running` and there's no automatic fail-out on dead hook targets. The zombie won't break the new run but adds noise. If it's annoying, cancel it manually via the world's `events.create(runId, { eventType: "run_cancelled" })` API.

---

## 4. Confirm ngrok with the user

The Linear workspace webhook URL has to match the active ngrok URL or the `@pegaswarm` mention will reach no one. Use `AskUserQuestion`. Don't trigger until they confirm.

---

## 5. Create the Linear ticket and trigger

Walk steps 1 → 5 in order on every benchmark trigger (fresh or re-trigger). Steps 2 + 3 are the **pipeline reads from one GitHub surface and writes to another** preflight — skipping either silently produces wrong-state runs (see § 12 entries on cross-run state leakage and git-daemon refresh auth). Don't paraphrase the commands; copy them verbatim, substitute the placeholders, run as-is.

### Step 1 — Create the issue, capture identifiers

Create the Linear issue from the ticket file (body = everything below frontmatter + H1; H1 = title). **`@pegaswarm` in the description does NOT trigger anything** — only mentions in a *comment* match the bot's regex in [apps/backend/src/linear/bot.ts](../../apps/backend/src/linear/bot.ts). Don't post the comment yet — preflight first.

Capture three values for the rest of the steps:

```bash
TARGET_SHA="<target_commit_sha from ticket frontmatter>"  # e.g. 45b5cef8f4ddd1d99d7a2a497bb055d6bb3f2634
REPO="<org>/<fork>"                                       # e.g. PegasisForever/saleor-dashboard (= PROJECT_GITHUB_URL value)
GIT_BRANCH="pegaswarm/<dev-NN>-<slug>"                    # the BOT'S view of Linear's gitBranchName — see § 12 entry on per-user gitBranchName; for fresh tickets the bot uses `pegaswarm/...`, NOT `pega/...`
```

### Step 2 — Reset BOTH GitHub surfaces to `target_commit_sha`

Two surfaces leak. Reset both, every time, no exceptions:

- **Fork `main`** — load-bearing; the pipeline reads it. `createGitDaemonRepoStep` clones `PROJECT_GITHUB_URL` and initializes the working branch from `main`'s `HEAD`. If a prior PR merged into fork `main`, the Planning agent will conclude "Implementation status: Already shipped" and emit verification-only tasks. (Discovered 27d.)
- **Fork working branch** (`${GIT_BRANCH}`) — the PR agent pushes here at the end. If stale content sits on it from a prior cycle, that content gets shipped on top of the agent's new commits. (Discovered 27c.)

```bash
# Reset fork main (the surface the pipeline reads)
gh api repos/${REPO}/git/refs/heads/main -X PATCH -f sha=${TARGET_SHA} -F force=true
# Reset the working branch (the surface the PR agent pushes to)
gh api repos/${REPO}/git/refs/heads/${GIT_BRANCH} -X PATCH -f sha=${TARGET_SHA} -F force=true \
  || gh api repos/${REPO}/git/refs -X POST -f ref=refs/heads/${GIT_BRANCH} -f sha=${TARGET_SHA}
# Verify — both must equal ${TARGET_SHA}
gh api repos/${REPO}/branches/main --jq '.commit.sha'
gh api repos/${REPO}/branches/${GIT_BRANCH} --jq '.commit.sha'
```

If verify shows anything other than `TARGET_SHA` on either surface, stop — re-run the reset, don't proceed.

### Step 3 — Refresh git-daemon's cached repo

git-daemon caches a `.git` per `github_url` (UUIDv5-keyed) under `/repos/<UUID>.git`. Its `refresh_repo` path **silently fails with `invalid credentials`** for existing repos (see § 12) and serves stale `head_sha`. Delete the cached repo so the next `createGitDaemonRepoStep` does a fresh clone:

```bash
# 1. Ask the management API; the returned head_sha reveals whether the cache is stale
curl -s -X POST http://git-daemon:28741/repos -H "Content-Type: application/json" \
  -d "{\"github_url\": \"${REPO}\"}" | python3 -m json.tool
# 2. If head_sha != ${TARGET_SHA}, delete the cached repo by its repo_id from step 1
docker exec pegaswarm-git-daemon-1 rm -rf /repos/<repo_id-from-step-1>.git
# 3. Re-create — fresh clone path works (different code path from refresh)
curl -s -X POST http://git-daemon:28741/repos -H "Content-Type: application/json" \
  -d "{\"github_url\": \"${REPO}\"}" | python3 -m json.tool
# head_sha must now equal ${TARGET_SHA}
```

If step 3's final `head_sha` still doesn't match, stop — investigate before triggering. Common causes: fork `main` got reset back to the merged state by an automated process between Step 2 and Step 3 (unlikely but possible), or the rm targeted the wrong UUID.

### Step 4 — Post the `@pegaswarm` trigger comment

Now post the trigger comment on the issue (e.g. `@pegaswarm please implement this`). Within ~10 s you should see `new message linear:…` and `[agent] starting run` in `backend.log`. If not within ~30 s, ngrok isn't reaching backend — confirm with the user.

**Old failed runs cannot be retried.** A run that errored (`[agent] run failed`, `[Workflow] Error while running workflow`) has no resume path — post a fresh `@pegaswarm` comment to start a new run.

### Step 5 — Operational notes

- **Move tear-down tickets back to Backlog (not Canceled)** so they stay re-triggerable. Useful for benchmark iteration even though cross-run caching isn't currently effective — see next bullet.
- **The agentRun cache currently only helps within a single workflow run, not across re-triggers.** The cache key in [`apps/backend/src/agent/agent-run-cache.ts:39-45`](../../apps/backend/src/agent/agent-run-cache.ts#L39-L45) includes `repoId` (random UUID per `createGitDaemonRepoStep` call) and `initBranch` (random UUID per prior step's output branch), both of which differ across re-triggers of the same ticket. A re-trigger of an identical-body ticket still pays full price for every step. Cache hits within a workflow run only when an agent run is retried (e.g. classifier-removal on a transient `ECONNREFUSED`). Fix candidate: drop `repoId` and `initBranch` from `executionInputsFromRequest`; `repoHeadSha` already captures content identity.

### Failure signatures that mean Step 2 or Step 3 was skipped

Watch for these during the run — they're confirmation that the preflight didn't take effect:

- The PRD's first H2 says **"Implementation status: Already shipped"** → Step 2 (fork main reset) was skipped, OR Step 3 (git-daemon refresh) was skipped and the daemon served the pre-reset cached SHA.
- Deep-review reviewers cite code paths the working branch never touched (e.g. `getShareableOrderUrl` when the agent's diff uses `window.location.href`) → same root cause.
- Copilot flags duplicate / pre-existing files in the PR that don't appear in the deep-reviewer input diff → Step 2's working-branch reset was skipped.

If any of these fire, stop the run via § 11's standing authorization, redo § 5 steps 2 + 3, then re-trigger.

---

## 6. Monitor

The pipeline runs over tens of minutes per ticket. **Don't tail by hand.**

### Persistent-monitor pattern

Arm three persistent Monitors at the start of the run:

- **Heartbeat** — emits every 10 min so you do a periodic progress sweep even when the pipeline is quiet.
- **Pipeline events** — emits on every interesting log line (new agentRun, run failed, hook resume with error, Workflow Error, comment-md / local-deploy URL posted, BLOCKER, verdict, PR open).
- **Linear-question events** — emits when the question-thread HTTP API creates a new Linear thread on behalf of the Planning agent (direct human questions at step 1), the Router (Mode A approval gates, Mode B error escalations), or the PR agent. This is the highest-priority wake — the agent is now blocking on a reply, so latency to your answer directly extends the run. Grep `backend.log` for `[HTTP] createQuestionThread session=` (the form confirms the Linear post succeeded; see [`apps/backend/src/routes/question-threads.ts`](../../apps/backend/src/routes/question-threads.ts) for all the log shapes if you want to extend the grep). The agent-side caller is the `external-communications` CLI baked into the worker image; the cursor MCP path is no longer used for question threads. **Inverse signal:** if Router Mode A returns `proceed` (you'll see the pipeline advance past Step 4 to Step 5 Task Creation) but the question-thread monitor never fired, the agent silently bypassed the approval gate — pull its hookToken from `backend.log` and inspect logs-drain for repeated `external-communications create-question-thread … → exit 1` retries (the silent-bypass signature from [SLRD-001-run-2026-05-27.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27.md)).

Stop all three with `TaskStop` when the PR opens or the run aborts.

**Don't use `CronCreate` for this** — it only fires when the REPL is idle, and the harness's idleness detection misses wake windows. Monitor's stdout-line-as-event semantics is the right primitive.

### Per-agent detail via logs-drain

The harness streams each agentRun's status text and the cursor stdout to logs-drain, keyed by the **MD5-hashed hookToken** that appears in `backend.log` (32 hex chars per agentRun). Pull with `curl http://logs-drain:12000/api/logs/<hookToken>` from inside the devcontainer; or open `http://localhost:12000/logs/<hookToken>` in a browser for an auto-refreshing view.

The Linear thread message also reflects current status — the bot edits its `:loading: …` reply as agents progress. If the Linear message stops updating but the container is still running, logs-drain is the deeper view.

### Stuck-agent definition (don't be trigger-happy)

"Stuck" means **all four** at once, sustained:

1. No new `backend.log` lines for 10+ min.
2. Container CPU < 1%.
3. No new files in the agent workdir (`find /home/kasm-user/*-*-*-*-*/ -mmin -10 ...` inside the container).
4. logs-drain hasn't gained new lines for the current hookToken.

If all four hold, **note it but do not kill the container without asking the user** — the agent's working state lives inside it.

---

## 7. URL rewriting (every time you see a localhost link)

Agents post `http://localhost:<port>/...` URLs — those are public addresses for the human approver. To open them with chrome-devtools MCP from *inside* the devcontainer or *across containers*, rewrite the hostname to the compose alias. Path / query / UUID / port stay identical; only the hostname changes.

| Posted (public, keep verbatim in artifacts) | Use instead (from devcontainer / docker network) |
|---|---|
| `http://localhost:3210/…` (comment-md) | `http://comment-md:3210/…` |
| `http://localhost:11000/…` (local-deploy) | `http://local-deploy:11000/…` |
| `http://localhost:12000/…` (logs-drain)  | `http://logs-drain:12000/…` |
| `http://localhost:9000/…` (minio)         | `http://minio:9000/…` |

For a browser on the host (the user's screen), the published `localhost:<port>` forms work — compose exposes the ports there.

---

## 8. Answer Router / Planning / PR questions

Three agents post to Linear when they need a human:
- **Planning agent** (step 1) — direct human questions for uncertainty that survives the decision threshold.
- **Router** — Mode A inline approval gate at step 4, Mode B error escalations (iteration cap, BLOCKED, harness failure).
- **PR agent** (step 9) — post-merge clarifications.

Spot new comments via Linear MCP; open `comment-md` URLs with chrome-devtools MCP after § 7 rewriting (the structured a11y snapshot is usually higher-signal than the screenshot); reply via Linear MCP. For approval gates, reply with `approve` / `ok` / `lgtm` / `ship` in a thread reply on the Router's comment. For direct Planning info questions, answer plainly. For Mode B error escalations, the Router's prompt lists the schema (`raise-cap` / `abort` / `loop-back`).

The events monitor will fire when the workflow resumes.

---

## 9. PR opens

The PR is from the working branch on the fork. Inspect with `gh pr view <PR#>` and `gh pr diff <PR#>`. Then stop monitors and dev servers. **Confirm with the user before mass-removing worker containers** — they may want them for forensics.

---

## 10. Write the report

Per-task answer keys live in each benchmark suite's `README.md` (e.g. [`saleor-dashboard/README.md`](saleor-dashboard/README.md)). The README's caveat block applies — deviations from the "expected pipeline shape" aren't automatic failures, but the "failure modes to watch for" lists are the harder signals.

Cover at minimum: question quality, code-reading vs asking, provenance (`source: human` vs `source: agent`), per-step iteration counts + wall-clock, files touched vs answer key, PR quality, and pipeline bugs (file these separately — they're the most actionable output of a benchmark run).

### Reading committed artifacts after the fact

Working branches are pushed to git-daemon at `http://git-daemon:28740/<repoId>.git`. The repoId is visible in the backend log; clone, fetch all branches, check out the most recent one. Cumulative state is under `docs/<TICKET-ID>/`.

### Always read per-agent execution logs — use parallel sub-agents, one per iteration

Per-agent logs live under `docs/<TICKET-ID>/logs/NNN-step-X-agent-name.md` (one file per agentRun, numerically prefixed by sequence). They are the **highest-signal data** for diagnosing pipeline-level failures — not just the polished artifacts. Each log contains structured sections: `## Summary`, `## Files / sections inspected`, `## Considered then dropped` (reversals, near-misses), `## Dead ends and retries`.

**Pattern: one Explore sub-agent per iteration, all spawned in one message so they run in parallel.** Each sub-agent reads its iteration's 6–7 log files and reports back ≤ 300 words. Spawn template (adapt iteration N and file list per the actual run):

```js
Agent({
  description: "Iter N per-agent log review",
  subagent_type: "Explore",
  prompt: `Read the per-agent execution logs for **iteration N** of <TICKET-ID> and extract signals that would help diagnose <specific failure mode>.

Files to read:
- /tmp/run-inspect/<repoId>/docs/<TICKET-ID>/logs/NNN-step-1-prd.md
- /tmp/run-inspect/<repoId>/docs/<TICKET-ID>/logs/NNN-step-2-ui-design.md
- ... (other steps for this iteration)

Context: <one-sentence framing — what you're trying to explain>.

Extract:
1. What each source agent considered then dropped.
2. What reviewers considered then dropped — near-misses, severity upgrades.
3. Load-bearing assumptions later iterations had to revisit.
4. New terminology entering this iteration (locale IDs, phase-tag wording).
5. Dead ends / retries showing prompt-level friction.

Report back in ≤ 300 words. Plain prose, no tables. Lead with the 2-3 biggest signals.`
})
```

Notes:

- **Spawn all iteration agents in one message** so they run concurrently. Cuts wall-clock from N × per-agent time to one per-agent time.
- **Skip iterations where the source agent didn't re-run.** PRD usually only runs in iter 1 and after a `jumpTo: prd` loop-back. Omit non-existent paths rather than asking the sub-agent to handle missing files.
- **Use Explore (not general-purpose)** — pure-read, faster, cheaper.
- **Share a single Context sentence across all sub-agents** so their reports compose into one coherent story.
- **"Newly entered terminology" is load-bearing for runaway loops.** When a prototype loop won't converge, terminology drift across artifacts is often the cause — see [`saleor-dashboard/reports/SLRD-001-run-2026-05-25.md`](saleor-dashboard/reports/SLRD-001-run-2026-05-25.md) Bug 4 for a worked example where this pass produced 3 of 7 bugs.

### For failed runs: also recover logs-drain traces for every agentRun that never committed

On-branch artifacts under-represent what a failed run produced. Reviewers finalize + commit at the **end** of their cursor session — if the workflow dies mid-fan-out (typically Step 7's `Promise.all` blast radius — see § 12), most reviewers' findings vanish from the merged history. Even reviewers that successfully committed+pushed lose visibility because the Router never runs to merge their branches; their work sits on orphan refs in git-daemon nobody knows about.

**Recovery procedure:**

1. From `backend.log`, extract every `Step 7 ...` (or other failed-phase) `[agent] starting run { ... hookToken: 'X', name: 'Y' ... }` block. Build a `{hookToken → name}` map.
2. For each hookToken: `curl http://logs-drain:12000/api/logs/<hookToken> > /tmp/run-inspect/logs-drain/<name>.json`. Each file is JSON of `{key, logs: [{id, ts, message}]}` where `message` is one cursor event (assistant text, tool call, thinking trace).
3. The **final assistant message** in each log contains a JSON block with `verdict`, `mechanicalChecks`, `findingsPath` — this is the reviewer's intended commit. The rest of the log captures sub-agent fan-out, off-spec behaviours, and intermediate findings that wouldn't otherwise survive.
4. Also check git-daemon for orphan reviewer branches: `cd /tmp/run-inspect/<repoId>; git branch -r --sort=-committerdate | head -20`. Branches with commits dated after the workflow crash time are reviewer-pushed orphans — `git checkout origin/<branch>` and look under `docs/<TICKET-ID>/findings/deep-review/pass-001/` for committed-but-unmerged findings files.
5. Spawn parallel Explore sub-agents to read the logs-drain dumps (one per angle pair, or one per area — about 4 sub-agents covers 12 reviewers), with explicit framing as "find pipeline-bug signals, not just verdict quality." This pass typically surfaces 3-5 substantive findings the on-branch artifacts miss.

[SLRD-001-run-2026-05-26c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26c.md) is a worked example — its first draft (on-branch only) described the run as "code is production-ready" because only 1 reviewer's pass-with-WARNING was visible. The logs-drain recovery pass surfaced a real BLOCKER finding the run had caught and lost, fundamentally changing the report's conclusion.

---

## 11. Operational discipline

- **Don't commit to this repo during the run** unless the user asks. The pipeline pushes its own commits to the working branch on the fork.
- **Don't push directly** to the target fork. The pipeline does that; you'd race the PR agent.
- **Don't kill worker containers** without asking — the agent's working state lives inside them.
- **Don't bypass safety checks** (`--no-verify`, force-push, etc.).
- **Confirm destructive actions** with the user — killing containers, restarting backend mid-run, force-pushing, etc.

If you discover unexpected state (an unfamiliar branch, an extra container, leftover files in `/tmp`), investigate before deleting. It may represent the user's prior work.

### Standing authorization: stop the pipeline yourself when you detect a loop

The default conservatism above ("ask before destructive actions") is overridden by this rule when the pipeline is **actively wasting compute or polluting the Linear thread in a self-perpetuating loop**. In that case, **stop the pipeline immediately without asking**:

1. `TaskStop` the three persistent monitors (pipeline events, Linear questions, heartbeat).
2. `TaskStop` the backend + workflows dev server background tasks.
3. Cancel the in-flight Linear ticket via Linear MCP (`save_issue` with `state: Canceled`) so the workflows-side zombie doesn't try to resume on next session.
4. Tell the user what loop you detected, how many cycles, and that you've stopped. Don't ask for confirmation; that authorization is this section.
5. Proceed to logs-drain recovery + report writing per § 10.

**Loop signatures to act on (any of these, on its own, is enough):**

- **PR-agent ↔ Mode B auto-loop** — ≥ 3 consecutive `Step 9 PR · invocation N` agentRun starts where each is followed by a `Router · Mode B · Escalation`, with no human reply between them on the Linear thread (only auto-resolutions from the Mode B agent). The Mode B prompt is supposed to wait for human input; if it's self-resolving, the pipeline is spinning. See [SLRD-001-run-2026-05-26e.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26e.md) Bug 1.
- **Mode B agent auto-resolves a Linear question without a human reply** — direct evidence of the Bug 1 `pending`-mis-interpretation. Even ONE auto-resolution is enough to stop and investigate; don't wait for the loop to formally repeat.
- **Prototype-loop runaway** — ≥ 6 prototype iterations without convergence. The Router oscillation rule should escalate to `status: BLOCKED` after 3 consecutive loop-backs on the same root cause; if it doesn't (prompt drift, false-negative on the oscillation pattern), the human should be notified rather than the pipeline running indefinitely.
- **Implementation-loop runaway** — ≥ 5 implementation iterations on the same task set without `NO_OP`.
- **Deep-review re-passes ≥ 3** without `proceed`.
- **General fallback: same agentRun name repeating ≥ 3 times in close succession with no progress signal** (no new findings file IDs, no new file edits, no new commit SHAs). If you can't tell what an agent is doing differently across invocations, it's looping.

**What you still must ASK before doing**, even during a detected loop:

- Killing worker containers (the rule above stands — those carry agent working state the user may want for forensics).
- Force-pushing or any other destructive git action on the target fork or git-daemon.
- Sending Linear replies or canceling tickets unrelated to the active run.

**Don't confuse loop with stuck.** If the run has been quiet for ≥ 10 min with no new agent starts and you can't tell if it's stuck or working, that's the **stuck-agent** case (see § 6 — all four signals required), not the loop case. The stuck rule remains "note it but do not kill the container without asking." A loop has new agent starts firing rapidly; a stuck run has none.

---

## 12. Known issues to watch for

Flag these if you see them. None of them block the run from completing — they're report items.

- **PRD scope leak** — Step 1 should write only under `docs/<TICKET-ID>/`. A PRD commit that touches `src/` is a known failure mode.
- **UI Design timing** — on monorepo benchmarks UI Design has hung on a sequential deps build before opening Chrome. On single-package Vite repos (saleor) it's fast; watch for it elsewhere.
- **Cursor harness `status: error`** — has killed long runs in the past. logs-drain shows the cursor side directly; if it dies, the cause is there. Bounded retry exists in [`run-agent-with-hook.ts`](../../apps/workflows/src/common/run-agent-with-hook.ts) but doesn't catch every variant.
- **UI Reviewer / Consistency Reviewer can't reach published Storybook** — the URL recorded in `ui-design.md` is `localhost:11000/...`; reviewers must rewrite to `local-deploy:11000` before navigating. Watch for `ERR_CONNECTION_REFUSED` in findings.
- **`pegaswarm-worker` ↔ host `cursor-sdk-server` version skew (either direction)** — any major version mismatch between the host's `node_modules/cursor-sdk-server` and the worker Dockerfile's pinned version produces silent failures like `Cannot read properties of undefined (reading 'trim')` at `CursorHarness.runPrompt`. Direction doesn't matter — seen with host ahead of worker AND worker ahead of host. The failure is silent on the workflow side: cursor session crashes before returning anything, the start-agent endpoint logs the trim error, and the workflow hook never resumes. Router never gets a chance to escalate. Check both pins: [`worker/Dockerfile`](../../worker/Dockerfile) (`bash -s -- <version>`) against `apps/backend/package.json`'s `cursor-sdk-server` git tag (or `node_modules/cursor-sdk-server/package.json` after install). If the run dies on Step 1 with the trim error before any agent finishes, this is almost always the cause.
- **Concurrent agentRuns cap (default 8)** — backend FIFO-queues anything beyond `MAX_CONCURRENT_AGENT_RUNS` env (default 8, see [`apps/backend/src/config.ts:60`](../../apps/backend/src/config.ts#L60)). Step 7's 6-reviewer fan-out fits inside the default; if you raise the cap to test fan-out widening, watch worker memory closely (see "Worker OOM from Shallow Review" below).
- **Prototype loop produces production code** — the Planning agent often ships the production component directly to make Storybook work, leaving Step 5/6 nearly nothing to do. Not strictly broken but short-circuits task-level Shallow Review. See SLRD-001-run-2026-05-25.md Bug 2.
- **Worker OOM from Shallow Review's parallel mechanical-checks fan-out** — Shallow Review spawns 5–6 cursor sub-sessions concurrently per its prompt, then runs `pnpm build` (`--max-old-space-size=8192`) + `pnpm test` + chrome-devtools UI smoke on top. On saleor that stacks past 15GB per worker; combined with the host node processes, the 30GB devcontainer OOM-reboots. The cursor-error retry path makes it worse — the prior worker isn't `docker stop`-ed before the retry, so RAM piles across retries. If RAM climbs past 20GB during a Shallow Review, `docker stop` suspect workers. The proper fix is a compose-level `mem_limit:` on the worker image so a worker-internal OOM kills the container instead of the host. See [SLRD-001-run-2026-05-26.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26.md) Bug 2.
- **Parallel Task agents conflict on `tasks.md`** — both agents flip their own `Status:` field, but LLMs also opportunistically reformat the whole file (~47-line diffs). The fan-in merge aborts on the markdown conflict even though the underlying intent is trivially mergeable. Shallow Review correctly recovers via `loop-back: task-creation`, but the iteration is wasted. See [SLRD-001-run-2026-05-26.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26.md) Bug 1.
- **Deep Review `Promise.all` fan-out has no failure isolation** — [apps/workflows/src/full-workflow/workflow.ts:595](../../apps/workflows/src/full-workflow/workflow.ts#L595) wraps the parallel deep-review reviewers in `await Promise.all(reviewPromises)`. A single rejection in any one reviewer kills the entire workflow run. The retry classifier in [`run-agent-with-hook.ts`](../../apps/workflows/src/common/run-agent-with-hook.ts) only catches `cursor run ended with status: error` payloads — transient HTTP failures from the workflows→backend `runAgentStep` TRPC call (`fetch failed`, `ECONNRESET`, `ETIMEDOUT`) bypass retry and bubble straight to `FatalError`. Symptoms: workflows.log shows `[Workflow] Error while running workflow ... USER_ERROR FatalError: fetch failed` once, followed by a cascade of `POST /api/hooks/resume failed (500): Hook not found` as the sibling reviewers (which were still running) finish their cursor sessions and find their hooks already-dropped. Loses all upstream work; **and crucially, can lose real reviewer findings** — a sibling reviewer may have already pushed a BLOCKER finding to a branch that the Router never gets a chance to merge (see SLRD-001-run-2026-05-26c.md Bug 1 — a real loading-state crash finding was lost this way). **Same pattern at lines 226 (parallel steps 2+3) and 405 (parallel Task agents)** with smaller blast radius. See [SLRD-001-run-2026-05-26c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26c.md) Bug 1.
- **Deep Review fan-out over-fires on tiny diffs** — Coordinator splits ~370 LOC / 9 file features into 2 areas × 6 angles = 12 reviewers, plus optional cross-cutting. Marginal value of reviewers 2-through-12 is low on diffs that small, and the extra reviewers multiply [Promise.all blast radius](#deep-review-promise-all-fan-out-has-no-failure-isolation). The Coordinator has no notion of diff size — it splits purely on conceptual areas, and even when its own deliberation surfaces "this might be over-splitting on a small feature" (verbatim phrase from one run's coord log), it splits anyway. Topic-gating is also missing: `security` and `performance` reviewers run their full sub-agent fan-out on diffs with zero new dependencies, no auth code, no SQL, no new chunks — all checks pass with zero findings. See [SLRD-001-run-2026-05-26c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26c.md) Bug 2.
- **Area-scoped Deep Review can hide cross-cutting bugs** — counter-balance to the over-fan: when the Coordinator splits into `<component>-area` + `<integration>-area`, the component-area reviewers don't read the integration site and miss bugs that only appear in production context (loading states, render-order coupling, prop wire-up). Conversely the integration-area reviewer caught the production-context bug the component reviewer missed. Asymmetric collapse — keep integration scopes, drop redundant component-area duplicates — is the right framing. See [SLRD-001-run-2026-05-26c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26c.md) Bug 3.
- **Always run logs-drain recovery before scoring a failed deep-review run.** When the workflow dies mid-Step-7, the on-branch artifacts under-represent what the reviewers actually produced — most reviewers commit only at the end of their cursor session, and even reviewers that successfully committed+pushed lose visibility if the Step 8 Router never runs to do the fan-in merge. Their branches become orphan refs on git-daemon. To recover: grep `backend.log` for each `Step 7 ...` agentRun's `hookToken:`, then `curl http://logs-drain:12000/api/logs/<hookToken>` per reviewer — the final assistant message contains the `verdict` + `mechanicalChecks` JSON. For SLRD-001-run-2026-05-26c this surfaced a BLOCKER finding (and several off-spec behaviours) that the on-branch artifacts didn't show.
- **`LOGS_DRAIN_URL` env var may be missing from `apps/backend/.env`** — backend's [config.ts](../../apps/backend/src/config.ts) requires `LOGS_DRAIN_URL` and crashes startup with `Error: LOGS_DRAIN_URL is required` if absent. The only sensible value on the compose network is `http://logs-drain:12000` (matches the docstring in config.ts). If you see this error on backend start, add the line and re-run. (Candidate for hardcoding the default rather than `requireEnv`.)
- **Recovering from a host-side OOM reboot.** Compose services auto-restart on host boot *except* `git-daemon` which sometimes exits 255 — `docker start pegaswarm-git-daemon-1` to bring it back. Backend and workflows dev servers do NOT auto-start (they're foreground dev processes). The workflows SDK re-enqueues the dead run on next startup; if you don't want it to resume, mark it failed in postgres first: `docker exec pegaswarm-db-1 psql -U pegaswarm -d pegaswarm -c "UPDATE workflow.workflow_runs SET status = 'failed' WHERE status IN ('running','pending')"`. The working-branch state on `git-daemon` survives the reboot; worker containers do not.
- **PR agent ↔ Router Mode B auto-loop after PR opens (FIXED — keep watching).** Was: PR agent's monitor returned `BLOCKED` on idle, triggered Mode B, Mode B mis-interpreted `waitQuestionThread`'s bounded `pending` heartbeat as a timeout and auto-defaulted instead of re-polling. 28 cycles in 4 hours observed in [SLRD-001-run-2026-05-26e.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26e.md). Fixed by replacing the in-prompt monitor loop with the worker-side `external-communications wait-question-thread-or-github-activity` CLI, which only returns on a real Linear reply or a debounced GitHub PR-activity diff. The CLI runs in Python (no cursor MCP timeout), holds the cursor session blocked on stdout, and never returns idle `BLOCKED`. Validated in [SLRD-001-run-2026-05-27.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27.md) — PR-agent invocation 1 sat in `[HTTP] pollPr … → no-change` cycles cleanly until I tore down. If you ever see the symptom again (alternating `Step 9 PR (invocation N)` + `Router · Mode B · Escalation` starts), Mode B's "do not invent a default" rule may have regressed or someone reverted the CLI migration.
- **PR agent's artifact-cleanup commit only runs once.** The cleanup commit that consolidates `docs/<ticket>/` down to `prd.md` + `summary.md` happens on invocation 1 (before `gh pr create`). Subsequent invocations write their own `findings/pr/<isoTs>.md` + `logs/NNN-step-9-pr-invocation-N.md` and don't trigger a re-cleanup, so the docs dir slowly re-pollutes if the PR sits open through many invocations. Same with Mode B escalations writing `findings/escalations/<isoTs>.md`. Not blocking but the design intent of "merged PR contains only prd + summary" gets diluted. See [SLRD-001-run-2026-05-26e.md](saleor-dashboard/reports/SLRD-001-run-2026-05-26e.md) Bug 4.
- **Silent human-approval-gate bypass when `external-communications` fails (FIXED env-side, prompt-side OPEN).** Found in [SLRD-001-run-2026-05-27.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27.md). Two compounded bugs: (a) the worker sandbox env never injected the `EXT_COMM_BACKEND_URL` the CLI needs to reach the backend, so every ext-comm call failed with `Connection refused` — silent default on `localhost:3000` masked the wiring gap; (b) the Router Mode A prompt's verdict schema is `proceed | loop-back` with no `FAILED` exit, so when the CLI failed 10× on the gate-post, the agent unilaterally returned `proceed` and the pipeline silently bypassed human approval. Symptom on logs-drain: ~2 min of `external-communications create-question-thread … → exit 1` retries followed by `{"verdict":"proceed"}` with no successful `[HTTP] createQuestionThread session=…` line in backend.log. **Env fix landed** ([`apps/backend/src/sandbox/docker-sandbox.ts:88-93`](../../apps/backend/src/sandbox/docker-sandbox.ts#L88-L93) injects `EXT_COMM_BACKEND_URL` from the backend's docker-network IP). **Prompt fix still open** — any future ext-comm transient (backend restart, DNS hiccup) will re-trigger the silent-bypass path. Recommended Mode A + Mode B addition: *"If `external-communications` fails after 3 retries, return `verdict=FAILED` with explanation. NEVER return `proceed` after a failed gate attempt."*
- **PR-agent Phase B bash-script-as-prompt-recipe trap (FIXED).** Was: Phase B prompt included a complete `while true; do ... timeout ... external-communications wait-...; done` snippet — LLM ran the whole thing as one shell command, bypassing per-event classification. Fixed in [`apps/workflows/src/full-workflow/pr.ts`](../../apps/workflows/src/full-workflow/pr.ts) by rewriting the section as narrative with a single-call recipe and an explicit anti-pattern callout. Validated in [SLRD-001-run-2026-05-27c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27c.md) — PR-agent invocations 1 and 2 both fired single `external-communications wait-...` calls per LLM turn, classified each event in-LLM (including reading inline review comments via `gh api /pulls/N/comments`). If you ever see the signature again (long-running `bash -lc` inside the worker, logs-drain silent after the shell fires), the prompt has regressed.
- **Phase B `ciGreen` gate deadlocks on forks without configured CI (FIXED).** Was: `ciGreen` was unreachable on repos with no GitHub Actions; the agent waited forever. Fixed by adding a one-shot `sleep 60 && gh pr view --json statusCheckRollup` probe at the start of Phase B; empty rollup → `ciGreen=true` immediately. Validated in [SLRD-001-run-2026-05-27c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27c.md) where the PR-agent's feedbackSummary explicitly logged "CI rollup is empty (no CI configured on fork); gate auto-passed CI half." If a real CI failure ever needs to gate, the probe still detects pending/completed checks and leaves `ciGreen=false` for the wait loop to pick up.
- **Linear state transition must sort started-type states by `position` (FIXED).** Was: [`apps/backend/src/linear/move-to-in-progress.ts`](../../apps/backend/src/linear/move-to-in-progress.ts) picked `nodes[0]` which returned "In Review" (position 1002) instead of "In Progress" (position 2) when teams have multiple started-type states. Fixed by `[...nodes].sort((a,b) => a.position - b.position)[0]`. Validated in [SLRD-001-run-2026-05-27c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27c.md) — DEV-78 trigger moved the ticket Backlog → In Progress (the canonical position-2 column), not In Review.
- **Linear's `gitBranchName` is per-user, not per-issue (not a pipeline bug).** Investigated in [SLRD-001-run-2026-05-27c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27c.md). Linear's branch-name template includes the requester's username, so the same issue returns different `gitBranchName` values depending on who queries the GraphQL API. When the backend fetches the issue via `linearClient` (authenticated as the `@pegaswarm` bot), Linear returns `pegaswarm/dev-XX-...`; when a human queries via Linear MCP under their own identity, they may see `pega/dev-XX-...` for the same issue. The PR-agent's actual push target matches whatever the backend handed in — no agent-side rewrite. The 27b "Bug 4" and 27c re-observation of the same pattern were both red herrings.
- **Deep-review WARNING findings with source-local fixes bypassed task-creation (FIXED — three-tier severity).** Was: deep-review reviewers had only `BLOCKER` (forces loop-back) and `WARNING` (Router proceeds, no action). The 27c run's correctness reviewer caught the URL-encoding bug, classified it as WARNING because it "works on simple IDs, breaks on `/` in IDs" felt non-blocking, and the finding sat unused while the PR opened. Copilot caught the same bug post-PR and triggered a loop-back, but only after wasted pipeline cycles. Fixed by adding a third tier `SHOULD-FIX` in [shared-prompts.ts](../../apps/workflows/src/full-workflow/shared-prompts.ts) (`FINDINGS_FILE_SCHEMA`) and propagating it through: (a) [artifacts.ts](../../apps/workflows/src/full-workflow/artifacts.ts) `FINDINGS_TEMPLATE` has a SHOULD-FIX example; (b) [deep-review-angle.ts](../../apps/workflows/src/full-workflow/deep-review-angle.ts) prompt has an explicit calibration paragraph naming the URL-encoding case as the canonical SHOULD-FIX example with a three-question classification test; (c) [router.ts](../../apps/workflows/src/full-workflow/router.ts) Mode A Deep aggregation: BLOCKER → loop-back (with `jumpTo` per root cause); SHOULD-FIX-only (no BLOCKER) → loop-back `jumpTo: task-creation`; WARNING-only/zero → proceed; (d) [task-creation.ts](../../apps/workflows/src/full-workflow/task-creation.ts) gained a "Deep-review SHOULD-FIX fix-tasks" section: on a SHOULD-FIX-driven loop-back it enumerates SHOULD-FIX findings from the latest pass directory and writes one fix-task per finding at high priority, blocking other pending tasks on them. Scope is deep-review only — prototype reviewers keep BLOCKER/WARNING since the prototype loop's only loop-back target is Planning, which already takes design-gap tasks. Watch for: (i) deep-review reviewers filing 0 SHOULD-FIX + ≥3 WARNINGs on non-trivial diffs (sign of undershooting — the calibration paragraph should be telling them to use SHOULD-FIX), (ii) Copilot in PR Phase B classifying findings as substantive that the deep reviewers labeled WARNING (means the SHOULD-FIX bar should be tighter), (iii) infinite loop-back cycles when a SHOULD-FIX fix isn't actually fixing the underlying issue (oscillation-detection rules already catch ≥3 consecutive loop-backs on the same root cause — should still escalate to Mode B).
- **PR-agent now owns the merge + cleanup runs at a single terminal point (FIXED).** Was: PR-agent cleanup ran on Phase A only, leaving post-loop-back artifacts to pollute the merged PR. An interim fix (cleanup-every-time) over-corrected — it wiped the planning artifacts and findings files that downstream loop-back agents need, breaking Task Creation on `jumpTo: task-creation` and silently dropping Copilot-feedback context. Current design (in [pr.ts](../../apps/workflows/src/full-workflow/pr.ts)):
  - **Phase A** writes summary.md and opens the PR — does NOT cleanup (loop-back agents need the artifacts).
  - **Phase B step 4** now posts a Linear **question thread** (was a one-way `save_comment`) asking the human to reply with a merge keyword (`merge` / `ship it` / `merge it`) or describe changes needed.
  - **Phase C** listens on that thread + PR activity. On a merge-keyword reply, the agent runs the **Terminal merge sequence**: update summary.md → `find … -delete` cleanup → commit `docs(<ticket>): finalize for merge` → push → `gh pr merge --merge` (a true merge commit, NOT squash — preserves the working-branch iteration history in the merged log) → resolve the Linear thread → return `merged`. On substantive feedback, writes `findings/pr/loop-back-<isoTs>.md` in BLOCKER/SHOULD-FIX/WARNING schema and returns loop-back (NO cleanup). On a GitHub-UI bypass merge (`state.to == MERGED` arriving without an agent-initiated merge), runs the same Terminal merge sequence as a fallback — `gh pr merge` returns "already merged" but the cleanup commit lands on the post-merge branch history.
  - **Loop-back invocations** persist the actionable findings under `findings/pr/loop-back-<isoTs>.md`. [task-creation.ts](../../apps/workflows/src/full-workflow/task-creation.ts) reads both this path AND `findings/deep-review/pass-*/` symmetrically, creating fix-tasks per the standard sizing rule.
  - **Merge failures** are explicit cases (CI changed, branch became non-mergeable, permissions) — each maps to a defined return: loop-back jumpTo task-creation for CI / mergeable issues, or `verdict: merged` with a Linear comment for permission issues (the cleanup commit still landed, the human merges manually).
  Net effect: merged PR contains only prd.md + summary.md; loop-back context is preserved across iterations; Copilot-feedback flows into the task graph the same way deep-review SHOULD-FIX flows. Watch for: (i) the merged PR's `docs/<ticket>/` containing >2 files (cleanup didn't run before merge — check the Terminal merge sequence ran), (ii) the agent calling `save_comment` instead of `create-question-thread` for the PR-ready ping (prompt regression — Phase C wouldn't be able to listen for the merge reply), (iii) cleanup commits on a loop-back return (over-correction regressed back in).
- **PR-agent cursor retry loses in-flight Phase B/C state (open).** Diagnosed in [SLRD-001-run-2026-05-27d.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27d.md). When the PR agent's cursor session crashes with `Cursor run ended with status: error` mid-Phase-B/C and the harness retries (`run-agent-with-hook.ts` bounded-retry path), the retry restarts from a clean Phase A-or-B mental model — it does NOT know that the prior invocation already posted a question thread, already filed OOS Linear tickets, or already committed Phase A artifacts. Observable symptoms: (a) two consecutive `:loading: [Step 9 PR (invocation 1)]` rows in the Linear status comment with different hookTokens (`51ee91c…` then `a5026f70…`), the first one ending in `:x:` "Cursor run ended with status: error"; (b) a duplicate merge-ready question thread on the Linear ticket, forcing the operator to reply `merge` twice; (c) a duplicate OOS ticket filed (e.g., DEV-88 created on retry covering the same surface as DEV-86 from the original invocation). **Fix candidates**: (i) persist Phase + active-thread-ID to `docs/<ticket>/findings/pr/state.json` on the working branch so the retry can resume mid-phase rather than restart; (ii) on retry entry, the agent should query the bot-author's last comment on the Linear thread and short-circuit Phase B's question post if a non-resolved bot question already exists; (iii) dedupe OOS-ticket creation against existing open issues with matching title-prefix + ticket-link (the spec already requires this for cross-run dedup; the retry path skips it).
- **Step 1 Planning row vanishes from the Linear status comment (open — cosmetic).** Diagnosed in [SLRD-001-run-2026-05-27d.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27d.md). The bot creates the status message AFTER kicking off the workflow:
  ```ts
  // apps/backend/src/linear/bot.ts:37-50
  const { runId } = await startPegaSwarmWorkflow(...)   // workflow starts immediately
  const messageId = await postLinearThreadMessage(...)   // Linear API round-trip (~500ms-2s)
  registerWorkflowContext(runId, messageId)              // maps runId → messageId
  agentRunStatus.bindStatusMessage(messageId, thread.id) // binds runs[] for messageId
  ```
  The workflow can fire Step 1's `POST /api/agents/runs` between lines 1 and 3. Backend's `scheduleAgentRun` calls `registerAgentRun` which calls `resolveMessageIdForWorkflowRun(runId)` — returns `undefined`, the `if (!messageId) return` at [service.ts:42](../../apps/backend/src/status-text/service.ts#L42) silently drops Step 1 from the store. Steps 2+ are fine because they're spawned minutes later, long after the binding lands. Symptom on Linear: the bot's `:loading:` reply starts with Step 2 rather than `:white_check_mark: Step 1 Planning [Nm]`. Pipeline correctness unaffected. Fix candidates: (a) buffer `registerAgentRun` calls in a `pendingByRunId` map and flush from `registerWorkflowContext`; (b) reorder bot.ts to bind+register before `startPegaSwarmWorkflow` (requires SDK support for a pre-allocated runId); (c) short retry loop inside `registerAgentRun` polling `resolveMessageIdForWorkflowRun` before bailing.
- **git-daemon `refresh_repo` silently fails on existing repos (open).** Diagnosed in [SLRD-001-run-2026-05-27d.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27d.md). `POST /repos` on the management port returns the cached `head_sha` instead of the fresh fork main SHA. `docker logs pegaswarm-git-daemon-1` shows `git-daemon: refresh fetch failed for <repo> (main): remote: invalid credentials / fatal: Authentication failed for 'https://github.com/<repo>.git/'`. The `http.extraheader` auth path that `refresh_repo` uses in [PegasisForever/git-daemon](https://github.com/PegasisForever/git-daemon) doesn't get a valid token; fresh-clone path (when `/repos/<UUID>.git` doesn't exist) works because it uses a different code path. **Workaround** in § 5 (delete the cached repo dir, recreate). **Root fix** needed in git-daemon's Rust source — probably need to embed the token into the remote URL instead of using extraheader, or wire the auth differently for fetch vs clone. Without this fix, every benchmark re-trigger silently runs against the stale fork-main SHA from the prior run.
- **Cross-run state leakage via the persistent GitHub working branch (PARTIALLY FIXED — fork-main gap discovered 27d).** Diagnosed in [SLRD-001-run-2026-05-27c.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27c.md) and expanded in [SLRD-001-run-2026-05-27d.md](saleor-dashboard/reports/SLRD-001-run-2026-05-27d.md): the fork has TWO leakage surfaces, not one. (1) The fork's working branch (`<Linear gitBranchName>`) persists across re-triggers and pre-existing PRs — the PR agent's push step commits the agent's work on top of whatever is already on the GitHub branch. (2) **The fork's `main` branch persists across runs and is what `createGitDaemonRepoStep` reads** — git-daemon clones `PROJECT_GITHUB_URL` and the pipeline initializes its working branch from `main`'s `HEAD`, NOT from the ticket's `target_commit_sha`. If a prior benchmark run's PR merged into fork `main`, the Planning agent sees the feature already shipped. **Surface 1 fix landed**: (a) benchmark-side — RUNBOOK § 5 mandates working-branch force-push (only addresses PR-agent-push contamination); (b) regular-run-side — Shallow Review (step 6b post-DONE) runs an upstream-sync step BEFORE its mechanical checks (`gh auth setup-git` → `git fetch github <baseBranch>` → `git merge --no-edit github/<baseBranch>` → `git push origin HEAD`). On a clean merge, mechanical checks run against the merged state so build/test failures from semantic upstream conflicts surface immediately as `continue-with-fix` BLOCKERs. On a textual conflict, Shallow Review writes `docs/<ticket>/findings/implementation/iteration-N/merge-conflict.md` (template in [artifacts.ts](../../apps/workflows/src/full-workflow/artifacts.ts) under `implMergeConflict`), aborts the merge, and returns `loop-back jumpTo: task-creation`. Task Creation reads the merge-conflict file, writes a `T-merge-<short-sha>` resolution task at the top of `tasks.md` with `priority: high`, no `blockedBy`, and adds the merge task to every other pending task's `blockedBy` list. The Task agent assigned to a `T-merge-` task follows a dedicated recipe (reproduces the merge, resolves markers using the findings file's per-file resolution sketches, finalizes with `git commit --no-edit`). The deep-review Coordinator's role is now anchor-only: `deepReviewAnchorSha = git merge-base HEAD github/<baseBranch>` (no merge). **Surface 2 fix is operator-only for now**: RUNBOOK § 5 now mandates force-push of fork `main` to `target_commit_sha` in addition to the working branch, plus git-daemon cache deletion (the in-pipeline refresh fails — see separate bug entry above). No regular-run fix yet; for non-benchmark runs the assumption is that PRs land upstream rather than to the fork, so fork `main` doesn't drift. **Watch for**: (i) Planning PRD that says "Implementation status: Already shipped" (fork main wasn't reset — see 27d); (ii) Copilot flagging code that doesn't appear in the deep-reviewer-input diff (working branch wasn't reset); (iii) deep reviewers reporting findings against upstream code the agents never touched (means the Coordinator returned the wrong `deepReviewAnchorSha`); (iv) `T-merge-` tasks getting batched alongside other tasks instead of as singletons (means task-creation's `blockedBy` rule got skipped); (v) repeated merge-conflict loop-backs on the same upstream SHA (means the Task agent's resolution attempt isn't sticking — investigate via logs-drain on its agentRun).

---

## 13. End-of-run: update this RUNBOOK

After the report is written, **edit this file** with anything you learned that future runs would benefit from. The point of this runbook is that the next Claude Code instance starts from a higher floor than you did; if you hit something that surprised you, that's a candidate addition.

Candidates worth capturing:

- **New silent failure modes** — anything that wasted ≥ 5 min before you understood it. Add to § 12.
- **Counterintuitive behavior** — a tool, MCP, or service that worked differently than the spec implied. Add to the relevant section.
- **A trap the spec doesn't warn about** — e.g. a Linear MCP quirk, a chrome-devtools MCP quirk, a docker behavior. Add inline where the operation is described.
- **A pattern that saved you significant time** — e.g. a sub-agent prompt shape, a useful grep, a non-obvious source of signal.

Conversely, **prune** anything that:

- The current Claude Code model figured out trivially without this file's help (over-specification adds noise).
- Now has fix landed in the code (a known issue that's been resolved → delete it).
- Restates standard operating procedure (using Read/Bash/Edit/MCP tools, writing a markdown file, cloning a repo).

The goal is to keep this file lean: load-bearing knowledge only. If you didn't need to read a section to do the run, the next agent probably doesn't either.

After editing, summarize the changes for the user — they review and decide whether to commit.
