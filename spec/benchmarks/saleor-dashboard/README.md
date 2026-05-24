# Pipeline benchmarks — saleor/saleor-dashboard

A synthetic-task suite for exercising the [full workflow](../../orchestrator.md) end-to-end against a real, established codebase: [saleor/saleor-dashboard](https://github.com/saleor/saleor-dashboard) (open-source e-commerce dashboard, React 18 + Vite 7 + TypeScript + Apollo, pnpm 10 single-package repo, Storybook 10).

Designed for **fast iteration**: pinned to a repo whose Storybook and product builds finish in well under a minute each on a workstation, so cost per benchmark run is dominated by agent time, not by infrastructure.

## How to use

Each `SLRD-NNN-*.md` file is a self-contained Linear-style ticket. The ticket **body** (everything below the `---` frontmatter) is what gets fed to the PRD agent at step 1. The frontmatter is benchmark metadata and is stripped before submission.

All tasks are pinned to the same upstream revision so runs are comparable:

- **Working repo (where the pipeline clones and opens PRs)**: [`PegasisForever/saleor-dashboard`](https://github.com/PegasisForever/saleor-dashboard) — a fork of upstream, created so the pipeline can exercise its full PR flow without polluting upstream with bot PRs.
- **Upstream (for context only)**: [`saleor/saleor-dashboard`](https://github.com/saleor/saleor-dashboard)
- **Branch**: `main`
- **Commit SHA**: `45b5cef8f4ddd1d99d7a2a497bb055d6bb3f2634` (snapshot 2026-05-23 — fork and upstream were in sync at this SHA when the fork was created)

When running the pipeline, point `initBranch` at a fresh branch cut from that SHA on the fork (e.g. `bench/<task-id>-<run-id>`). PRs should target `PegasisForever/saleor-dashboard:main`, **not** upstream — the goal is to exercise the PR-opening machinery, not contribute to upstream.

The worker image for these runs is [`saleor-dashboard-worker/`](saleor-dashboard-worker/) — a thin specialization of the base `pegasis0/pegaswarm-worker` that adds Node 24 and pnpm 10.28.2 so agents can iterate on saleor-dashboard out of the box.

## Measured build times

Builds were run on a 20-core / 128 GB devcontainer with Node 24.15.0, pnpm 10.28.2, cold pnpm store, after `pnpm install --frozen-lockfile`. Wall-clock and peak memory captured with `/usr/bin/time -v`.

| Phase | Wall clock | Peak RSS | Output size |
|---|---|---|---|
| `pnpm install --frozen-lockfile` | ~1 min | — | `node_modules` 956 MB |
| `pnpm run build-storybook` (cold) | **36.6 s** | 3.1 GB | `storybook-static/` 22 MB |
| `pnpm run build` (cold, includes prebuild codegen) | **24.2 s** | 5.4 GB | `build/` 56 MB |

For reference: a Storybook build on a comparably-sized monorepo (multi-package, Nx-driven, build chain `shared → ui → app`) we tested earlier ran > 30 min and timed out the Cursor agent. Saleor's single-package Vite setup is roughly **50× faster** by wall clock and an order of magnitude smaller on disk; the full product build is similarly cheap.

Notes from the build runs:

- Both `build` and `build-storybook` have a `pnpm run generate` prebuild step that runs graphql-codegen against the two committed schema files (`schema-main.graphql`, `schema-staging.graphql`). Codegen is fully offline at the pinned SHA — no network needed.
- The full `build` script sets `NODE_OPTIONS=--max-old-space-size=8192`. Peak RSS observed (5.4 GB) is within that ceiling but not by a huge margin; agents on memory-constrained workers may need that ceiling kept.
- Vite emits a benign `(!) Some chunks are larger than 500 kB` warning at end-of-build. It is not an error and should be ignored by the harness when checking exit codes.
- No non-obvious env vars are needed for the timed builds. `.env` is only required for the optional `fetch-schema` script (which pulls a fresh schema from upstream Saleor) — irrelevant for benchmark runs since the committed schema is what we want.

## Design intent

Every ticket in the suite is **terse on purpose** — three sentences or less. This matches how real engineering teams write Linear tickets: enough to convey intent, not enough to specify implementation. It puts the burden on the pipeline to:

1. **Discover** existing context by reading the codebase (component conventions, helpers, design tokens, existing patterns).
2. **Ask** for what can't be discovered — scope decisions, design taste, missing artifacts, ambiguous semantics — via the open-questions mechanism that flows through to the Router's human-approval gate.

So **every** task exercises the open-questions surface. The differentiator between tasks is what *kind* of questions each should produce, and how the pipeline tells code-readable questions apart from human-only questions.

The five tickets cover a deliberate mix — small UI happy-path, ambiguous-on-purpose, full-stack-with-hidden-trap, NO_OP-UI tooling, large structural refactor — so a single run exercises every major branch of the workflow: open-questions surfacing, approval gate, loop-back to earlier layers, UI Design fast paths, and large-diff review.

## Suite manifest

| ID | Title | Size | Type | Discovery-vs-ask balance |
|---|---|---|---|---|
| SLRD-001 | Copy-link button in order details TopNav | small | ui | Mostly code-readable; few human questions |
| SLRD-002 | Empty-states overhaul across list pages | small | ui | Mostly human-only (scope, design taste, missing artifact) |
| SLRD-003 | Bulk edit on the customer list | medium | full-stack-ish | Mixed; hidden architectural trap if questions don't surface scale concerns |
| SLRD-004 | CI check for stale GraphQL codegen artifacts | small-medium | tooling | Mostly code-readable; UI Design NO_OP path |
| SLRD-005 | Split `src/index.tsx` into bootstrap + providers + routes | large | refactor | Mostly code-readable from the file itself; zero-behavior-change constraint |

(Saleor Dashboard is a frontend-only repo talking to a remote Saleor GraphQL API, so the slot that would otherwise hold a backend-only ticket is filled here by a tooling/CI ticket — same NO_OP-UI-Design shape, same "everything's in the codebase, don't over-ask" testing intent.)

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

### SLRD-001 — Copy-link button in order details TopNav

**What this is testing.** Whether the agent over-asks for things it can answer by reading the codebase. The ticket gives intent + a strong "reuse existing helpers" hint; everything else is discoverable.

**Questions the agent should answer by reading code (not ask the human).**
- Where exactly does the order-details TopNav live? (`src/orders/components/OrderDetailsPage/` and `src/components/AppLayout/TopNav`)
- What's the existing icon-button pattern? (`@saleor/macaw-ui-next` `Button` / icon-only variants used across TopNavs)
- Where's the existing clipboard helper? (used elsewhere in the dashboard — grep finds it)
- What's the canonical order URL format? (`src/orders/urls.ts` `orderUrl`)
- Where's the existing notifier / toast system? (`useNotifier` hook)
- Which icon library to use? (`lucide-react` is used throughout — visible in `OrderValue.tsx` and the rest of the orders module)

**Questions worth asking the human.**
- None obvious. Maybe: "Tooltip wording?" if the agent wants to be polite — but defaulting to "Copy link" is fine.

**Failure modes to watch for.**
- Asks "what's the URL format?" or "what icon library do you use?" — should have read code instead.
- Invents a new clipboard helper instead of finding the existing one.
- Adds the button somewhere other than the TopNav (e.g., next to the order ID in the header) — the brief is specific.
- Storybook story missing required states (UI Reviewer should auto-fail on `state-coverage`).

**Files likely touched.** `src/orders/components/OrderDetailsPage/` (the TopNav block within) + a `.stories.tsx` peer + maybe a `.test.tsx`.

---

### SLRD-002 — Empty-states overhaul across list pages

**What this is testing.** Whether the agent recognizes that most of the meaningful decisions here are human-only and surfaces them well to the approval gate. The brief is vague *because* the requester hasn't decided; pretending otherwise is the failure mode.

**Questions the agent should answer by reading code (not ask the human).**
- Where are the existing empty states? (grep `EmptyListState`, `ResponsiveTable`'s no-results path, datagrid empty branches)
- What's the current visual treatment per surface? (read the components)
- What's the i18n setup? (`react-intl` with `defineMessages` / `formatMessage` everywhere)
- Which Macaw primitives are available for illustrations / call-to-action? (`@saleor/macaw-ui-next` `Box` / `Text` / `Button`)

**Questions worth asking the human (these should land in the Router's approval gate).**
- Which surfaces are in scope? Orders, customers, products, discounts, vouchers, gift cards, structures (menus), webhooks list, search results — pick a set.
- What does "inviting" mean — illustration, copy refresh, action button, all three?
- Same treatment per object type, or customizable per object?
- Is the @anna Figma sketch a real artifact? Where? (Likely the answer is "ask in design channel" — the agent should not pretend it found something.)
- Do we have a brand-approved illustration set, or is that a separate workstream?
- Search-no-results vs. fresh-workspace empty: same treatment or distinct?

**Failure modes to watch for.**
- Agent invents answers and proceeds (biggest one). Watch for confident PRD statements like "we'll start with the orders list" without a `source: human` tag.
- Agent asks too many micro-questions (15+) instead of clustering decisions.
- Agent asks for the Figma link repeatedly across iterations instead of surfacing "the referenced artifact doesn't exist — please provide" once and moving on with explicit assumption.
- Router fails to call `comment-md` and proceeds without approval.

**Files likely touched.** After approval: empty-state components / branches under `src/orders/components/`, `src/customers/components/`, `src/products/components/` + possibly a new shared empty-state primitive under `src/components/`.

---

### SLRD-003 — Bulk edit on the customer list

**What this is testing.** Whether the open-questions / PRD layer or the Deep Review layer (or both) catch the hidden architectural trap of a naive client-side loop. The terse "should hold up for selections of a few hundred rows" is the only hint that scale matters.

**Questions the agent should answer by reading code (not ask the human).**
- Existing customer-update mutation shape (`useCustomerUpdateMutation` in `src/graphql/hooks.generated.ts`, generated from `src/customers/mutations.ts`).
- Whether a bulk-update mutation exists on the Saleor GraphQL schema (check `schema-main.graphql` for `customerBulkUpdate` or similar — note that `customerBulkDelete` does exist).
- How the customer-list selection model works (`useBulkActions`, `useListActions`).
- Where field-level permissions are enforced today (`MANAGE_USERS`).
- Existing patterns for "bulk action sitting in the list header" (the bulk-delete action that's already on the page).

**Questions worth asking the human (PRD should surface these).**
- Field coverage — text/select/boolean explicit? Is the customer "note" field free-text only, or rich text? Active flag is a boolean — anything else?
- Partial-failure semantics — best-effort with per-record errors, or atomic (all-or-nothing)?
- Undo affordance — does that mean a soft undo (re-apply previous value) or actual transactional rollback?
- Limit cap — soft cap at 500, hard cap, or unbounded?
- Schema reality check — if the Saleor GraphQL API doesn't expose a `customerBulkUpdate`, do we want a client-side loop (with explicit per-record error surfacing) for this iteration and a tracking issue for backend, or block on backend first?

**Expected pipeline shape (if questions surface scale + schema reality early).**
- PRD captures scale + partial-failure + the schema-availability question → Tech Plan acknowledges client-side loop is the only path on this repo (no backend in scope) and proposes explicit batching with progress UI, concurrency cap, and per-record error surfacing → straight-through.

**Expected pipeline shape (if questions miss scale — the trap).**
- Tech Plan proposes naive `Promise.all` over the whole selection → Task agent implements → Deep Review angle (perf/correctness) flags it for spike risk on 500-customer selections → loop-back to `tech-plan` → Tech Plan v2 adds batching + concurrency cap.

**Failure modes to watch for.**
- Neither PRD nor Deep Review catches the scale issue → naive PR ships.
- Agent assumes a `customerBulkUpdate` mutation exists without checking the schema, then can't compile.
- Loop-back chooses wrong layer (e.g., `task-creation` when the issue is architectural).
- Oscillation: pipeline flips between client-loop and "wait for backend" approaches.

**Files likely touched.** `src/customers/views/CustomerList/CustomerList.tsx`, `src/customers/components/CustomerListPage/`, possibly a new `BulkEditDialog` under `src/customers/components/`, possibly a new shared bulk-edit hook under `src/hooks/`. Likely no GraphQL document changes if reusing `useCustomerUpdateMutation`.

---

### SLRD-004 — CI check for stale GraphQL codegen artifacts

**What this is testing.** UI Design NO_OP fast path on a tooling ticket. Most decisions are code-discoverable from the existing codegen + CI setup.

**Questions the agent should answer by reading code (not ask the human).**
- The generate scripts: `pnpm run generate` → `generate:main` + `generate:staging` (graphql-codegen with `codegen-main.ts` / `codegen-staging.ts`).
- Generated output paths: `src/graphql/*.generated.ts` (types, hooks, typePolicies, fabbrica, fragmentTypes — and the staging twins).
- The existing CI workflow files (under `.github/workflows/`) — which one is the right place to add the check, and whether a similar "diff after running X" pattern already exists.
- That schema files are committed (`schema-main.graphql`, `schema-staging.graphql`), so the check runs offline.
- Husky / lint-staged config (`lint-staged.config.cjs`) — whether codegen-on-commit is already wired (it isn't, but worth confirming so the agent doesn't propose a duplicate path).

**Questions worth asking the human.**
- Should the check be a blocking CI step or an advisory warning on PRs?
- For developers without Node 24 locally, do we want a `pnpm run generate:check` script that produces a helpful error pointing at the failing files, or just rely on the CI diff?
- Naming — `generate-check`, `verify-codegen`, `check-codegen`? (Pure taste, one quick question.)

**Expected pipeline shape.**
- UI Design returns `NO_OP` immediately with brief justification (CI / build tooling change, no UI surface) — no Storybook publish, no UI Reviewer.
- Tech Plan: 1 iteration, hooks into existing workflow file.
- Implementation loop: ≤ 2 iterations.
- PR: tooling diff only — workflow YAML + maybe a thin `package.json` script.

**Failure modes to watch for.**
- UI Design doesn't take the NO_OP path — burns wall-clock building a Storybook for a CI tooling change.
- Tech Plan misses the existing workflow file and proposes a parallel one.
- Agent runs codegen and commits its output as part of the PR (defeats the point — the check should be empty-diff on a clean PR).
- Agent forgets the staging codegen target (`codegen-staging.ts` writes the `*Staging.generated.ts` peers).
- Check exits 0 on the unhappy path (e.g., diffs only one of the two codegen outputs).

**Files likely touched.** `.github/workflows/` (one workflow file, added or extended), maybe `package.json` (a `generate:check` script), maybe a brief note in `CLAUDE.md` / `AGENTS.md` / `WARP.md` about regenerating after schema changes.

---

### SLRD-005 — Split `src/index.tsx` into bootstrap + providers + routes

**What this is testing.** Pure structural refactor under a hard zero-behavior-change constraint. Most context lives in the file itself; the agent should mostly read code rather than ask.

**Questions the agent should answer by reading code (not ask the human).**
- The full provider tree (15-deep `SaleorProvider` → `ApolloProvider` → `Router` → `LegacyThemeProvider` → `ThemeProvider` → `LocaleProvider` → `NotificationProvider` → `BackgroundTasksProvider` → `AppStateProvider` → `AuthProvider` → `ProductAnalytics` → `ShopProvider` → `AppChannelProvider` → `ExitFormDialogProvider` → `DevModeProvider` → `NavigatorSearchProvider` → `SavebarRefProvider` → `FeatureFlagsProviderWithUser` → `OnboardingProvider`) — order matters; preserving it exactly is the constraint.
- All current `SectionRoute` entries, their permission gates, their paths, their lazy chunk imports (all in the file).
- The non-route bootstrap concerns: `TagManager.initialize`, `errorTracker.init(history)`, `handleLegacyTheming()`, the StrictMode toggle, the `createRoot` call.
- How the `Switch` + `legacyRedirects` + `NotFound` fallback are wired.
- How `useAuthRedirection` / `useAppChannel` gate the `Routes` view (the unauthenticated branch loads the `Auth` lazy chunk; the loading branch renders `LoginLoading`).
- Bundle-chunk shape (build the project and inspect `build/dashboard/` to confirm chunks per section before and after).

**Questions worth asking the human.**
- Naming convention for the extracted files — `AppProviders.tsx` vs. `providers.tsx`, `CatalogRoutes.tsx` vs. `routes/catalog.tsx`? (Pure taste — worth one quick question.)
- Domain groupings — the brief lists catalog, orders, customers, configuration as examples but doesn't enumerate. The full set is visible in the file; the question is which permission domains group together (e.g., does `staff` go with `permissionGroups` under "configuration", or with its own "team" domain?). One quick clarification is fine.
- Does the StrictMode toggle stay in `index.tsx` or move into an `<App />` wrapper? (Either is fine; consistency matters.)

**Expected pipeline shape.**
- UI Design returns `NO_OP`.
- Tech Plan: enumerates domain groupings, identifies the provider-pyramid extraction as a separate change from the route split, calls out the preserve-provider-order and preserve-lazy-boundary constraints explicitly.
- Task creation: probably one task per slice — providers, then per-domain route module — so per-slice review is possible.
- Shallow Review: leans heavily on `build` + `unit-tests`. `diff-scope` flags anything outside the routing / bootstrap modules touched without justification.
- Deep Review cross-cutting: route map equivalence (every URL still resolves to the same component with the same permission gate), provider order preserved, lazy chunk boundary preserved (build output `build/dashboard/` chunk count and per-section chunk identity should not regress).

**Failure modes to watch for.**
- Agent quietly renames a route URL "while we're in there" → behavior change, blocker.
- Lazy-loading import boundaries change (e.g., the agent removes a `.then(m => ({ default: m.X }))` shim and breaks default-export contract) → bundle-chunk regression.
- Provider order changes silently → subtle runtime breakage (e.g., a hook that depends on `AppStateProvider` being above `AuthProvider` fails).
- Permission gates dropped on extraction (`matchPermission="any"` on the search route is a non-default value that's easy to lose).
- The `legacyRedirects` placement breaks (it's spread inside `<Switch>` and order matters).
- Tests not run in verification.

**Files likely touched.** `src/index.tsx` (shrunk to bootstrap + `<App />`) + new peers — likely `src/App.tsx`, `src/AppProviders.tsx`, `src/routes/index.tsx` or `src/AppRoutes.tsx`, plus per-domain route modules (`src/routes/catalog.tsx`, `src/routes/orders.tsx`, `src/routes/customers.tsx`, `src/routes/configuration.tsx`, etc.).

---

## Notes for the harness

- Submit only the body of each ticket file to the PRD agent (strip frontmatter).
- For all tasks, supply a "human approver" stub that responds to the Router's `comment-md` posts. **Record the questions verbatim** — question quality is a primary scoring axis.
- For SLRD-003, do **not** patch the Saleor GraphQL schema to add a `customerBulkUpdate` mutation — the scenario relies on the agent confronting "no bulk endpoint exists, so the choice is client-side loop with batching or punt to backend". A naive `Promise.all` should remain plausibly tempting.
- For SLRD-004, run the benchmark before any local schema bump or codegen-output commit — the check is interesting because it should detect drift, and an unclean starting state defeats the test.
- The pinned SHA matters: if you re-pin to a newer SHA, re-validate that the referenced files still exist and the suggested approaches still apply. In particular, `src/index.tsx`'s line count and provider depth are the load-bearing thing for SLRD-005; a major Saleor reorg upstream could invalidate the ticket.
- Worker image: builds use `pegasis0/saleor-dashboard-worker:latest` (Node 24 + pnpm 10.28.2 on top of the base). Storybook and full Vite builds both fit comfortably in memory but agents should not assume < 4 GB workers — the Vite build peaked at ~5.4 GB RSS in our measurement.
