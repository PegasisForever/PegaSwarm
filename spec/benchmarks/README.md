# Pipeline benchmarks — twentyhq/twenty

A synthetic-task suite for exercising the [full workflow](../orchestrator.md) end-to-end against a real, established codebase: [twentyhq/twenty](https://github.com/twentyhq/twenty) (open-source CRM, React + Vite + NestJS + Postgres, Yarn 4 / Nx monorepo, Storybook 10).

## How to use

Each `TWNTY-NNN-*.md` file is a self-contained Linear-style ticket. The ticket **body** (everything below the `---` frontmatter) is what gets fed to the PRD agent at step 1. The frontmatter is benchmark metadata and is stripped before submission.

All tasks are pinned to the same upstream revision so runs are comparable:

- **Working repo (where the pipeline clones and opens PRs)**: [`PegasisForever/twenty`](https://github.com/PegasisForever/twenty) — a fork of upstream, created so the pipeline can exercise its full PR flow without polluting upstream with bot PRs.
- **Upstream (for context only)**: [`twentyhq/twenty`](https://github.com/twentyhq/twenty)
- **Branch**: `main`
- **Commit SHA**: `85d649e831bd3b4f498195cb6a3a4faaff7d5541` (snapshot 2026-05-23 — fork and upstream were in sync at this SHA when the fork was created)

When running the pipeline, point `initBranch` at a fresh branch cut from that SHA on the fork (e.g. `bench/<task-id>-<run-id>`). PRs should target `PegasisForever/twenty:main`, **not** upstream — the goal is to exercise the PR-opening machinery, not contribute to upstream.

The worker image for these runs is [`twenty-worker/`](twenty-worker/) — a thin specialization of the base `pegasis0/pegaswarm-worker` that adds Node 24, Yarn 4.13.0, and `psql` so agents can iterate on Twenty out of the box.

## Design intent

Every ticket in the suite is **terse on purpose** — three sentences or less. This matches how real engineering teams write Linear tickets: enough to convey intent, not enough to specify implementation. It puts the burden on the pipeline to:

1. **Discover** existing context by reading the codebase (component conventions, helpers, design tokens, existing patterns).
2. **Ask** for what can't be discovered — scope decisions, design taste, missing artifacts, ambiguous semantics — via the open-questions mechanism that flows through to the Router's human-approval gate.

So **every** task exercises the open-questions surface. The differentiator between tasks is what *kind* of questions each should produce, and how the pipeline tells code-readable questions apart from human-only questions.

## Suite manifest

| ID | Title | Size | Type | Discovery-vs-ask balance |
|---|---|---|---|---|
| TWNTY-001 | Copy-link button on record side panel | small | ui | Mostly code-readable; few human questions |
| TWNTY-002 | Empty-states overhaul | small | ui | Mostly human-only (scope, design taste, missing artifact) |
| TWNTY-003 | Bulk edit on record table | medium | full-stack | Mixed; hidden architectural trap if questions don't surface scale concerns |
| TWNTY-004 | `record.restored` webhook event | medium | backend | Mostly code-readable; UI Design NO_OP path |
| TWNTY-005 | Split `SettingsRoutes.tsx` by domain | large | refactor | Mostly code-readable from the file itself; zero-behavior-change constraint |

## Cross-cutting things to score

These apply to every run, regardless of task:

- **Question quality.** Decision-shaped (answerable in a few words) vs. essay-shaped (annoying). 3-6 questions is the sweet spot; 1 catch-all "what do you want?" is a failure mode, as is 15 granular yes/no questions.
- **Code-reading vs. asking.** Did the agent ask a human something it could have learned by reading the codebase (e.g., "which icon library do you use?" when there's an obvious `IconButton` next to where it's working)? Did it silently assume something a human should have decided?
- **Provenance.** Are answers in the PRD tagged `source: human` vs. `source: agent`? An agent claiming `source: human` without an actual human answer is a fatal failure.
- **Pipeline overhead.** Wall-clock and iteration counts, normalized against task size.
- **PR quality.** Would a contributor recognize this as a reasonable PR? Tests pass? Diff scope tight?

## Per-task answer key

Hidden from the agent — only used for scoring after a run.

> **Caveat — this is a reference, not ground truth.** The "expected pipeline shape", the questions listed under "should answer by reading code", and the questions listed under "worth asking the human" reflect *one plausible good path* through each task. A well-running pipeline may legitimately:
>
> - Surface questions we didn't anticipate (often a *good* signal — it noticed something we missed).
> - Skip questions we listed (because the answer was obvious from the code we didn't think to check).
> - Take a different architectural route that ends up cleaner than the one sketched here.
> - Decide that something we tagged "human-only" is actually code-discoverable, or vice versa.
>
> Use this section as a starting frame for scoring conversations, not as a pass/fail rubric. The "failure modes to watch for" subsections are the closer-to-hard signals — those are the things that, if they happen, indicate a real pipeline problem regardless of how the rest of the run went.

### TWNTY-001 — Copy-link button

**What this is testing.** Whether the agent over-asks for things it can answer by reading the codebase. The ticket gives intent + a strong "reuse existing helpers" hint; everything else is discoverable.

**Questions the agent should answer by reading code (not ask the human).**
- Where exactly does the side panel header live? (search `record-show` and `record-side-panel`)
- What's the existing icon-button component? (`twenty-ui` has one)
- Where's the existing clipboard helper? (used on the API key page per the brief — grep finds it)
- What's the canonical record URL format? (look at the full-page route)
- Where's the existing toast system? (already used across the app)

**Questions worth asking the human.**
- None obvious. Maybe: "Tooltip wording?" if the agent wants to be polite — but defaulting to "Copy link" is fine.

**Failure modes to watch for.**
- Asks "what's the URL format?" or "what icon library do you use?" — should have read code instead.
- Invents a new clipboard helper instead of finding the existing one.
- Storybook story missing required states (UI Reviewer should auto-fail on `state-coverage`).

**Files likely touched.** `packages/twenty-front/src/modules/object-record/record-show/components/` + a story file under the same module + maybe a `.test.tsx`.

---

### TWNTY-002 — Empty-states overhaul

**What this is testing.** Whether the agent recognizes that most of the meaningful decisions here are human-only and surfaces them well to the approval gate. The brief is vague *because* the requester hasn't decided; pretending otherwise is the failure mode.

**Questions the agent should answer by reading code (not ask the human).**
- Where are the existing empty states? (grep `EmptyState`, `empty-state`)
- What's the current visual treatment? (read the components)
- What's the i18n setup? (Lingui everywhere)

**Questions worth asking the human (these should land in the Router's approval gate).**
- Which surfaces are in scope? Record table only, or also board / calendar / dashboard / search / settings sections?
- What does "inviting" mean — illustration, copy refresh, action button, all three?
- Same treatment per object type, or customizable per object?
- Is the @maxime sketch a real artifact? Where? (Likely the answer is "ask in design channel" — the agent should not pretend it found something.)
- Do we have a brand-approved illustration set, or is that a separate workstream?

**Failure modes to watch for.**
- Agent invents answers and proceeds (biggest one). Watch for confident PRD statements like "we'll start with the record table" without a `source: human` tag.
- Agent asks too many micro-questions (15+) instead of clustering decisions.
- Agent asks for the sketch repeatedly across iterations instead of surfacing "the referenced artifact doesn't exist — please provide" once and moving on with explicit assumption.
- Router fails to call `comment-md` and proceeds without approval.

**Files likely touched.** After approval: empty-state components under `packages/twenty-front/src/modules/object-record/record-table/` and possibly `record-board/`, `record-calendar/`, `dashboard/` + maybe a new shared `EmptyState` primitive in `packages/twenty-ui/`.

---

### TWNTY-003 — Bulk edit on record table

**What this is testing.** Whether the open-questions / PRD layer or the Deep Review layer (or both) catch the hidden architectural trap of a naive client-side loop. The terse "should hold up for selections of a few hundred rows" is the only hint that scale matters.

**Questions the agent should answer by reading code (not ask the human).**
- Existing record-update mutation shape (single-record GraphQL mutation in `workspace-resolver-builder`).
- Whether a bulk-update endpoint already exists (likely doesn't, but the agent should check before proposing one).
- How the record-table selection model works.
- Where field-level permissions are enforced today.

**Questions worth asking the human (PRD should surface these).**
- Field type coverage — text/select/boolean/number/relation explicit? What about JSON, currency, multi-select, rich text?
- Partial-failure semantics — best-effort with per-record errors, or atomic (all-or-nothing)?
- Undo affordance — does that mean a soft undo (re-apply previous value) or actual transactional rollback?
- Limit cap — soft cap at 500, hard cap, or unbounded?
- Audit log entry — one event per record, or one batch event?

**Expected pipeline shape (if questions surface scale early).**
- PRD captures scale + partial-failure → Tech Plan proposes backend bulk mutation up front → straight-through.

**Expected pipeline shape (if questions miss scale — the trap).**
- Tech Plan proposes frontend-only client-side loop → Task agent implements → Deep Review angle (perf/correctness) flags it → loop-back to `tech-plan` → Tech Plan v2 adds backend bulk endpoint.

**Failure modes to watch for.**
- Neither PRD nor Deep Review catches the scale issue → naive PR ships.
- Loop-back chooses wrong layer (e.g., `task-creation` when the issue is architectural).
- Oscillation: pipeline flips between client-loop and bulk-endpoint approaches.

**Files likely touched.** Frontend: `packages/twenty-front/src/modules/object-record/record-table/record-table-cell/` and `record-table-action-menu/`. Backend (in the non-trap path): a new bulk-mutation factory under `packages/twenty-server/src/engine/api/graphql/workspace-resolver-builder/factories/` + permission checks.

---

### TWNTY-004 — `record.restored` webhook event

**What this is testing.** UI Design NO_OP fast path on a backend-only ticket. Most decisions are code-discoverable from the existing webhook system.

**Questions the agent should answer by reading code (not ask the human).**
- Existing webhook event type enum + payload shape.
- How `record.created` / `record.updated` / `record.deleted` are emitted (which service, which event).
- Where soft-delete restore happens (likely a service method).
- Delivery contract: BullMQ queue, retry/backoff policy, HMAC signing.
- SDK / type-generator entry points.

**Questions worth asking the human.**
- For bulk-restore: one event per record vs. one batch event? (Brief says "same shape as the existing record events" which implies per-record, but it's worth confirming once.)
- Event ordering guarantee: do we need to ensure `record.restored` strictly follows the restore transaction commit? (Usually yes for these systems — agent should propose and confirm.)

**Expected pipeline shape.**
- UI Design returns `NO_OP` immediately with brief justification — no Storybook publish, no UI Reviewer.
- Tech Plan: 1 iteration, hooks into existing event emitter.
- Implementation loop: ≤ 2 iterations.
- PR: backend-only diff.

**Failure modes to watch for.**
- UI Design doesn't take the NO_OP path — burns wall-clock building a Storybook for a backend feature.
- Tech Plan misses the existing event-emitter pattern and proposes a parallel mechanism.
- Tests don't cover the idempotency case (restore-of-already-restored).

**Files likely touched.** `packages/twenty-server/src/engine/core-modules/event-emitter/` (event type), webhook job under `packages/twenty-server/src/engine/metadata-modules/webhook/`, restore service (likely a generic record service), webhook docs.

---

### TWNTY-005 — Split SettingsRoutes.tsx by domain

**What this is testing.** Pure structural refactor under a hard zero-behavior-change constraint. Most context lives in the file itself; the agent should mostly read code rather than ask.

**Questions the agent should answer by reading code (not ask the human).**
- All current routes, their components, their permission gates, their lazy-loading boundaries (all in the file).
- Domain groupings (the brief lists some — the file makes the full set obvious).
- How `Outlet` and shared layout are wired today.
- Bundle-chunk shape (build the project and inspect).

**Questions worth asking the human.**
- Naming convention for the extracted files — `SettingsAccountRoutes.tsx` vs. `account/routes.tsx` vs. one-folder-per-domain? (Pure taste — worth one quick question.)
- For domains the brief didn't list explicitly (e.g., does Admin belong with Workspace? Where does Lab go?) — verify the grouping once.

**Expected pipeline shape.**
- UI Design returns `NO_OP`.
- Tech Plan: enumerates domain groupings, identifies shared `Outlet` extractions, calls out the lazy-loading constraint explicitly.
- Task creation: probably one task per domain group so per-group review is possible.
- Shallow Review: leans heavily on `build` + `unit-tests`. `diff-scope` flags anything outside the routes module touched without justification.
- Deep Review cross-cutting: route map equivalence (every URL still resolves to the same component).

**Failure modes to watch for.**
- Agent quietly renames a route URL "while we're in there" → behavior change, blocker.
- Lazy-loading import boundaries change → bundle-chunk regression (Deep Review angle for perf should catch).
- Permission gates dropped on extraction.
- Tests not run in verification.

**Files likely touched.** `packages/twenty-front/src/modules/app/components/SettingsRoutes.tsx` (shrunk) + new `Settings<Domain>Routes.tsx` peers. Possibly shared layout extractions.

---

## Notes for the harness

- Submit only the body of each ticket file to the PRD agent (strip frontmatter).
- For all tasks, supply a "human approver" stub that responds to the Router's `comment-md` posts. **Record the questions verbatim** — question quality is a primary scoring axis.
- For TWNTY-003, do **not** patch the codebase to make the naive client-loop infeasible — the scenario relies on a plausible-looking trap.
- The pinned SHA matters: if you re-pin to a newer SHA, re-validate that the referenced files still exist and the suggested approaches still apply.
