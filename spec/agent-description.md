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
- On a fresh project (no `project-context.md` on branch): performs discovery + codebase mapping — tech stack, conventions, existing patterns, prior architectural decisions, out-of-scope notes.
- **Does not post Linear questions.** Records uncertainty in `open-questions.md` with `source: step 1 PRD agent` and `status: open`.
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
- Otherwise: boots Storybook in the sandbox, iterates visually.
- **Required state stories** for every interactive component touched: `default`, `hover`, `focus`, `active`, `disabled`, `loading`, `error`, `empty`. UI Reviewer (step 5) fails the review if any are missing.
- **Prerequisite:** Storybook (or equivalent isolated-component renderer). If absent and the feature requires UI: returns `BLOCKED` with `reason: "missing-prerequisite: storybook"`.
- **Does not post Linear questions.** Records uncertainty in `open-questions.md` with `source: step 2 UI Design agent` and `status: open`.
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
- **Does not post Linear questions.** Records uncertainty in `open-questions.md` with `source: step 3 Tech Plan agent` and `status: open`.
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

**Orchestrator response**
- Findings consumed by Router (Mode B) in step 6.
- `FAILED` → retry.

---

## Step 5 — UI Reviewer agentRun

**Input**
- Initial prompt: pointer to read `ui-design.md`, component source, Storybook (booted in sandbox).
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
- **LLM critique track** (Nielsen-style heuristics, 0–4 scoring) — kept isolated from detector results until final synthesis inside this agentRun.
- Optional: persona walkthroughs (5 fixed archetypes) as scripted browser sessions.
- Zero findings requires explicit justification.
- **No oscillation check** — that responsibility is now in the Router (step 6). The reviewer commits its findings and exits.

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
| `result.requires_human_approval` | `true` \| `false` (Mode B prototype invocation only) |
| `result.findingsPath` | Path to router report |
| `result.reason` | Set when `BLOCKED` |

### Mode A — Question handling

Triggered when `open-questions.md` has entries with `status: open`.

**Input**
- Pointer to read `open-questions.md`, `prd.md`, `ui-design.md`, `tech-plan.md`, `project-context.md`, plus permission to explore the codebase freely.

**Behavior**
1. Reads all `open` questions and surrounding artifacts.
2. **Deduplication.** If two or more open questions ask substantively the same thing, the Router picks one as canonical and marks the others `status: duplicate` with a `**Duplicate of:** Q-XYZ` pointer.
3. **Codebase self-resolution.** For each remaining `open` question, attempts to answer by reading existing code. If determinable, updates the entry in place: `status: resolved-from-codebase` + `**Answer:**` block.
4. Consolidates the remaining unresolved questions into a single Linear comment with proper context and codebase pointers (so the human can answer with minimal back-and-forth). Posts and blocks until human responds.
5. Updates each remaining entry: `status: answered` + the human's answer.
6. **The Router does NOT transition any question to `incorporated`** — that is the source agent's job on re-run. The Router's role ends at recording the answer.
7. Emits `verdict: loop-back` with `jumpTo` set to the **earliest source step** among the now-answered questions (e.g., if questions came from steps 1 and 3, jumps to step 1; the chain then re-runs, each source agent incorporating its own questions).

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
1. **Routing decision.** Reasons about which layer is at fault when reviewers disagree. No fixed precedence rule — the Router weighs severity, layer, scope, reversibility.
   - **Aggregation rule:** any `BLOCKER` finding forces `verdict: loop-back`. Only `WARNING`-only (or empty) findings allow `verdict: proceed`.
2. **Oscillation detection.** Compares each finding in the current iteration to the same point across prior iterations. A position reversal is any of:
   - A `BLOCKER` in iteration N-1 that is silently absent (or now `pass`) in iteration N
   - A passed item in iteration N-1 that is newly flagged `BLOCKER` in iteration N
   - The same finding cycling between `BLOCKER` and `WARNING` across iterations
   - Repeated loop-back to the same layer for the same root cause (≥3 iterations)

   When any reversal is detected, the Router writes a `## Position changes vs. prior iterations` section in its report (see [orchestrator.md § Findings file schema](orchestrator.md)) and uses this evidence to refine the routing decision. Persistent oscillation (≥3 reversals on the same point, or ≥3 loop-backs to the same layer for the same root cause) should bias the Router toward escalating to a human via Mode C rather than continuing the loop.
3. For prototype invocation on `proceed`: emits `requires_human_approval`:
   - `true` (default for material changes) → human gate runs.
   - `false` (only for small changes — copy fixes, isolated typo corrections, minor wording shifts that don't change scope) → human gate skipped; justification required; orchestrator posts a Linear FYI.

**Files written**
- `findings/prototype/iteration-<N>/router.md` (step 6)
- `findings/deep-review/pass-<K>/router.md` (step 10)

### Mode C — Error escalation

Triggered by the orchestrator on error conditions: iteration cap exceeded, non-Router routing-authority returns `BLOCKED`, invariant violations.

**Input**
- Pointer to a context blob describing the error condition + the current branch state.

**Behavior**
- Posts progress summary + the failure to Linear.
- Asks the human what to do (raise cap and continue, abort, take over manually, etc.).
- Proposes a `jumpTo`; human can accept or override.

**Files written**
- `findings/escalations/<ISO-timestamp>.md`

**Orchestrator response (all modes)**
- Mode A: restart at `jumpTo` (earliest source step). `N` advances.
- Mode B (step 6): `proceed` + `requires_human_approval: true` → step 6.5. `proceed` + `false` → step 7. `loop-back` → restart at `jumpTo`.
- Mode B (step 10): `proceed` → step 11. `loop-back` → restart at `jumpTo`.
- Mode C: act on the human's decision (typically restart at chosen `jumpTo`).
- Router itself returns `BLOCKED` → human escalation (no further routing authority above).
- `FAILED` → retry.

---

## Step 6.5 — Human Gate (not an agentRun)

The orchestrator posts the PRD + Storybook URL + tech plan + Router report to Linear and blocks for human approval.

**Outcomes**
- **Approve** → proceed to step 7 (Task Creation).
- **Reject** → restart at the step indicated by human feedback (default: step 1).

Skipped when Router (Mode B) emits `requires_human_approval: false` for a small change.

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
- **Does not post Linear questions.** Ambiguities surface as `BLOCKED` with a reason; routing happens via step 8b.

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
| `desktop-ux` | Agent clicks through UI in desktop viewport. Visual regression vs base. Lighthouse desktop. Keyboard navigation paths. |
| `mobile-ux` | Same UI traversal in mobile viewport. Touch-target sizing. Responsive breakpoints. |
| `accessibility` | axe-core / Lighthouse a11y scan. Semantic HTML check (headings / landmarks / ARIA). Contrast audit. |
| `security` | `npm audit` / `cargo audit`. Full-branch secrets scan. Pattern grep (SQL string concat, `dangerouslySetInnerHTML`, `eval`, …). |
| `performance` | Lighthouse perf. Bundle size diff vs base. User-flow timing. |
| `correctness` | E2E / integration tests. API contract tests vs tech-plan spec. |

Plus angle-specific qualitative review. Zero findings requires explicit justification. **No oscillation check** — Router (step 10) handles cross-pass oscillation detection for deep review.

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
- `migration-safety`: DB migrations reversible and deploy-safe.
- `public-api-surface`: new endpoints / exports listed; breaking changes flagged.
- `constitution-compliance`: alignment with `project-context.md`.

**Orchestrator response (all step 9 reviewers)**
- After all parallel reviewers complete: invoke Router (step 10, Mode B).
- Individual reviewer `FAILED` → retry that reviewer.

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
- Opens PR via `gh pr create` (or equivalent). Description drawn from PRD + tech plan + summary of changes.
- Monitors PR state (CI checks, review comments, requested changes).
- May post Linear questions to clarify ambiguous PR feedback.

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
1. Make the change in the sandbox.
2. Run the project's local checks (`build`, `type-check`, relevant tests) before pushing — these are not full Shallow Review (which only runs on loop-back) but are a minimum sanity gate.
3. Commit with a message referencing the originating PR comment / event.
4. Push to the PR branch.
5. Acknowledge the originating comment / event on the PR.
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
