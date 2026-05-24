# Agent Descriptions

Per-agent implementation contract for every agentRun in the pipeline. For the flow that composes these agents — phases, loops, routing — see [orchestrator.md](orchestrator.md).

Each entry covers:
- **Input** — what the orchestrator passes as the initial prompt and what files the agent reads
- **Output** — the structured return (status + result payload)
- **Files written** — what gets committed to the working branch
- **Behavior** — internal logic, modes, mechanical checks
- **Orchestrator response** — what the orchestrator does with each return value

All agentRuns share the four-value status model from [agent-primitive.md](agent-primitive.md): `DONE` | `NO_OP` | `BLOCKED` | `FAILED`. Per-agent specializations are called out where relevant.

## Cross-cutting requirements

These rules apply across multiple agents and are documented once in `orchestrator.md`:

- **Review agent discipline** (anti-bias): pure reviewers (steps 4, 5, and all step 9 reviewers) never read prior findings or other reviewers' work — and never read any agent execution logs either. Oscillation detection lives in the routing authorities (Router at steps 6 and 10, Shallow Review at step 8b). See [orchestrator.md § Review agent discipline](orchestrator.md).
- **Findings file schema**: every reviewer and routing-authority agent. See [orchestrator.md § Findings file schema](orchestrator.md).
- **Agent execution logs**: every agentRun writes one `logs/<seq>-<agent-name>.md` on completion, capturing its process (decisions, ambiguities, concerns). Pure reviewers may not read any logs; routing authorities may read all logs; source agents may read their own prior logs. See [orchestrator.md § Agent execution logs](orchestrator.md).
- **File lifecycle**: live-in-place vs per-iteration paths. See [orchestrator.md § File lifecycle and persistence](orchestrator.md).
- **Adversarial framing**: every reviewer. Assume defects exist; classify each finding `BLOCKER` or `WARNING` (no neutral `INFO`); zero findings requires explicit justification.

---

## Step 1 — PRD agentRun

**Input**
- Initial prompt: the Linear ping (initial run) or the loop-back reason (subsequent runs).
- Reads from branch: prior `prd.md`, `project-context.md`, `open-questions.md`.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `NO_OP` \| `FAILED` |
| `result.summary` | One-paragraph summary of changes (empty on `NO_OP`) |

`DONE` is returned whether or not the PRD is complete — committing best-effort state and any new open-questions entries is enough.

**Files written**
- `prd.md` (in place; may be partial if questions are open)
- `project-context.md` (only on fresh-project discovery pass; in place)
- `open-questions.md` (append new `open` entries; transition statuses for questions it originally raised — see below)

**Behavior**
- On a fresh project (no `project-context.md` on branch): performs discovery + codebase mapping — tech stack, conventions, existing patterns, prior architectural decisions, out-of-scope notes. May use the context7 MCP to confirm framework versions / conventions, and the Linear MCP to pull upstream context referenced from the ping.
- **Does not post Linear questions.** Records uncertainty in `open-questions.md` with `source: step 1 PRD agent` and `status: open`. Does not use the ask-question MCP or post Linear comments.
- **Incorporation duty.** On every run, the agent scans `open-questions.md` for entries with `source: step 1 PRD agent` AND `status: answered | resolved-from-codebase`. For each such entry, the agent must:
  1. Reflect the answer in `prd.md` (adjust requirements, scope, acceptance criteria, etc. — or explicitly note "no change needed, existing assumption confirmed").
  2. Transition the question to `status: incorporated`.
  - On re-run (loop-back from Router Mode A), this is the agent's primary job — even if returning `NO_OP` on the PRD content itself, the agent must still mark its answered questions `incorporated`.
- May also transition its own questions to `superseded` (context changed; no longer meaningful) or `withdrawn` (figured it out; no longer needed) when appropriate.

**Orchestrator response**
- `DONE` / `NO_OP` → proceed to step 2.
- `FAILED` → retry with identical arguments.

---

## Step 2 — UI Design agentRun

**Input**
- Initial prompt: a pointer to read `prd.md`, `AGENTS.md`, design tokens, existing components, `open-questions.md`.
- Reads from branch: above plus component source.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `NO_OP` \| `BLOCKED` \| `FAILED` |
| `result.summary` | One-paragraph summary of changes |
| `result.reason` | Set when `BLOCKED` (e.g., `"missing-prerequisite: storybook"`) |

**Files written**
- `ui-design.md` (in place; design notes only)
- Component source files (new or modified, in place)
- `*.stories.tsx` files (in place)
- `open-questions.md` (append new `open` entries; transition statuses for own questions — see incorporation duty below)

**Behavior**
- For features with no UI surface (backend-only, infrastructure, data pipelines): returns `NO_OP` immediately.
- Otherwise: designs in two stages — iterate locally, then publish a long-living deploy.
  - **Iterate locally.** Boots Storybook in the sandbox (typically `yarn storybook` / `npm run storybook`; default URL `http://localhost:6006`) and drives the browser via the chrome-devtools MCP for navigation, snapshots, interaction, and viewport-emulation coverage. Looks up component-library / framework APIs via the context7 MCP. Falls back to the computer-use MCP only when the target cannot be rendered in a browser.
  - **Publish a long-living Storybook deploy** once the design is settled. Allocate a stable subpath and upload the built static bundle (typically `yarn build-storybook` → `./storybook-static/`) via the local-deploy MCP. The returned URL outlives this agentRun's sandbox shutdown. **Save the URL to the `## Storybook URL` section of `ui-design.md`** — that's the contract the UI Reviewer (step 5) and the Router's human-approval gate (step 6) consume. If publishing fails, return `BLOCKED` rather than proceeding without a published URL.
- **Required state stories** for every interactive component touched: `default`, `hover`, `focus`, `active`, `disabled`, `loading`, `error`, `empty`. UI Reviewer (step 5) fails the review if any are missing.
- **Prerequisite:** Storybook (or equivalent isolated-component renderer). If absent and the feature requires UI: returns `BLOCKED` with `reason: "missing-prerequisite: storybook"`.
- **Does not post Linear questions.** Records uncertainty in `open-questions.md` with `source: step 2 UI Design agent` and `status: open`. Does not use the ask-question MCP or post Linear comments.
- **Incorporation duty.** For every question with `source: step 2 UI Design agent` AND `status: answered | resolved-from-codebase`, reflect the answer in `ui-design.md` and/or component code, then transition the question to `status: incorporated`. May also transition own questions to `superseded` or `withdrawn`.

**Orchestrator response**
- `DONE` / `NO_OP` → proceed to step 3.
- `BLOCKED` → invoke Router (Mode C) for human escalation.
- `FAILED` → retry.

---

## Step 3 — Tech Plan agentRun

**Input**
- Initial prompt: pointer to read `prd.md`, `ui-design.md`, component code touched in step 2, `open-questions.md`.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `NO_OP` \| `FAILED` |
| `result.summary` | One-paragraph summary of changes |

**Files written**
- `tech-plan.md` (in place)
- `open-questions.md` (append new `open` entries; transition statuses for own questions — see incorporation duty below)

**Behavior**
- May consult the context7 MCP for library APIs, integration patterns, and version-specific behavior referenced in the plan.
- **Does not post Linear questions.** Records uncertainty in `open-questions.md` with `source: step 3 Tech Plan agent` and `status: open`. Does not use the ask-question MCP or post Linear comments.
- **Incorporation duty.** For every question with `source: step 3 Tech Plan agent` AND `status: answered | resolved-from-codebase`, reflect the answer in `tech-plan.md`, then transition the question to `status: incorporated`. May also transition own questions to `superseded` or `withdrawn`.

**Orchestrator response (deterministic post-step-3 check)**
- **If any entry has `status: open`** → skip steps 4 and 5; invoke Router in Mode A directly.
- **Else if any entry has `status: answered` or `resolved-from-codebase`** → loop back to the earliest source step that owns such a question; that source agent must run its incorporation duty.
- **Else** (every entry in terminal state: `incorporated` / `superseded` / `withdrawn` / `duplicate`) → proceed to steps 4 + 5 in parallel.
- `FAILED` → retry.

---

## Step 4 — Consistency Reviewer agentRun

**Input**
- Initial prompt: pointer to read `prd.md`, `ui-design.md` + Storybook, `tech-plan.md`, `project-context.md`.
- **Review discipline:** must NOT read any prior-iteration findings, sibling reviewers' findings, Router reports, or `open-questions.md`. Reads only primary artifacts.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` (failed reviews still return `DONE`; `FAILED` is execution error only) |
| `result.verdict` | `pass` \| `fail` |
| `result.findingsPath` | Path to findings file |

**Files written**
- `findings/prototype/iteration-<N>/consistency.md`

**Behavior**
- Checks:
  - Contradictions across PRD / UI design / tech plan
  - PRD-simplification opportunities (can simplifying the PRD simplify UI or plan while still meeting intent?)
  - **Pre-implementation architecture review** of the tech plan: Security, API surface, Migration safety, Performance posture, Constitution / `project-context.md` compliance
- BLOCKER / WARNING classification; zero findings requires explicit justification.
- **No oscillation check** — that responsibility is now in the Router (step 6). The reviewer commits its findings and exits.
- **Tools.** Drives Storybook via the chrome-devtools MCP when needed to verify claims in `ui-design.md` against the rendered components. May use the context7 MCP to verify external API / library assumptions in `tech-plan.md`. Per [review agent discipline](orchestrator.md#review-agent-discipline-anti-bias): does NOT use the Linear or ask-question MCPs, and does not read any other agent's logs / findings.

**Orchestrator response**
- Findings consumed by Router (Mode B) in step 6.
- `FAILED` → retry.

---

## Step 5 — UI Reviewer agentRun

**Input**
- Initial prompt: pointer to read `ui-design.md`, component source, Storybook (long-living deploy — URL read from the `## Storybook URL` section of `ui-design.md`; the UI Design agent published it via the local-deploy MCP, so this URL is not localhost).
- **Review discipline:** must NOT read any prior-iteration findings, sibling reviewers' findings, Router reports, or `open-questions.md`. Reads only primary artifacts.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` |
| `result.verdict` | `pass` \| `fail` |
| `result.mechanicalChecks` | Map of check name → `pass` \| `fail` \| `skip` |
| `result.findingsPath` | Path to findings file |

**Files written**
- `findings/prototype/iteration-<N>/ui-review.md`

**Behavior**
- **Mechanical checks** (any failure auto-fails the review):
  - Anti-pattern detector (gradient text via `background-clip`, nested cards, system-default fonts, glassmorphism, etc.)
  - Contrast ratio audit (≥ 4.5:1 body)
  - Touch-target sizing (≥ 44×44)
  - Token purity (no hex/rgb literals outside the token file; no token-to-token references in primitives)
  - State coverage matrix (all required state stories present)
  - Cognitive load checklist (Miller's Law: ≤4 items per group, ≤5 nav items, ≤3 pricing tiers)
  - **Tools.** Static-analysis checks (token purity, anti-pattern source scan, state-story presence) use file reads + grep over the component source. Runtime checks against the running Storybook drive the browser via the chrome-devtools MCP — capturing each state, running measurements (computed styles for contrast, `getBoundingClientRect` for touch targets), an independent Lighthouse accessibility pass, and viewport-emulation coverage.
- **LLM critique track** (Nielsen-style heuristics, 0–4 scoring) — kept isolated from detector results until final synthesis inside this agentRun. Driven from screenshots / snapshots taken via the chrome-devtools MCP over the same Storybook session.
- Optional: persona walkthroughs (5 fixed archetypes) as scripted browser sessions driven via the chrome-devtools MCP.
- Zero findings requires explicit justification.
- **No oscillation check** — that responsibility is now in the Router (step 6). The reviewer commits its findings and exits.
- Per [review agent discipline](orchestrator.md#review-agent-discipline-anti-bias): does NOT use the Linear or ask-question MCPs, and does not read any other agent's logs / findings.

**Orchestrator response**
- Findings consumed by Router (Mode B) in step 6.
- `FAILED` → retry.

---

## Steps 6 and 10 — Router agentRun (multi-mode)

The Router is the sole qualitative routing authority for the prototype loop and post-deep-review decisions. It is invoked at multiple points in the pipeline; the input determines the mode. It is one of two agents (alongside the PR agent) allowed to post Linear questions, and it is the orchestrator's error-escalation handler.

**Output (all modes)**
| Field | Values |
|---|---|
| `status` | `DONE` \| `BLOCKED` \| `FAILED` |
| `result.verdict` | `proceed` \| `loop-back` \| `escalated` |
| `result.jumpTo` | `prd` \| `ui-design` \| `tech-plan` \| `task-creation` (when applicable) |
| `result.findingsPath` | Path to router report |
| `result.reason` | Set when `BLOCKED` |

### Mode A — Question handling

Triggered when `open-questions.md` has entries with `status: open`.

**Input**
- Pointer to read `open-questions.md`, `prd.md`, `ui-design.md`, `tech-plan.md`, `project-context.md`, plus permission to explore the codebase freely.

**Behavior**
1. Reads all `open` questions and surrounding artifacts. May pull additional Linear context via the Linear MCP if the artifacts reference issues, projects, milestones, or documents.
2. **Deduplication.** If two or more open questions ask substantively the same thing, the Router picks one as canonical and marks the others `status: duplicate` with a `**Duplicate of:** Q-XYZ` pointer.
3. **Codebase self-resolution.** For each remaining `open` question, attempts to answer by reading existing code. May consult the context7 MCP for external library behavior. If determinable, updates the entry in place: `status: resolved-from-codebase` + `**Answer:**` block.
4. **Zero-unresolved fast path.** If steps 2 + 3 together leave zero unresolved questions (everything was a duplicate or self-resolved), skip steps 5-7 entirely — no Linear thread is needed. Write the router report noting the resolutions and jump to step 8.
5. Otherwise, consolidates the remaining unresolved questions into a single Linear thread with proper context and codebase pointers (so the human can answer with minimal back-and-forth). Posts via the ask-question MCP and blocks on its wait-for-reply tool until the human responds. May attach supporting screenshots / artifacts via the s3-upload MCP (or via the local-deploy MCP for a static-site snapshot such as a Storybook export) and link them in the thread body; may also use the Linear MCP's attachment tools when attaching directly to a Linear entity.
6. Updates each remaining entry: `status: answered` + the human's answer. Resolves the thread via the ask-question MCP with a decision summary.
7. **The Router does NOT transition any question to `incorporated`** — that is the source agent's job on re-run. The Router's role ends at recording the answer.
8. Emits `verdict: loop-back` with `jumpTo` set to the **earliest source step** among the now-answered / now-resolved questions. The `source` field of each entry uses exactly one of three canonical strings — map directly: `source: step 1 PRD agent` → `jumpTo: "prd"`; `source: step 2 UI Design agent` → `jumpTo: "ui-design"`; `source: step 3 Tech Plan agent` → `jumpTo: "tech-plan"`. Earliest = lowest step number among the entries that gained a non-terminal-but-non-`open` status this run.

**Files written**
- `open-questions.md` (in place; status transitions + answer blocks)
- `findings/prototype/iteration-<N>/router.md`

### Mode B — Reviewer-finding routing

Triggered after the parallel reviewers run (step 6) or after deep review (step 10).

**Input**
- Step 6 invocation: pointer to read
  - Current iteration findings: `findings/prototype/iteration-<N>/consistency.md` and `.../ui-review.md`
  - **All prior iteration findings**: `findings/prototype/iteration-<1..N-1>/consistency.md` and `.../ui-review.md` — needed for oscillation detection
  - Plus planning artifacts
- Step 10 invocation: pointer to read
  - Current pass findings: every file under `findings/deep-review/pass-<K>/`
  - **All prior pass findings**: every file under `findings/deep-review/pass-<1..K-1>/` — needed for oscillation detection
  - Plus planning artifacts

**Behavior**

**Order of operations.** Step 1 runs unconditionally. If it produces `verdict: loop-back`, the Router emits the loop-back immediately and SKIPS steps 2 (oscillation), 3 (approval-required decision), and 4 (the inline gate). Steps 2-4 only apply when step 1 yields `verdict: proceed`.

1. **Routing decision.**
   - **Aggregation rule (hard).** Any `BLOCKER` finding forces `verdict: loop-back`. Only `WARNING`-only (or zero-finding) reviews allow `verdict: proceed`. This is mechanical — no judgment.
   - **`jumpTo` selection (judgment).** When the aggregation rule produces `loop-back` and reviewers point at different layers, the Router picks which layer is at fault by weighing severity, scope, and reversibility. No fixed precedence — pick the layer closest to the root cause.
2. **Oscillation detection.** Compares each finding in the current iteration to the same point across prior iterations. On iteration 1 there are no priors — skip this step. On iteration 2+, a position reversal is any of:
   - A `BLOCKER` in iteration N-1 that is silently absent (or now `pass`) in iteration N
   - A passed item in iteration N-1 that is newly flagged `BLOCKER` in iteration N
   - The same finding cycling between `BLOCKER` and `WARNING` across iterations
   - Repeated loop-back to the same layer for the same root cause (≥3 iterations)

   When any reversal is detected, the Router writes a `## Position changes vs. prior iterations` section in its report (see [orchestrator.md § Findings file schema](orchestrator.md)) and uses this evidence to refine the routing decision. Persistent oscillation (≥3 reversals on the same point, or ≥3 loop-backs to the same layer for the same root cause) should bias the Router toward returning `status: BLOCKED` so the orchestrator escalates via Mode C rather than continuing the loop.
3. For prototype invocation on `proceed`: decides whether human approval is required.
   - **Approval required** (default for material changes) → runs the inline human-approval gate (next step) before returning the verdict.
   - **Skip approval** (only for small changes — copy fixes, isolated typo corrections, minor wording shifts that don't change scope) → skips the gate; justification recorded in `router.md`; posts a Linear FYI via the Linear MCP and returns `proceed` immediately.
4. **Inline human-approval gate** (only when approval is required; prototype invocation only). Runs before returning the final verdict:
   a. Creates a markdown note via the comment-md MCP containing the PRD, UI design summary, the **long-living Storybook URL** read from the `## Storybook URL` section of `ui-design.md` (the UI Design agent published it via the local-deploy MCP), the tech plan, and this Router report. The note's URL is committed to `router.md`.
   b. Posts a Linear question via the ask-question MCP linking to the note. The question text invites the human to either reply with an approval keyword (`approve` / `ok` / `lgtm` / `ship`) to ship the prototype, or describe the changes needed for a loop-back.
   c. Blocks on the ask-question MCP's wait-for-reply tool until the human replies.
   d. **Approval path.** If the reply contains an approval keyword, the Router resolves any open threads on the note via the comment-md MCP, resolves the Linear question via the ask-question MCP with a decision summary, and returns `verdict: proceed`.
   e. **Change-request path.** If the reply requests changes, the Router treats it as routing input — parses the implicated layer and emits `verdict: loop-back` with `jumpTo` accordingly (defaults to step 1 if ambiguous). Resolves the Linear question with a decision summary via the ask-question MCP; leaves the comment-md note in place for the next iteration to update.
   f. **Inline note comments.** While the Linear question is open, the human may leave inline comments on the note. The Router reads and may reply to them via the comment-md MCP for clarification, folding them into its routing context. Threads addressed by the eventual decision are resolved (also via the comment-md MCP) before the Router returns.
5. **Tools.** Step 6 Mode B without the gate, and step 10 Mode B, are primarily reasoning steps over committed files — the Router reads findings files, planning artifacts, and (per routing-authority privilege) all `logs/` entries directly from the branch, with no external integrations. The inline gate at step 4 above (step 6 only, when approval is required) additionally uses the comment-md MCP, the ask-question MCP, and (on the small-change skip path) the Linear MCP. May attach supporting screenshots / static-site exports via the s3-upload or local-deploy MCP and link them from the note body.

**Files written**
- `findings/prototype/iteration-<N>/router.md` (step 6)
- `findings/deep-review/pass-<K>/router.md` (step 10)

### Mode C — Error escalation

Triggered by the orchestrator on error conditions: iteration cap exceeded, non-Router routing-authority returns `BLOCKED`, invariant violations.

**Input**
- Pointer to a context blob describing the error condition + the current branch state.

**Behavior**
- Posts progress summary + the failure to Linear via the ask-question MCP. May attach supporting artifacts via the s3-upload, local-deploy, or Linear MCP (whichever fits the artifact type).
- Asks the human what to do. Blocks on the ask-question MCP's wait-for-reply tool, then resolves the thread once the human responds.
- Returns `status: DONE` plus the chosen `action`:

| `action` | meaning | required fields | typical use |
|---|---|---|---|
| `raise-cap` | Orchestrator extends the iteration budget and continues from the failure point. | `additionalIterations` (positive integer) | Pipeline is close to converging but ran out of budget. |
| `abort` | Orchestrator throws `FatalError`. All committed work is preserved on the working branch. | — | Human will take manual control. |
| `loop-back` | Orchestrator restarts at `jumpTo`. | `jumpTo` ∈ `prd` \| `ui-design` \| `tech-plan` \| `task-creation` | Routes back into the pipeline at a specific layer. |

`status: BLOCKED` is reserved for the unusual case where Mode C itself cannot complete (e.g., Linear posting fails irrecoverably).

**Files written**
- `findings/escalations/<ISO-timestamp>.md`

**Orchestrator response (all modes)**
- Mode A: restart at `jumpTo` (earliest source step). `N` advances.
- Mode B (step 6): `proceed` → step 7 (the human-approval gate, if any, has already been handled inline by the Router). `loop-back` → restart at `jumpTo` (may originate from reviewer findings or from a human change-request during the inline gate).
- Mode B (step 10): `proceed` → step 11. `loop-back` → restart at `jumpTo`.
- Mode C: act on the human's decision (typically restart at chosen `jumpTo`).
- Router itself returns `BLOCKED` → human escalation (no further routing authority above).
- `FAILED` → retry.

---

## Step 6.5 — Human Gate (handled inline by Router)

No longer a standalone orchestrator step. The Router (step 6, Mode B prototype invocation) runs the gate inline whenever it decides approval is required — creating a markdown note via the comment-md MCP carrying the PRD + Storybook URL + tech plan + Router report, posting a Linear question via the ask-question MCP linking to the note, and blocking on its wait-for-reply tool until the human replies. An approval keyword in the reply resolves the thread and emits `verdict: proceed`; a change request emits `verdict: loop-back` with `jumpTo` derived from the human's feedback (default: step 1). See [Steps 6 and 10 § Mode B — Inline human-approval gate](#mode-b---reviewer-finding-routing).

Skipped when the Router (Mode B) judges the change small enough to skip approval — in that case the Router posts a Linear FYI via the Linear MCP and returns `proceed` immediately.

---

## Step 7 — Task Creation agentRun

**Input**
- Initial prompt: pointer to read `prd.md`, `ui-design.md`, `tech-plan.md`, `project-context.md`, and prior `tasks.md` (if loop-back).

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `NO_OP` \| `FAILED` |
| `result.taskCount` | Number of tasks created or modified |

**Files written**
- `tasks.md` (in place)

**Behavior**
- Each task entry contains: `id` (hash-based for collision safety), `status` (`pending` / `done` / `cancelled` / `superseded`), `priority`, `description`, `blocked_by` (acyclic), `discovered_from` (optional), `supersedes` (optional, atomically transitions target to `superseded`), `context` (pre-cited excerpts with `[Source: path#section]` citations — bare pointers not acceptable), `acceptance` (observable, mechanically-checkable criteria).
- On loop-back: may transition obsolete tasks to `status: cancelled`.
- **Tools.** May consult the context7 MCP when drafting `context` excerpts that depend on external library APIs. Does not use the chrome-devtools, ask-question, or Linear MCPs — this agent only reads existing artifacts and writes `tasks.md`.

**Orchestrator response**
- `DONE` / `NO_OP` → enter implementation loop (step 8a).
- `FAILED` → retry.

---

## Step 8a — Task agentRun

**Input**
- Initial prompt: pointer to read `tasks.md`, the most recent shallow review findings (if any), planning artifacts. Selection rule explicit in prompt.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `NO_OP` \| `BLOCKED` \| `FAILED` |
| `result.taskId` | ID of the task worked on (`null` if `NO_OP`) |
| `result.discoveredTasks` | IDs of any newly appended tasks |
| `result.reason` | Set when `BLOCKED` (`"blocked_by-cycle"`, `"all-tasks-blocked-no-progress"`, `"ui-delta-out-of-scope"`, `"plan-contradiction"`, …) |

**Files written**
- Source code files (in place; the actual implementation)
- `tasks.md` (mark task `done`; append discovered tasks; transition `supersedes`)
- `findings/implementation/iteration-<M>/task-flag.md` (only when `BLOCKED`)

**Behavior**
- **Selection priority**:
  1. Outstanding review findings from the previous iteration (highest priority — the finding *is* the work).
  2. Unblocked pending tasks (every entry in `blocked_by` has `status: done`). Among unblocked, higher `priority` wins.
- **Cycle detection:** verifies `blocked_by` graph has no cycles before picking work; cycle detected → `BLOCKED` with `reason: "blocked_by-cycle"`.
- **No-progress detection:** if every pending task is blocked but no cycle is present → `BLOCKED` with `reason: "all-tasks-blocked-no-progress"`.
- **Minor UI delta allowance:** may make small mechanical UI changes (adding states to existing components, copy fixes, props for new data shapes) without loop-back. May NOT create new components, change layouts, or modify design tokens — those return `BLOCKED` with `reason: "ui-delta-out-of-scope"`.
- Returns `NO_OP` only if `tasks.md` has no `pending` items AND no outstanding review findings (both conditions explicitly verified).
- **Does not post Linear questions.** Ambiguities surface as `BLOCKED` with a reason; routing happens via step 8b. Does not use the ask-question or Linear MCPs.
- **Tools.** For UI verification while implementing or extending components, drives Storybook / the dev server via the chrome-devtools MCP (navigation, snapshots, interaction, viewport emulation). For library API lookups, may use the context7 MCP. Falls back to the computer-use MCP only when the target cannot be rendered in a browser.

**Orchestrator response**
- `DONE` → invoke step 8b in post-DONE mode.
- `NO_OP` → exit implementation loop; proceed to step 9.
- `BLOCKED` → invoke step 8b in post-BLOCKED mode. Do NOT retry.
- `FAILED` → retry with identical arguments.

---

## Step 8b — Shallow Review agentRun (multi-mode)

Sole routing authority for the implementation loop.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` (execution error only) |
| `result.verdict` | `pass` \| `continue-with-fix` \| `loop-back` |
| `result.jumpTo` | `prd` \| `ui-design` \| `tech-plan` \| `task-creation` (when `loop-back`) |
| `result.mechanicalChecks` | Map of check name → `pass` \| `fail` \| `skip` |
| `result.findingsPath` | Path to findings file |

**Files written**
- `findings/implementation/iteration-<M>/shallow-review.md` (always, including on `pass`)

### Mode: post-DONE

Shallow Review in this mode is a hybrid: it both reviews the diff (a reviewer task) AND routes (a routing-authority task). As the **routing authority for the implementation loop**, it is exempt from the pure-reviewer independence rule — it reads prior iteration findings to detect oscillation, mirroring the Router's responsibilities at steps 6 and 10.

**Input**
- Initial prompt:
  - The just-completed task ID, pointer to the diff since the previous task's commit, the task entry in `tasks.md`, `tech-plan.md`
  - **All prior iteration findings:** `findings/implementation/iteration-<1..M-1>/shallow-review.md` — for oscillation detection
  - Mechanical check list + adversarial framing

**Behavior**
1. **Diff review (review work).**
   - **Mechanical checks** (any failure auto-fails):
     - Build / compile
     - Type check
     - Linter
     - Full unit test suite (new tests pass AND no regressions)
     - Diff scope check (files actually modified match task's declared context and acceptance)
     - Acceptance → test mapping (every acceptance checkbox has a corresponding test exercising it)
     - Secrets / credentials scan (gitleaks-style)
     - Dependency manifest diff (new deps surfaced for reviewer judgment)
   - **Tools.** All mechanical checks execute through the shell (the project's `yarn` / `pnpm` / `cargo` scripts, `gitleaks` or equivalent, manifest diff via `git diff`). UI smoke checks of the new diff, when the diff touches rendered UI, drive the running app via the chrome-devtools MCP. Does not use the ask-question or Linear MCPs.
   - **Adversarial qualitative review:** BLOCKER/WARNING classification; zero findings requires justification.
2. **Oscillation detection (routing work).** Compares current findings to prior implementation-loop iterations. Position reversals (`BLOCKER`↔`pass` on the same point, repeated loop-backs to the same layer ≥3 times) are documented in a `## Position changes vs. prior iterations` section. Persistent oscillation biases toward escalating via Router Mode C rather than continuing the loop.
3. **Routing decision** based on findings + oscillation evidence.

### Mode: post-BLOCKED

**Input**
- Initial prompt: pointer to `findings/implementation/iteration-<M>/task-flag.md`.

**Behavior**
- Skip mechanical checks (no real diff).
- Read flag's `reason`; emit `verdict: loop-back` with `jumpTo`:
  - `blocked_by-cycle` → `task-creation`
  - `all-tasks-blocked-no-progress` → `task-creation`
  - `ui-delta-out-of-scope` → `ui-design`
  - `plan-contradiction` (with implicated layer in flag) → that layer
  - Other → `task-creation` with reason in findings file.
- **Never returns `pass` or `continue-with-fix`.**

**Orchestrator response**
- `verdict: pass` → return to step 8a (next iteration).
- `verdict: continue-with-fix` → return to step 8a (next iteration; agent picks up findings as top-priority work).
- `verdict: loop-back` + `jumpTo: prd / ui-design / tech-plan` → restart Prototype Loop at that step. After full re-validation, return to implementation loop.
- `verdict: loop-back` + `jumpTo: task-creation` → restart at step 7.
- `FAILED` → retry.

---

## Step 9 — Deep Review (parallel)

Step 9 spawns multiple agentRuns: one coordinator + one per `(angle × area)` combination + one per cross-cutting check, all running in parallel.

### 9-coord — Feature Area Coordinator agentRun

**Input**
- Initial prompt: pointer to read the cumulative diff since the base branch, plus planning artifacts.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` |
| `result.areas` | List of `{ id, description, touched_files }` |
| `result.crossCuttingChecks` | List of relevant check names |

**Files written**
- None permanent (output in structured return).

**Orchestrator response**
- `DONE` → spawn parallel reviewers: one per `(predefined-angle × identified-area)` plus one per cross-cutting check.
- Empty `areas` → only cross-cutting reviewers run.
- `FAILED` → retry.

### 9-angle — Deep Review agentRun (per angle × area)

**Input**
- Initial prompt: the angle name (e.g., `desktop-ux`), the area name (e.g., `checkout-flow`), pointer to read the diff scoped to the area + planning artifacts, angle-specific mechanical check list, adversarial framing.
- **Review discipline:** must NOT read any prior-pass findings, sibling reviewers' findings, Router reports, or `open-questions.md`. Reads only primary artifacts.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` |
| `result.verdict` | `pass` \| `fail` |
| `result.mechanicalChecks` | Map of check name → `pass` \| `fail` \| `skip` |
| `result.findingsPath` | Path to findings file |

**Files written**
- `findings/deep-review/pass-<K>/<angle>-<area>.md` (always)

**Behavior (mechanical checks per angle)**
| Angle | Mechanical checks |
|---|---|
| `desktop-ux` | Drives the UI in a desktop viewport via the chrome-devtools MCP for navigation, interaction, keyboard nav, screenshots, snapshot-based semantic-HTML / ARIA inspection, and Lighthouse audits covering **both** performance (desktop preset) and **accessibility** categories — a11y lives inside the UX angle, not as a separate angle. Visual regression compares screenshots vs base. Also verifies the rendered UX against PRD acceptance criteria (`prd-conformance`). |
| `mobile-ux` | Same UI traversal in a mobile viewport via the chrome-devtools MCP (using its viewport-emulation tools alongside the same interaction tools as `desktop-ux`). Touch-target sizing measured through scripted measurement + snapshot inspection. Responsive breakpoints validated by alternating viewport resizes with screenshots. Runs a Lighthouse accessibility audit in the mobile viewport. Also verifies the rendered mobile UX against PRD acceptance criteria. |
| `security` | `npm audit` / `cargo audit` via shell. Full-branch secrets scan via shell tooling (e.g., `gitleaks`). Pattern grep over the diff (SQL string concat, `dangerouslySetInnerHTML`, `eval`, …). No external integrations. |
| `performance` | **Frontend:** Lighthouse performance audits, network / console traces, and memory snapshots driven via the chrome-devtools MCP; bundle-size diff via shell. **Backend:** SQL-performance review of new / changed queries (N+1, full scans, missing indexes, unbounded results, queries inside loops) using `EXPLAIN ANALYZE` or slow-query tooling when the project provides it; per-handler latency review for blocking I/O, expensive serialization, cache-miss work. Checks not applicable to the assigned area are reported as `skip`. |
| `correctness` | E2E / integration tests via shell. API contract tests vs tech-plan spec via shell. When contract tests exercise an HTTP surface in-browser, may drive the chrome-devtools MCP. Also owns: PRD-conformance (every acceptance criterion traceable to code), constitution compliance vs `project-context.md`, and test-coverage gaps (every acceptance criterion AND obvious edge case has a test). |
| `simplify` | Read-only review of the diff for unjustified complexity. Mostly source grep + the context7 MCP for library lookups. Surfaces abstraction opportunities (near-duplicate code paths), readability problems (long bodies / poor names / restating-the-obvious comments), reuse gaps (hand-rolled code that the rest of the repo already implements), and library-substitution candidates (hand-rolled standard utilities). Findings are typically WARNING — style preferences alone don't BLOCK. |

Plus angle-specific qualitative review. Zero findings requires explicit justification. **No oscillation check** — Router (step 10) handles cross-pass oscillation detection for deep review. Per [review agent discipline](orchestrator.md#review-agent-discipline-anti-bias): does NOT use the Linear or ask-question MCPs, and does not read any other agent's logs / findings.

**The per-angle check lists above are a baseline, not a ceiling.** They name the mandatory floor of mechanical work each angle owes. If the reviewer notices something the listed checks don't cover but that clearly belongs to its angle — a perf concern on a code path the listed checks didn't sample, a UX failure mode the listed checks would have missed, an a11y regression specific to this feature, an unusual data-flow gap — it must flag a finding under the adversarial rules and MAY append a new entry to `mechanicalChecks` with a descriptive name (e.g., `form-resubmission-race`, `session-fixation`, `memo-cache-eviction`). The mandate is to find what's wrong with the diff from the angle's perspective; the listed checks exist so reviewers don't miss the obvious, not to bound the search.

### 9-cross — Cross-cutting Review agentRun

**Input**
- Initial prompt: the check name, pointer to read the cumulative diff + planning artifacts, check-specific instructions.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` |
| `result.verdict` | `pass` \| `fail` |
| `result.findingsPath` | Path to findings file |

**Files written**
- `findings/deep-review/pass-<K>/cross-cutting-<name>.md` (always)

**Behavior per check**
- `migration-safety`: DB migrations reversible and deploy-safe. Static analysis over the migration files plus shell execution of migration up/down in a scratch DB.
- `public-api-surface`: new endpoints / exports listed; breaking changes flagged. Static analysis over the diff plus shell execution of any project-provided API-surface generators or diff tools.

Constitution compliance is no longer a cross-cutting check — it now lives inside the `correctness` angle. Migration safety and public-API surface remain cross-cutting because they are not area-scoped (migrations and the public API are global concerns).

Cross-cutting reviewers rely on file reads + shell tooling; they do not use the chrome-devtools, Linear, ask-question, or other external MCPs. Per [review agent discipline](orchestrator.md#review-agent-discipline-anti-bias): does not read any other agent's logs / findings.

**Orchestrator response (all step 9 reviewers)**
- After all parallel reviewers complete: invoke the **Merge Findings helper** (see § 9-merge below) to fan-in their per-branch findings.
- Then invoke Router (step 10, Mode B).
- Individual reviewer `FAILED` → retry that reviewer.

### 9-merge — Merge Findings helper agentRun

Workflow helper, not part of the spec's agent role taxonomy. Pure git plumbing: each parallel reviewer at step 9 (and each parallel reviewer at steps 4+5 in the prototype loop) pushes its own branch with findings on a unique file path; this helper merges all of them back so the downstream Router sees every finding on one branch.

**Input**
- Initial prompt: list of branch names to merge.

**Output**
| Field | Values |
|---|---|
| `status` | `DONE` \| `FAILED` |
| `result.mergedBranches` | List of branches successfully merged |
| `result.conflictsResolved` | Count of merge conflicts the agent had to resolve manually |

**Behavior**
- `git fetch origin <branches...>`; retry once on failure, otherwise return `FAILED`.
- `git merge --no-ff --no-edit origin/<branch>` for each branch in turn (no cherry-picks, no squashes — real merges so the commit graph stays accurate).
- **Conflict resolution.** Reviewer file paths are disjoint by design, so true conflicts should not occur. If git reports one anyway, resolve with the **union strategy**: keep both sides' content (drop the `<<<<<<<` / `=======` / `>>>>>>>` markers while preserving every line between them). Never `--ours` or `--theirs` — both would drop a reviewer's findings.
- `git push origin HEAD` once all merges succeed.
- `NO_OP` and `BLOCKED` do not apply — there is always at least one branch to merge, and the work is mechanical. Any irrecoverable error is `FAILED`.

**Files written**
- No findings file. Only merge commits + the standard agent log.

**Orchestrator response**
- `DONE` → proceed to the next step (Router in step 10 after deep review; Router Mode B in step 6 after prototype reviewers).
- `FAILED` → retry.

---

## Step 11 — PR agentRun (long-lived)

The PR agentRun opens the PR and **keeps running until merged or closed**. It is a routing-authority agent (can route back into the pipeline on human PR feedback) and is one of two agents allowed to post Linear questions.

**Input**
- Initial prompt: working branch name, base branch name, pointer to read PRD + tech plan + findings for PR-description generation.

**Output (terminal or intermediate)**
| Field | Values |
|---|---|
| `status` | `DONE` \| `BLOCKED` \| `FAILED` |
| `result.verdict` | `merged` (terminal) \| `loop-back` (intermediate) |
| `result.jumpTo` | `prd` \| `ui-design` \| `tech-plan` \| `task-creation` (when `loop-back`) |
| `result.prUrl` | URL of the submitted PR |
| `result.reason` | Set when `BLOCKED` (e.g., `"branch-protection-mismatch"`, `"no-remote"`, `"missing-auth"`) |

**Files written**
- `findings/pr/<ISO-timestamp>.md` on each human-feedback event.

**Behavior**
- Opens PR via shell (`gh pr create` or equivalent). Description drawn from PRD + tech plan + summary of changes; may attach supporting screenshots via the s3-upload MCP and inline-link them in the description.
- Monitors PR state (CI checks, review comments, requested changes) via shell (`gh pr view`, `gh pr checks`, `gh api …`) and via the Linear MCP's diff tools when the PR is linked to a Linear diff.
- May post Linear questions to clarify ambiguous PR feedback via the ask-question MCP (blocking on its wait-for-reply tool, then resolving the thread once resolved). May attach supporting screenshots via the s3-upload MCP or the Linear MCP's attachment tools.

**Per-event decision: direct fix vs. loop-back.**

For every PR event (comment, requested change, CI failure), the PR agent classifies the work required as either *small* or *substantive*, then acts accordingly:

| Classification | What the agent does | What the agent does NOT do |
|---|---|---|
| **Small** — commit and push directly to the PR branch | Apply the change in the sandbox, commit, push. PR branch is updated; reviewers see the fix without restarting the pipeline. | No loop-back; no re-run of planning, implementation, or deep review. No status return until either another event arrives or the PR merges. |
| **Substantive** — return `verdict: loop-back` + `jumpTo` | Returns intermediate routing decision. Orchestrator restarts at the indicated step. Once changes commit and push, this agentRun is re-invoked and resumes monitoring (PR branch updated, not closed). | No direct commit. |

**What counts as "small"** (direct fix path):
- Typo / copy fixes (in code comments, docs, error messages, or UI strings — provided no business logic depends on the wording)
- Formatting / lint auto-fix output already produced by the bot
- Trivial CI fixes (re-trigger a flaky test; bump a snapshot file the reviewer explicitly asked for)
- Adding missing test cases for already-passing behavior (no production code change)
- Renaming an internal variable or helper for clarity, no signature changes
- Removing dead code the reviewer flagged

**What counts as "substantive"** (loop-back path):
- Any behavioral or contract change (API shape, return values, error handling logic, validation rules)
- New tests that require production-code changes to pass
- Adding, removing, or restructuring components / endpoints / migrations
- Architectural pushback ("we shouldn't use Redis here")
- Anything that would invalidate the pipeline's prior mechanical checks (build, type, unit tests) or planning artifacts
- CI failure that is not a known flake (route to `jumpTo: task-creation` typically)
- Anything the agent is unsure about — when uncertain, treat as substantive

**Decision discipline.** The agent must err on the side of `substantive` when in doubt. The cost of an unnecessary loop-back is one extra cycle through Shallow Review (which already runs fast); the cost of an incorrect direct fix is bypassing every quality gate the pipeline exists to enforce. If the small/substantive classification itself is unclear and the agent cannot resolve it from PR context alone, it may post a Linear question for clarification before acting.

**Direct fix workflow detail.** When the agent takes the direct-fix path, it must:
1. Make the change in the sandbox. For UI-touching small fixes, may verify the rendered result via the chrome-devtools MCP before committing.
2. Run the project's local checks (`build`, `type-check`, relevant tests) via shell before pushing — these are not full Shallow Review (which only runs on loop-back) but are a minimum sanity gate.
3. Commit with a message referencing the originating PR comment / event.
4. Push to the PR branch via shell (`git push`).
5. Acknowledge the originating comment / event on the PR (`gh pr comment` for GitHub-side acknowledgement, or via the Linear MCP if the feedback came through Linear).
6. Return to monitoring (no `loop-back`, no exit).

**Orchestrator response**
- `status: DONE` + `verdict: merged` → pipeline complete; return `prUrl` to user.
- `verdict: loop-back` → restart at `jumpTo`. Re-invoke this agentRun after changes push.
- `BLOCKED` → invoke Router (Mode C) for human escalation.
- `FAILED` → retry.

---

## Iteration counters (orchestrator-maintained)

Three monotonic counters for the lifetime of a pipeline run:
- **`N`** — prototype validation attempt; advances whenever the pipeline (re-)enters the prototype loop at step 1, 2, or 3 (initial run, open-questions short-circuit loop-back, post-incorporation re-run, or any downstream loop-back targeting `prd` / `ui-design` / `tech-plan`). Every fresh attempt writes to a new `findings/prototype/iteration-<N>/` directory.
- **`M`** — implementation-loop iteration; advances on every iteration of the 8a/8b cycle.
- **`K`** — deep-review pass; advances each time step 9 runs.

Plus a global iteration counter across all agentRun invocations. On cap-exceeded, the orchestrator invokes Router (Mode C) for human escalation. The run is **not** auto-failed; all committed work is preserved.
