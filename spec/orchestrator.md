# Orchestrator

## Overview

The orchestrator composes `agentRun`s into a feature-delivery pipeline organized around two named loops:

- **Prototype Loop** — decide what to build and prove it visually. Produces approved PRD, UI design (as real Storybook component code), and technical plan.
- **Implementation Loop** — add state management and backend logic to the UI scaffold already committed by the prototype loop. Sequential task execution.

After the implementation loop, a **Deep Review** stage runs comprehensive parallel reviews, and a final **PR** stage submits the result.

All qualitative routing decisions are owned by dedicated agents: **Router** (invoked after the prototype reviewers, after deep review, on open questions, and on error escalations), **Shallow Review** (inside the implementation loop), and the **long-lived PR agent** (post-PR human feedback). Only the Router and the PR agent are allowed to post questions to Linear — every other agent records uncertainty in `open-questions.md` and lets the Router consolidate and ask. Other agents are pure evaluators.

All state is persisted as files committed to a single working branch.

For per-agent implementation contracts (inputs, outputs, files, behavior, mechanical-check lists), see [agent-description.md](agent-description.md). For the agentRun primitive that hosts each agent, see [agent-primitive.md](agent-primitive.md).

## Trigger

A user ping on Linear. The ping is passed as the initial prompt to the PRD agentRun.

---

## Review agent discipline (anti-bias)

Every **pure-reviewer** agentRun follows a strict independence rule: it reads **only the primary artifacts under review**. It must NOT read any of:

- Any prior-iteration findings (its own or any other reviewer's)
- Sibling reviewers' findings from the current iteration
- Router reports
- `open-questions.md`
- Any files under `logs/` (agent execution logs from prior agentRuns)

The reviewer drafts and commits its findings file based purely on this independent assessment. No phase-2 oscillation check, no cross-reviewer reconciliation.

**Applies to:** step 4 Consistency Reviewer, step 5 UI Reviewer, every step 9 Deep Review reviewer (angle × area and cross-cutting), and the step 9 coordinator.

**Does not apply to** (these are routing authorities, not pure reviewers — they must read whatever they need to route):
- **Router** (steps 6 and 10, all modes)
- **Shallow Review** (step 8b — it is the routing authority for the implementation loop)
- **PR agent** (step 11)

### Oscillation detection lives in the routing authorities

Oscillation — where a position flips BLOCKER↔pass across iterations as a reviewer's sampling shifts — is detected by the routing authorities, not the reviewers themselves. This keeps reviewers fully independent while still preventing loops.

| Routing authority | What prior findings it reads for oscillation detection |
|---|---|
| Router at step 6 | `findings/prototype/iteration-<1..N-1>/consistency.md` and `.../ui-review.md` |
| Router at step 10 | `findings/deep-review/pass-<1..K-1>/*.md` for each `(angle × area)` and cross-cutting check |
| Shallow Review at step 8b | `findings/implementation/iteration-<1..M-1>/shallow-review.md` |

When a routing authority detects a position reversal on the same point across iterations (e.g., a `BLOCKER` from iteration N-1 that is silently passed in iteration N, or a passed item that is now flagged), it must document the reversal in its own report under `## Position changes vs. prior iterations`. The router uses this both to surface oscillations to the human (when escalating) and to refine its routing decision (e.g., recognizing that loop-back to the same layer for the third time is unlikely to converge).

> **Why this matters.** A pure reviewer that reads prior findings anchors on them — either rubber-stamping or contrarianly flipping. Pushing oscillation detection to the routing authority preserves reviewer independence while still catching the loop pattern, because the routing authority's job is already cross-iteration synthesis.

---

## Prototype Loop

Sequential except for steps 4 and 5, which run in parallel.

**Open-questions short-circuit.** Only the Router (step 6) and the PR agent (step 11) are allowed to post questions to Linear. The PRD, UI Design, and Tech Plan agents *do not block on questions* — when uncertain, they append entries to `open-questions.md` and may return `DONE` with their artifact incomplete.

After step 3 completes, the orchestrator runs this deterministic check on `open-questions.md` (statuses defined below):

1. **If any entry has `status: open`** → skip steps 4 and 5; invoke Router in Mode A. The Router consolidates, attempts codebase self-resolution, posts the remainder to Linear, and emits `loop-back` to the earliest source step among the now-answered questions.
2. **Else if any entry has `status: answered` or `resolved-from-codebase`** → the answer exists but hasn't been incorporated into the primary artifact yet. Loop back to the earliest source step that has such a pending question. That source agent re-runs, incorporates the answer into its primary artifact, and transitions the question to `incorporated`.
3. **Else** (every entry is in a terminal state: `incorporated`, `superseded`, `withdrawn`, or `duplicate`) → steps 4 and 5 run normally.

The cycle repeats until condition 3 holds. The loop can also be re-entered from anywhere downstream — when that happens, it always resumes through the Router (step 6), ensuring full reviewer re-validation. The human-approval gate is run inline by the Router on every prototype invocation unless the Router judges the change small enough to skip approval.

### Open-questions file format

`open-questions.md` is a living artifact on the branch. **It is audit history, not source of truth** — see the corresponding global invariant below. Each entry:

```markdown
## Q-001 (source: step 1 PRD agent) [status: open]
**Question:** <one-sentence question for the human>
**Context:** <why this is being asked; what the agent already knows>
**Why it matters:** <what downstream decisions depend on the answer>
**Options considered:** <multiple-choice if applicable, otherwise free-form>
```

#### Status lifecycle

| Status | Set by | Meaning |
|---|---|---|
| `open` | Source agent (steps 1, 2, 3) | Newly raised; needs to be answered. |
| `resolved-from-codebase` | Router (Mode A, step 6) | Router self-answered by reading existing code; entry gains an `**Answer:**` block. |
| `answered` | Router (Mode A, step 6) | Human responded on Linear; entry gains an `**Answer:**` block. |
| `incorporated` | Source agent that originally asked the question | The answer is now reflected in the relevant primary artifact (`prd.md`, `ui-design.md`, or `tech-plan.md`). |
| `superseded` | Source agent or Router | Underlying context changed (e.g., PRD scope shrank); the question is no longer meaningful. |
| `withdrawn` | Source agent | The asker decided the question is not needed (e.g., the agent figured it out itself on a later re-run). |
| `duplicate` | Router (Mode A) | The Router merged this with another question during consolidation; entry includes a pointer to the canonical question (`**Duplicate of:** Q-XYZ`). |

A question in any state other than `open`, `answered`, or `resolved-from-codebase` is **terminal** — no further action is required for that question.

A follow-up clarification is modeled as a **new** question with `discovered_from: Q-original` rather than a hybrid "needs-followup" status. The original question stays at its current terminal state.

### 1. PRD agentRun
Writes/updates `prd.md`. On a fresh project, also performs codebase discovery and writes `project-context.md`. Records uncertainty in `open-questions.md`. See [agent-description.md § Step 1](agent-description.md).

### 2. UI Design agentRun
Boots Storybook in the sandbox; iterates visually using real component code and `*.stories.tsx` (not throwaway mockups). Returns `NO_OP` for backend-only features. Records uncertainty in `open-questions.md`. See [agent-description.md § Step 2](agent-description.md).

### 3. Tech Plan agentRun
Writes/updates `tech-plan.md`. Records uncertainty in `open-questions.md`. After this step, the orchestrator runs the deterministic check on `open-questions.md` (see the open-questions short-circuit above). See [agent-description.md § Step 3](agent-description.md).

### 4 & 5. Reviewers (run in parallel)
- **Step 4 Consistency Reviewer** checks artifact contradictions, PRD-simplification opportunities, and runs **pre-implementation architecture review** of the tech plan (Security, API surface, Migration safety, Performance posture, Constitution compliance). Writes `findings/prototype/iteration-<N>/consistency.md`.
- **Step 5 UI Reviewer** runs mechanical UI checks (anti-pattern detector, contrast, token purity, state coverage, cognitive load) plus an isolated LLM Nielsen-heuristics track. Writes `findings/prototype/iteration-<N>/ui-review.md`.

Both follow the [review agent discipline](#review-agent-discipline-anti-bias-anti-oscillation). See [agent-description.md § Steps 4 and 5](agent-description.md).

### 6. Router agentRun
Sole qualitative routing authority for the prototype loop **and** for the post-deep-review decision (step 10 is a second invocation of this same agent). Operates in three modes:

- **Mode A — Question handling** (triggered when `open-questions.md` has `open` entries). Attempts codebase self-resolution; consolidates and posts the remainder to Linear; emits `loop-back` to the earliest source step once answered.
- **Mode B — Reviewer-finding routing** (triggered after steps 4+5 or after step 9). Reasons about which layer is at fault; no fixed precedence rule. On `proceed` from the prototype invocation, runs the human-approval gate inline — creates a comment-md note for the artifacts via the comment-md MCP, posts a Linear question linking to the note via the ask-question MCP, blocks on the human reply, and only returns the final verdict once approved (or `loop-back` if change-requested). May skip the gate when it judges the change small enough (copy fix, isolated typo, etc.) — in that case posts a Linear FYI via the Linear MCP instead and returns `proceed` immediately.
- **Mode C — Error escalation** (triggered by orchestrator on iteration cap, non-Router `BLOCKED`, invariant violations). Asks the human on Linear what to do.

See [agent-description.md § Steps 6 and 10](agent-description.md).

### 6.5. Human Gate
Handled inline by the Router (step 6, Mode B prototype invocation) — no longer a standalone orchestrator step. When the Router decides approval is required, it creates a markdown note via the comment-md MCP carrying the PRD + Storybook URL + tech plan + Router report, posts a Linear question linking to it via the ask-question MCP, and blocks on the same MCP's wait-for-reply tool until the human replies. An approval keyword (`approve` / `ok` / `lgtm` / `ship`) resolves the thread and produces `verdict: proceed`; a change request produces `verdict: loop-back` with `jumpTo` derived from the human's feedback (default: step 1). See [agent-description.md § Steps 6 and 10 — Mode B](agent-description.md).

Skipped when the Router judges the change small enough (copy fix, isolated typo, etc.) — in that case the Router posts a Linear FYI via the Linear MCP and returns `proceed` immediately.

---

## Implementation Loop

Sequential. Single working branch. No parallel fan-out. UI code is already committed by the prototype loop — tasks here describe state management and backend logic.

**Minor UI delta allowance.** Task agents may make small, mechanical UI changes within implementation without looping back to UI Design:

- Allowed inside implementation: adding states to existing components (loading skeletons, error toasts, empty-state placeholders), adding props for new data shapes that don't change layout, copy fixes.
- Not allowed inside implementation: creating new components, changing layouts or information hierarchy, introducing new visual patterns, modifying design tokens.

When a task agent encounters a change that is not allowed inside implementation, it must commit a flag and return `BLOCKED` with `reason: "ui-delta-out-of-scope"` so the Shallow Review can loop back to `ui-design`.

### 7. Task Creation agentRun
Reads planning artifacts and produces `tasks.md`. Each task entry has: `id`, `status`, `priority`, `description`, `blocked_by`, optional `discovered_from` / `supersedes`, pre-cited `context` excerpts (with `[Source: ...]` citations — bare pointers not acceptable), and mechanically-checkable `acceptance` criteria. See [agent-description.md § Step 7](agent-description.md).

**Task entry example:**

```markdown
## T-003: Implement GET /users endpoint
- Status: pending
- Priority: high
- Blocked by: T-001, T-002
- Discovered from: —

### Context
- API responses use JSON:API format with `data`, `errors`, `meta` top-level keys
- All endpoints require `Authorization: Bearer <token>`
- Pagination: cursor-based with `?after=<cursor>&limit=<n>`
[Source: docs/tech-plan.md#API-Conventions]

- User schema: `{ id: uuid, email: string, name: string, created_at: timestamp }`
[Source: docs/tech-plan.md#User-Model]

### Acceptance
- [ ] `GET /users` returns 200 with cursor-paginated `data` array
- [ ] Request without auth header returns 401
- [ ] Integration test in `tests/users.test.ts` covers both paths
```

### 8a. Task agentRun
Picks the next item — outstanding review findings first, then unblocked pending tasks by priority. Verifies `blocked_by` is acyclic; cycles return `BLOCKED`. Returns `DONE` when work is committed, `NO_OP` when task list is exhausted, `BLOCKED` on irrecoverable issues (cycle, no-progress, UI-delta-out-of-scope, plan contradiction). See [agent-description.md § Step 8a](agent-description.md).

### 8b. Shallow Review agentRun
Sole routing authority for the implementation loop. Two modes:

- **Post-`DONE` mode** — runs mechanical checks (build, type-check, lint, full unit suite, diff scope, acceptance→test mapping, secrets scan, dependency manifest diff) and adversarial qualitative review. Verdicts: `pass` → next iteration; `continue-with-fix` → next iteration handles findings; `loop-back` → restart at planning step.
- **Post-`BLOCKED` mode** — skips mechanical checks (no real diff); reads task-flag's `reason`; always emits `loop-back` with `jumpTo` derived from reason.

See [agent-description.md § Step 8b](agent-description.md).

---

## Deep Review

Reached when step 8a returns `NO_OP`.

### 9. Deep Review (parallel)

A **coordinator agentRun** reads the cumulative changes and identifies distinct feature areas. The orchestrator then spawns:
- One reviewer per `(predefined-angle × identified-area)` combination
- One reviewer per cross-cutting check that the coordinator flagged as relevant

All running in parallel.

**Predefined angles:** `desktop-ux`, `mobile-ux`, `security`, `performance`, `correctness`, `simplify`. Each carries angle-specific mechanical checks (UI clicking, axe-core, Lighthouse, audit tools, contract tests, etc.) — see [agent-description.md § Step 9](agent-description.md).

> Accessibility used to be its own angle; it now lives inside `desktop-ux` and `mobile-ux` because a11y is part of UX, not separate from it. Each UX angle also verifies the rendered UI against PRD acceptance criteria. `correctness` likewise absorbs the former `constitution-compliance` cross-cutting check and adds PRD-conformance + test-coverage gap checks. The `simplify` angle covers abstraction / readability / reuse / library-substitution opportunities.

**Cross-cutting checks:** `migration-safety`, `public-api-surface`. Run regardless of area count. These two are not area-scoped — migrations and the public API are global concerns — which is why they remain cross-cutting instead of being merged into an angle.

Every reviewer follows the [review agent discipline](#review-agent-discipline-anti-bias-anti-oscillation).

After all parallel reviewers complete, the orchestrator runs a **Merge Findings helper agentRun** (pure git plumbing — `git merge --no-ff` each reviewer's branch into one, with union-strategy conflict resolution for any disjoint-path collision). The merged branch is what Router (step 10) reads. The same helper is used for the parallel reviewers at steps 4+5 in the prototype loop. See [agent-description.md § 9-merge](agent-description.md).

### 10. Router (post-deep-review invocation)
Same agentRun as step 6 — Router — invoked here with Mode B over the deep-review findings. Aggregation rule: any `BLOCKER` finding forces `loop-back`. Routes back to `prd | ui-design | tech-plan | task-creation` or proceeds to step 11.

This invocation does **not** run the human-approval gate — it was already passed during the prototype invocation (step 6). Only loop-backs into the prototype loop re-encounter the gate (and per the Router's own small-change skip logic, may bypass it).

See [agent-description.md § Steps 6 and 10](agent-description.md).

---

## Finalize

### 11. PR agentRun (long-lived)
Opens a PR against the original base branch and **keeps running until the PR is merged or closed**. Monitors PR state. For each PR event (comment, requested change, CI failure), classifies the required work as either:

- **Small** — commits the fix directly to the PR branch (with local sanity checks), no pipeline restart.
- **Substantive** — returns `verdict: loop-back` + `jumpTo`, restarting the pipeline at the appropriate step. Re-invoked once the change is pushed; resumes monitoring.

When uncertain about the classification, defaults to substantive. May post Linear questions to clarify ambiguous PR feedback. See [agent-description.md § Step 11](agent-description.md) for the small/substantive decision criteria and the direct-fix workflow.

Terminal outcomes: `DONE` (merged), `BLOCKED` (non-retryable infra; escalates via Router Mode C), `FAILED` (retryable).

Because the PR agent can route back into the pipeline based on human feedback, it is also a routing-authority agent.

---

## Jump table

| From | Trigger | Lands at |
|---|---|---|
| After step 3 | any `status: open` | 6 (Router Mode A; skip 4+5) |
| After step 3 | any `status: answered` or `resolved-from-codebase` (none `open`) | earliest source step with such a question (incorporation pass) |
| After step 3 | all questions in terminal state (`incorporated` / `superseded` / `withdrawn` / `duplicate`) | 4 + 5 (parallel) |
| Step 6 Router (Mode A) | questions answered | earliest source step (1 / 2 / 3) |
| Step 6 Router (Mode B) | `verdict: loop-back` (reviewer findings or human change-request from inline gate) | 1 / 2 / 3 |
| Step 6 Router (Mode B) | `verdict: proceed` (human-approval gate, if any, already handled inline by Router) | 7 |
| Step 8a Task agent | `BLOCKED` | 8b |
| Step 8a Task agent | `FAILED` | retry 8a (same args) |
| Step 8b Shallow Review | `pass` or `continue-with-fix` | 8a (next iteration) |
| Step 8b Shallow Review | `jumpTo: prd/ui-design/tech-plan` | 1 / 2 / 3 (full re-validation through 6) |
| Step 8b Shallow Review | `jumpTo: task-creation` | 7 |
| Step 8a Task agent | `NO_OP` | 9 (Deep Review) |
| Step 10 Router | `jumpTo: prd/ui-design/tech-plan` | 1 / 2 / 3 (full re-validation through 6) |
| Step 10 Router | `jumpTo: task-creation` | 7 |
| Step 10 Router | `proceed` | 11 (PR) |
| Step 11 PR agent | human requests changes | 1 / 2 / 3 / 7 (per Router-style routing) |
| Step 11 PR agent | PR merged | end (success) |
| Step 11 PR agent | `BLOCKED` | human escalation |
| Global | Iteration cap exceeded | invoke Router Mode C → human escalation (preserve work) |

---

## Global invariants

- All state lives as files committed to the single working branch. The orchestrator itself is stateless.
- `FAILED` is side-effect-free; orchestrator retries with identical arguments.
- `BLOCKED` is never retried; the nearest routing authority (Shallow Review, Router, or PR agent) decides routing.
- **Qualitative routing authority** is concentrated in three agent roles: **Router** (invoked twice — after prototype reviewers at step 6, and after deep review at step 10; the prototype invocation also owns the inline human-approval gate that was formerly step 6.5), **Shallow Review** (implementation loop), and **PR agent** (post-PR human feedback routing). The **`NO_OP` transition** out of step 8a is also an implicit router but is deterministic and has only one valid next-step. All other agents emit findings only.
- Any loop-back into the Prototype Loop re-runs through the Router before returning downstream. The Router's inline human-approval gate runs on every prototype invocation unless it judges the change small enough to skip. **Steps 4, 5, and 6 always run on loop-back regardless of whether upstream steps (1, 2, 3) returned `NO_OP`** — the reviewers must re-validate the artifacts even when no edits were needed at a given layer.
- **Branch chaining:** sequential agentRuns chain — each one's input branch is the previous agentRun's output branch. For steps with parallel fan-out (4+5, deep review), each reviewer branches from the same input branch, writes to a disjoint findings path, and the orchestrator merges all reviewer branches back before the next sequential step. Findings file naming conventions prevent merge conflicts.
- **Routing-authority agents returning `BLOCKED` or `FAILED`:** Router, Shallow Review, and PR agent are themselves agentRuns and can return these statuses. `FAILED` retries normally. `BLOCKED` escalates directly to a human on Linear with the failure reason and the current branch — there is no further routing authority above them.
- **Routing-authority status convention.** When a routing-authority agent's output schema carries both a top-level `status` and a sub-field like `verdict` (Router, Shallow Review, PR agent) or `action` (Router Mode C), the convention is: **`status: DONE` for every successful routing decision regardless of `verdict` / `action` value**; `status: BLOCKED` is reserved for the case where the agent cannot even reach a decision (e.g., Linear posting fails irrecoverably). The `verdict` / `action` field carries the routing outcome (`proceed` / `loop-back` / `pass` / `continue-with-fix` / `raise-cap` / `abort` / `merged` / etc.).
- **Only the Router and PR agent post questions to Linear.** All other agents (PRD, UI Design, Tech Plan, Task) record uncertainty in `open-questions.md` and either return `DONE` with incomplete artifacts (planning agents) or `BLOCKED` (Task agents). The Router consolidates, attempts codebase self-resolution, and only escalates the unresolved remainder to the human.
- **`open-questions.md` is audit history, not source of truth.** Answers recorded there by the Router (`status: answered` or `resolved-from-codebase`) do not affect the pipeline until the original source agent re-runs, incorporates the answer into the relevant primary artifact (`prd.md`, `ui-design.md`, or `tech-plan.md`), and transitions the question to `status: incorporated`. Reviewers (steps 4, 5, 9) are prohibited from reading `open-questions.md`, so primary artifacts must be self-contained by the time reviewers run. The orchestrator's post-step-3 deterministic check enforces this: reviewers cannot run while any question is in a non-terminal state.
- **Every agentRun writes a log file.** Path `logs/<seq>-<agent-name>.md`; sequence is a global pipeline-run counter assigned at spawn time. Logs capture the agent's process (decisions, ambiguities, concerns); they are distinct from findings (which document what was wrong in the artifact under review). See [§ Agent execution logs](#agent-execution-logs). Pure reviewers may not read any logs; routing authorities (Router, Shallow Review, PR agent) and source agents (their own prior logs) may.
- **Human-input blocking is unbounded.** Linear questions (posted only by Router/PR agent, including the Router's inline approval gate) wait indefinitely; the global iteration counter only advances on completed agentRuns, so a pending question does not push the run toward the iteration cap. Operators are expected to monitor Linear and act; there is no automatic timeout.
- **Iteration cap behavior.** Global iteration counter spans the whole pipeline run. When the cap is hit, the orchestrator invokes the Router in Mode C (error escalation). The Router posts a progress summary and the decision to Linear; the human decides: raise the cap and continue, abort the run, or take manual control. **The run is not auto-failed.** All committed work is preserved.

---

## Agent execution logs

**Every agentRun writes one log file** when it completes, regardless of role (source, reviewer, routing authority, coordinator). Logs capture the agent's *process* — what it did, what it was unsure about, what it almost flagged but didn't — distinct from findings (which document what was wrong in the artifact under review).

**Path:** `logs/<seq>-<agent-name>.md` where `<seq>` is a global pipeline-run sequence number assigned by the orchestrator when the agentRun is spawned. Includes an identifier when relevant (e.g., `logs/15-deep-review-security-checkout.md`, `logs/22-task-T003.md`).

**Append-only.** No log file is ever rewritten or deleted within a pipeline run.

**Schema:**

```markdown
---
agent: <step number + agent name>
sequence: <N>
input_branch: <sha or branch name>
status: <DONE | NO_OP | BLOCKED | FAILED>
---

## Summary
<one to three sentences: what the agent did this run>

## Decisions made independently
- <decision>: <brief reasoning>

## Files / sections inspected
- <path[#section] or path:Lstart-end>: <what was taken from it>

## Considered then dropped
- <what was considered>: <what reversed it>

## Dead ends and retries
- <what failed>: <what fixed it>

## Ambiguities encountered
- <what was unclear>: <how resolved — figured out, made best guess, deferred to Q-NNN in open-questions.md, etc.>

## Concerns / warnings
- <anything that surprised the agent or felt off but wasn't blocking>

## Did not do (out of scope or deferred)
- <what>: <why>
```

Empty sections may be omitted; padding them is worse than leaving them out. The Summary is mandatory.

The three middle sections (`Files / sections inspected`, `Considered then dropped`, `Dead ends and retries`) exist because workflow iteration on the agent prompts is bottlenecked on *process* signal, not *outcome* signal. They are where high-value debugging data lives — reversed decisions, retracted findings, near-escalations (for routing authorities), failed builds / publishes / tool calls and what fixed them, the concrete read-set behind each load-bearing claim. Agents are expected to record this faithfully even when it makes the log look messier than the polished summary would suggest.

For role-specific guidance (what "Considered then dropped" means for a source agent vs. a reviewer vs. a routing authority), see the boilerplate emitted by `agentExecutionLogRules` in [apps/workflows/src/full-workflow/shared-prompts.ts](../apps/workflows/src/full-workflow/shared-prompts.ts).

**Read access.** Logs are diagnostic artifacts (Category B in the file lifecycle). The same anti-bias rule that applies to findings applies to logs:

- **Pure reviewers** must NOT read any logs (their own prior logs, sibling reviewers' logs, or any other agent's logs). This preserves the independence rule.
- **Routing authorities** (Router, Shallow Review, PR agent) may read all logs and often should — they're a rich input for routing decisions, oscillation detection, and human-escalation context.
- **Source agents** (PRD, UI Design, Tech Plan, Task) may read their own prior logs on re-entry to remember "what was I doing last time?" — but should not read other agents' logs to avoid coupling.

> **Why logs are not findings.** Findings answer "what is wrong with the artifact?" Logs answer "what did the agent experience and decide?" An artifact that looks fine in the diff may have been produced via a chain of shaky decisions visible only in the logs. Findings are forward-facing (what needs to change); logs are backward-facing (what just happened).

## Findings file schema

Every reviewer and routing-authority agent commits findings to a file using a common schema. This applies to Consistency Reviewer (4), UI Reviewer (5), Router (6 and 10), Shallow Review (8b), Deep Review per-(angle × area) and cross-cutting reviewers (9), and PR agent (11).

```markdown
---
agent: <step number + name>
input_branch: <sha or branch name reviewed>
verdict: pass | fail | proceed | loop-back | continue-with-fix
jumpTo: <step name, only when relevant>
---

## Summary
<one-paragraph TL;DR>

## Findings

### F-001 [BLOCKER] <short title>
- Location: <file path / component / section reference>
- Description: <what the problem is>
- Evidence: <quoted code, screenshot path, test output, etc.>
- Suggested fix: <what to change>

### F-002 [WARNING] <short title>
...

## Justification (only if zero findings)
<why a clean review is correct in this case>
```

Findings IDs are stable per file (`F-001`, `F-002`). They are referenced from downstream routing-authority reports (Router, Shallow Review) when those agents detect oscillation or verify whether a prior finding has been resolved. Pure reviewers do not reference prior findings — they have no access to prior reports.

### Additional section for routing-authority reports

Reports produced by the Router (steps 6 and 10) and Shallow Review (step 8b) may include one further section, when applicable:

```markdown
## Position changes vs. prior iterations
<one entry per reversed finding:
  - Prior finding ID and path (e.g., `F-014` in `findings/prototype/iteration-002/consistency.md`)
  - Prior verdict (BLOCKER / WARNING / pass)
  - Current verdict
  - New evidence or reasoning the routing authority infers from the latest reviewer findings
  - How this affects the routing decision (e.g., "third reversal on this point → routing to ui-design with explicit human escalation note")>
```

Pure reviewers never write this section because they never read prior findings.

## File lifecycle and persistence

All pipeline state lives as files on the single working branch. The orchestrator itself is stateless — it reads everything from the branch. Files fall into two categories.

### Category A: Live artifacts (single path, updated in place)

These represent the *current state* of the design. Latest version is what matters for forward progress; **git history preserves the evolution** (e.g., `git log -p -- prd.md` shows every PRD revision). No version-suffixed copies, no `prd/` folder.

| Path | Owner | Notes |
|---|---|---|
| `project-context.md` | PRD agent (step 1) | Refreshed on discovery; long-lived across pipeline runs |
| `prd.md` | PRD agent (step 1) | |
| `ui-design.md` | UI Design agent (step 2) | Notes only — actual UI lives in component source |
| `tech-plan.md` | Tech Plan agent (step 3) | |
| `open-questions.md` | Steps 1/2/3 append; Router (Mode A) resolves and annotates | Living log; entries gain status + answers over time |
| `tasks.md` | Task Creation (step 7); Task agents (step 8a append discoveries, mark done) | Living task list |
| Component source + `*.stories.tsx` | UI Design (step 2); Task agents may extend per minor-UI-delta allowance | Real production code |

### Category B: Diagnostic artifacts (per-iteration / per-invocation paths, never overwritten)

These are *evidence frozen at a point in time*. An iteration's findings stay valuable even after the next iteration fixes them — they document what was wrong, and the next reviewer can cite the prior finding ID (`F-014`) to verify the fix.

| Path pattern | Source | Lifecycle |
|---|---|---|
| `findings/prototype/iteration-<N>/consistency.md` | Step 4 Consistency Reviewer | One per prototype-loop iteration |
| `findings/prototype/iteration-<N>/ui-review.md` | Step 5 UI Reviewer | One per prototype-loop iteration |
| `findings/prototype/iteration-<N>/router.md` | Step 6 Router | One per prototype-loop iteration |
| `findings/implementation/iteration-<M>/shallow-review.md` | Step 8b Shallow Review | One per implementation-loop iteration |
| `findings/implementation/iteration-<M>/task-flag.md` | Task agent on `BLOCKED` | Only when the task agent commits a flag |
| `findings/deep-review/pass-<K>/<angle>-<area>.md` | Step 9 Deep Review per `(angle × area)` | One per reviewer per deep-review pass |
| `findings/deep-review/pass-<K>/cross-cutting-<name>.md` | Step 9 cross-cutting reviewers | One per cross-cutting reviewer per deep-review pass |
| `findings/deep-review/pass-<K>/router.md` | Step 10 Router (post-deep-review invocation) | One per deep-review pass |
| `findings/escalations/<ISO-timestamp>.md` | Router Mode C | One per error escalation |
| `findings/pr/<ISO-timestamp>.md` | PR agent on each human-feedback event | One per PR feedback round |
| `logs/<seq>-<agent-name>.md` | Every agentRun on completion | One per agentRun invocation; globally numbered |

**Directory naming.** The `<N>`, `<M>`, `<K>` placeholders in the iteration / pass directory names are zero-padded to **three digits** in the actual filesystem layout — i.e., `findings/prototype/iteration-001/`, `iteration-012/`, `findings/implementation/iteration-003/`, `findings/deep-review/pass-002/`. Counters > 999 are not anticipated in normal operation; they would still pad to at least three digits and grow naturally. Code that resolves these paths must use the padded form.

Counter conventions, all monotonic for the lifetime of a pipeline run:
- `N` — prototype validation attempt; advances **whenever the pipeline (re-)enters the prototype loop at step 1, 2, or 3** (initial run, open-questions short-circuit loop-back, post-incorporation re-run, or loop-back from any downstream routing authority targeting `prd` / `ui-design` / `tech-plan`). The counter is keyed to "we are about to (re-)validate the prototype" — every such attempt gets a fresh `findings/prototype/iteration-<N>/` directory regardless of which planning step we entered at.
- `M` — implementation-loop iteration; advances on every iteration of the 8a/8b cycle.
- `K` — deep-review pass; advances each time step 9 runs (typically once unless step 10 loops back and the implementation loop re-exits with `NO_OP`).

### Why the split

- Live artifacts answer "what should we build?" — only the latest matters. Git's diff is the right tool for "what changed since last iteration."
- Diagnostic artifacts answer "what was wrong, and did we fix it?" — both the current snapshot and prior snapshots are needed at the same time, with stable file paths the next reviewer can reference. Git diff is the wrong tool here.
