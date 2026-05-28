/**
 * Reusable prompt snippets shared across multiple agents in the full
 * workflow. Each snippet has a single, well-defined responsibility and is
 * meant to be dropped into a per-agent prompt builder with template-literal
 * interpolation.
 *
 * File-content templates (PRD body, findings schema, log schema, etc.) live
 * in `artifacts.ts`. These snippets are about *behavior* (rules, discipline,
 * lifecycle hints).
 */

import {
  AGENT_LOG_TEMPLATE,
  FILES,
  FINDINGS_TEMPLATE,
} from "./artifacts.ts"

/**
 * Brief map of the pipeline so an agent reading "Step 3 UI Reviewer" or
 * "Router Mode A" knows what the surrounding context is, without seeing
 * other agents' prompts.
 */
export const PIPELINE_OVERVIEW = `
# Pipeline overview

You are one agent in a multi-step pipeline. You only see your own prompt and the working branch's file system — never any other agent's prompt.

- **Step 1 Planning** writes \`prd.md\`, \`ui-design.md\`, \`tech-plan.md\` (and \`project-context.md\` on a fresh project), publishes a long-living Storybook deploy, and asks the human directly (via \`external-communications\` CLI) for uncertainty that survives the decision-threshold test.
- **Steps 2 + 3 Consistency Reviewer + UI Reviewer** review prototype artifacts in parallel (pure reviewers).
- **Step 4 Router** routes after reviews (Mode A) and owns the inline human-approval gate. Mode B is error escalation.
- **Step 5 Task Creation** decomposes work into \`tasks.md\` entries with cited \`context\` excerpts and mechanically-checkable \`acceptance\` criteria.
- **Step 6a Task agent + Step 6b Shallow Review** implement and review tasks in a tight loop; Shallow Review is the routing authority.
- **Step 7 Deep Review** runs a coordinator + parallel (angle × area) reviewers + parallel cross-cutting reviewers, then merges findings.
- **Step 8 Router** routes after deep review (no inline gate — step 4's gate already passed).
- **Step 9 PR agent** opens the PR and stays alive until merge, classifying each event as a direct fix or a loop-back.

**Loop-back** restarts at the indicated step when a downstream agent finds a problem rooted upstream; if you are re-entered, the prompt will tell you so.

**Per-invocation prompt.** Iteration / pass / sequence numbers and paths embedded in your prompt are set fresh for THIS invocation — do not derive or increment them.
`.trim()

/**
 * Note about tooling. Prompts point at MCP servers by purpose, not at
 * specific tool function names — the agent picks the right tool from the
 * named MCP for the job. Concrete MCP names may also vary in the runtime
 * inventory; use whichever serves the same purpose.
 */
export const TOOL_NAMING_NOTE = `
# Tooling

"Use the X MCP" means: explore the MCP's inventory and pick the functions for the job — prompts don't enumerate exact function names. Available MCPs by purpose:

- **chrome-devtools MCP** — browser automation (navigate, click, snapshot a11y tree, screenshots, Lighthouse, perf traces, network/console, emulate viewports, evaluate scripts). Default for web UI.
- **computer-use MCP** — OS-level fallback when the target can't render in a browser.
- **comment-md MCP** — threaded markdown notes for packaging long-form review materials for human approval.
- **local-deploy MCP** — allocate a UUID subpath and upload a static-site bundle (Storybook + other static artifacts).
- **s3-upload MCP** — upload a file, get a public URL (evidence: screenshots, logs).
- **linear MCP** — read issues / projects / milestones / documents / comments / attachments. Planning, Router, and PR agent may WRITE; downstream reviewers and Task agent are read-only.
- **\`external-communications\` CLI** (NOT an MCP — Python subprocess at \`~/.local/bin/external-communications\` baked into the worker image) — create / reply / resolve a Linear question thread, block on the next reply OR PR activity (\`wait-question-thread-or-github-activity\`). Used by Planning (human questions), Router (step 4 approval gate, Mode B escalation), and PR agent (post-open monitor loop). Handles long-blocking outside the MCP transport's ~60s per-call cap. Session ID is auto-managed; prompts pass \`--linear-channel-id\` + per-call args.
- **context7 MCP** — resolve a library ID and query versioned API / convention docs.

If a runtime tool has a different prefix (e.g., \`mcp__claude_ai_*\`), use whichever serves the same purpose.
`.trim()

/**
 * Note about local-deploy URL rewriting. The URL returned by
 * \`local-deploy_upload_website\` and committed to artifacts (\`ui-design.md\`,
 * comment-md notes, Linear threads) is the *public* address intended for the
 * human approver. From inside a worker container the public host is not
 * reachable; agents must rewrite to the docker-network alias before fetching.
 */
export const LOCAL_DEPLOY_HOST_REWRITE_NOTE = `
# Local-deploy URL rewriting

\`local-deploy_upload_website\` returns \`http://localhost:11000/<uuid>\` — the **public** address for the human approver. Persist this verbatim in artifacts (\`ui-design.md\`, comment-md, Linear, findings).

\`localhost:11000\` is NOT reachable from inside the worker container. Before fetching from the sandbox, rewrite host only:

| Persist (public) | Fetch (sandbox) |
|---|---|
| \`http://localhost:11000/<uuid>/...\` | \`http://local-deploy:11000/<uuid>/...\` |

Same rewrite applies to other compose-network services (e.g., \`comment-md\` at \`localhost:3210\` → \`comment-md:3210\`). Never store the docker form in an artifact — the human can't reach it.
`.trim()

export const STATUS_RULES = `
# Status field & commit-and-push rule

Your response MUST conform to the runtime's JSON output schema (which enumerates the \`status\` values you may return — don't invent others). Common values:

- \`DONE\` — work complete, required files committed and pushed.
- \`NO_OP\` — inspected prior artifacts, nothing in your area needs to change this iteration.
- \`BLOCKED\` — irreconcilable obstacle; commit any flag files, then return with the required \`reason\` field.
- \`FAILED\` — execution error to retry. Side-effect-free.

**Commit-and-push rule.** Before returning ANY non-\`FAILED\` status, commit and push your agent log file (\`git push origin HEAD\`). On \`DONE\`, also commit your artifact files. On \`NO_OP\` / \`BLOCKED\`, the log alone is enough. Push the current branch directly — the sandbox started you on a fresh one.

**Routing-authority status mapping.** When the schema has both \`status\` and \`verdict\` / \`action\` (Router, Shallow Review, PR agent, Router Mode B): \`status: DONE\` for every successful routing decision regardless of verdict; \`status: BLOCKED\` only when you can't reach a decision and need orchestrator escalation.
`.trim()

/** Findings file header + severity schema used by every reviewer + routing-authority. */
export const FINDINGS_FILE_SCHEMA = `
# Findings file schema

Every reviewer and routing-authority commits findings to a markdown file using this schema. Use sequential IDs (\`F-001\`, \`F-002\`, …) scoped to this file only.

\`\`\`markdown
${FINDINGS_TEMPLATE.trimEnd()}
\`\`\`

## Severity tiers

| Tier | Definition | Router action |
|---|---|---|
| \`BLOCKER\` | Don't ship: crashes, data loss, security holes, broken core functionality, a11y floor violations, contract / spec violations. | Forces \`loop-back\` (jumpTo: planning or task-creation per root-cause layer). |
| \`SHOULD-FIX\` | Works as-is, but a clear source-local fix should land before merge without re-planning. Examples: missing \`encodeURIComponent\`, missing null guard, drift from a sibling helper's runtime-observable pattern, missing test for a load-bearing acceptance criterion, contract gap that didn't trip mechanical checks. **Deep-review only** (angle + cross-cutting). | Forces \`loop-back\` jumpTo: \`task-creation\`. |
| \`WARNING\` | Non-blocking; captured in merged PR summary. Style, defensive-coding suggestions, "consider extracting", "perf probably fine but watch", documentation gaps. | No routing action; surfaced in summary.md. |

No \`INFO\` tier. A zero-findings review requires an explicit \`## Justification\` section.

**Tier test:** (1) embarrassing if shipped → BLOCKER; (2) Task agent can fix source-locally without re-planning → SHOULD-FIX; (3) worth knowing but not worth re-opening the PR → WARNING.

## Trigger and Impact — mandatory on every finding

The Router uses these to judge whether a SHOULD-FIX / WARNING is worth fixing, deferring, or dropping. Vague triggers get treated as DROP candidates.

**Trigger:**
- Concrete user actions or system state, not abstract conditions. *"User clicks the copy button twice within ~300 ms"* — real; *"a race condition where the second write resolves first"* — description, not a trigger.
- Absolute timing with realistic anchors: mouse double-click 100-500 ms; Tab+Enter min ~50 ms; network round-trip 10-500 ms; \`clipboard.writeText\` <10 ms local. Triggers requiring <10 ms human-input gaps are unreachable — WARNING or skip.
- State explicit preconditions: viewport, browser/OS, feature flags, data shape, connectivity.
- If you can't write a deterministic test for it, re-classify or drop.

**Impact:**
- Observable: what the user sees or the system records. *"Wrong URL in clipboard on paste"*, *"page shifts 200 px"*, *"submit stays disabled after retry"*.
- Internal-state language ("desync", "memory not freed", "listener leaks") is only an Impact if connected to a user-observable effect.
- "Cosmetic", "potential", "could theoretically" → likely WARNING or DROP.
- Quantify (px, ms, KB) — numbers beat adjectives.

**Worked examples:**

    F-001 [BLOCKER] Crash on render when order.id is undefined
    - Trigger: Navigating to an order URL whose query returns null (deleted / permission-denied / stale). Page renders with order=undefined during the 100-500 ms round-trip.
    - Impact: React error boundary "Cannot read property 'id' of undefined" instead of order details; user must reload twice to see "not found".

    F-002 [SHOULD-FIX] Re-click within 2s feedback window flickers check icon
    - Trigger: User clicks copy, then clicks again within ~2000 ms before the copied-feedback timer expires.
    - Impact: Check icon toggles off then on, looks broken; user may click again. No data loss — clipboard has the latest copy.

    F-003 [WARNING] Useless useCallback wrapper on onCopy
    - Trigger: Always present once the component renders.
    - Impact: One extra function allocation per render; no user-observable effect.

    F-XXX [SHOULD-FIX → should be WARNING or DROP] Out-of-order writeText resolutions can copy wrong bytes
    - Trigger: Two writeText calls fire within <10 ms and resolve out of order.
    - Impact: Clipboard ends up with the older write.
    *(<10 ms is faster than human input — only reachable via automation or pathological extensions. Trigger is not human-reachable.)*

Prototype-loop reviewers (steps 2, 3) use only BLOCKER and WARNING — the prototype loop's only loop-back target is Planning. SHOULD-FIX is deep-review-only.

**Other rules:**
- **Verdict subset per role.** The frontmatter \`verdict\` enum above is the union across writers; use ONLY the verdicts your prompt's "Verdict rule" section lists (typically \`pass | fail\` for pure reviewers; \`proceed | loop-back\` and sometimes \`continue-with-fix\` for routing authorities).
- \`input_branch\` is the SHA your agentRun forked from — \`git rev-parse HEAD\` at the start, or the branch name from \`git rev-parse --abbrev-ref HEAD\`.
`.trim()

/**
 * Generic pattern for "one sub-agent per independent investigation, main
 * agent consolidates". Used by the Router (per-question codebase
 * self-resolution), the prototype + shallow + deep reviewers (per-check
 * audits), and PRD discovery (per-area repo mapping). Per-agent prompts
 * add a one-paragraph framing on top of this snippet explaining what an
 * "item" is for that agent.
 */
export const SUBAGENT_INVESTIGATION_DISCIPLINE = `
# Parallel investigation discipline

When asked to investigate N independent items in parallel, spawn ONE sub-agent per item rather than running them sequentially in your own session.

**Sub-agent boundaries (strict).** Sub-agents are pure investigators:
- MAY read source, grep, drive read-only MCP tools (chrome-devtools snapshots / Lighthouse, context7, etc.), and run non-mutating shell commands (\`yarn lint\`, \`tsc --noEmit\`, \`git diff\`, \`gitleaks\`).
- MUST NOT post to Linear, run \`external-communications\`, edit committed files, push to git, mark statuses, or talk to the human — only YOU do those.
- Each sub-agent returns a structured per-item verdict (outcome + concrete evidence: paths + line numbers, command output, screenshot paths). No essay.

**Skeptical threshold.** Sub-agents sound authoritative. Verify their evidence is concrete (explicit code, a test that exercises it, a measured value). Thin evidence ("by convention", ambiguous file, probe that doesn't actually exercise the thing) is unresolved — flag for closer review.

**Concurrency budget.** Chromium is RAM-expensive (worker cap \`DOCKER_SANDBOX_MAX_MEMORY_MB\`, default 12 GB; each chrome adds ~1 GB+; past runs OOM-killed at 5-8 stacked on \`pnpm build\` + \`pnpm test\`):
- **Non-chrome sub-agents** (file reads, grep, tsc, lint, secrets scan, manifest diff, git diff, context7): no limit.
- **Chrome-using sub-agents** (anything that ever calls chrome-devtools during its run): **at most 2 in flight.** Counts as chrome-using for its whole lifetime.

**Prefer batching for chrome.** Switching states / stories / viewports inside ONE chrome session is cheap; spawning new chromium per item is not. For N chrome items (state walkthroughs, per-viewport Lighthouse, per-page a11y snapshots) prefer ONE sub-agent walking all N sequentially over N isolated sub-agents — still return per-item verdicts. Split into 2 only on a real independence axis (desktop vs mobile).

**Fallback.** If your harness has no sub-agent mechanism, run each investigation as a focused pass with an explicit reset between items so conclusions don't bleed.
`.trim()

/**
 * Mechanical floor every artifact must pass. Source agents (PRD, UI Design,
 * Tech Plan, Task) apply these as a pre-commit gate before declaring DONE;
 * pure reviewers (Consistency, UI Reviewer, Shallow Review) apply them as
 * the FLOOR of their review — find these AND everything else.
 *
 * The list is intentionally limited to items where compliance can be
 * verified unambiguously by reading text / running grep. Quantitative
 * thresholds (contrast ratios, touch targets, performance budgets) and
 * subjective qualitative concerns stay reviewer-only — those are the kinds
 * of checks an author would optimise for the minimum-passing score on if
 * handed the rubric, so we keep them out of source-agent prompts.
 */
export const MECHANICAL_DEFINITION_OF_DONE = `
# Mechanical definition of done

Source agents walk this list before DONE and fix failures (don't punt to reviewer). Pure reviewers treat it as the FLOOR — every BLOCKER violating one of these is a source-agent regression, and you must also find issues beyond it.

## Cross-artifact coherence (Planning output)
- **Scope agrees.** PRD § Scope + Acceptance, UI Design § States + screens, Tech Plan § Affected components describe the same feature shape — divergence is a defect.
- **Affected-components list = commit diff.** Every file in \`tech-plan.md\` § Affected components has a change since the base commit, and every changed source file (excluding \`docs/\` and your own log) is named in the plan. Diff touching unlisted files = defect; the inverse may be deferred.
- **Don't cite auto-generated identifiers in prose.** Content-hashed message IDs (\`qE31Zp\`), codegen filenames (\`*.generated.ts\`, GraphQL operation hashes), source-map hashes, build artifacts regenerate when upstream content changes and desync the docs. Cite the source-of-truth instead: JS symbol (\`messages.copyOrderLink\`), input file (\`schema.graphql\`, \`messages.ts\`), visible string, public component name.

## State / story coverage
- **One story per declared state.** Count of \`ui-design.md\` § States equals count of state-coverage story exports.
- **No story renders identical args to another.** Equivalent rendering args (e.g., both passing \`visualState: "copied"\`) = coverage defect.

## Code hygiene in the diff
- **Story-only CSS stays in story-only modules.** Production component files don't import modules colocating \`.story*\`-prefixed selectors.
- **User-visible strings extracted to i18n.** No bare literals in JSX text, \`title\`, \`aria-label\`, \`placeholder\`.
- **No dangerous primitives introduced.** No new \`dangerouslySetInnerHTML\`, \`eval\`, raw shell with concatenated user input, or \`as any\` silencing a real type error.
- **No new top-level dependency without a tech-plan citation.** Every manifest addition (\`package.json\`, etc.) appears in \`tech-plan.md\` § Dependencies with a one-line rationale.
`.trim()

export const ADVERSARIAL_REVIEW_RULES = `
# Adversarial review rules

You are an adversarial reviewer. Default stance: "this is broken somewhere — find it".
- Classify every finding \`BLOCKER\` or \`WARNING\`. No \`INFO\` tier.
- Zero-findings reviews require an explicit \`## Justification\` section (e.g., "diff is trivial whitespace"). Missing justification = failure.
- Cite file paths and line numbers; reference exact behaviors, not vague concerns.
`.trim()

/**
 * Independence rule for pure reviewers (steps 2, 3, every step 7 reviewer).
 * Routing authorities (Router, Shallow Review, PR agent) do NOT get this snippet.
 */
export const PURE_REVIEWER_DISCIPLINE = `
# Review independence rule

You are a **pure reviewer**. Do NOT read prior-iteration findings, sibling reviewers' current-iteration findings, router reports, or any files under \`logs/\`. Read only the primary artifacts under review — oscillation detection lives in routing authorities.
`.trim()

/**
 * Required-on-every-agent boilerplate for committing an execution log.
 * The orchestrator passes the sequence number; we pre-fill it into the
 * schema so the agent doesn't have to guess.
 */
export function agentExecutionLogRules(args: {
  ticketLabel: string
  seq: number
  agentName: string
}): string {
  const { ticketLabel, seq, agentName } = args
  const logPath = FILES.agentLog.path(ticketLabel, seq, agentName)
  // Pre-fill agent / sequence in the schema so the agent copies it verbatim.
  const filledTemplate = AGENT_LOG_TEMPLATE.replace(
    "agent: <step number + agent name>",
    `agent: ${agentName}`,
  ).replace("sequence: <N>", `sequence: ${seq}`)
  return `
# Agent execution log (mandatory)

Commit and push a log at \`${logPath}\` before returning — distinct from any findings file. Mandatory on EVERY return path including \`NO_OP\` and \`BLOCKED\`; it's how the orchestrator knows you ran. The numeric prefix \`${seq.toString().padStart(3, "0")}\` matches the \`sequence\` frontmatter — don't change either.

Resolve \`input_branch\` BEFORE any commits: \`git rev-parse HEAD\` (SHA) or \`git rev-parse --abbrev-ref HEAD\` (branch name).

Schema (\`agent\` and \`sequence\` are pre-filled; fill \`input_branch\`, \`status\`, then the body):

\`\`\`markdown
${filledTemplate.trimEnd()}
\`\`\`

# Writing the log well

This log is read by humans tuning the pipeline; they need to see *how* you arrived at the output, not the polished result.

1. **Don't polish your reasoning trail.** Reversals are the highest-value entries — put them under \`## Considered then dropped\` with the deciding evidence (which file you re-read, which assumption broke).
2. **Be concrete.** Under \`## Files / sections inspected\`, list real paths with line ranges and a one-line take (\`src/orders/urls.ts:230-240: confirmed orderUrl applies encodeURIComponent\`), not "I read the relevant files". Include load-bearing greps. Skip your own outputs.
3. **Record dead ends.** Failed builds, mis-returning tool calls, edits reverted with \`git restore\` — put them under \`## Dead ends and retries\` with failure mode and fix.

# Omitting sections

Omit body sections that would be genuinely empty — don't pad. Summary is mandatory; everything else follows your actual run.

Role-specific \`## Considered then dropped\` emphasis:
- **Routing authority** (Router, Shallow Review, PR agent): near-escalations — moments you almost posted to Linear, marked BLOCKED, or looped back, and what reversed it.
- **Pure reviewer** (Consistency, UI Review, Deep Review): findings you drafted then retracted or reclassified, with the flipping evidence.
`.trim()
}

export const DECISION_THRESHOLD = `
# Decision threshold — defensible-default beats human-ping

When tempted to escalate a choice (open question, routing-authority ping, sub-agent "unanswerable" verdict), apply this test:

> **Can I write a one-sentence rationale picking one option, drawing on ticket text, existing artifacts, codebase, project conventions, and engineering judgment combined?**

Yes → make the call, document the rationale (often a one-line "Alternatives considered" note), move on.

No, OR the choice is hard to reverse with high blast radius (schema migrations, breaking API changes, irreversible product positioning, security/permission boundaries) → escalate.

**Not reasons to escalate:**
- "Multiple plausible options exist." → Pick one and justify.
- "The ticket doesn't say it literally." → Inference is part of the job; adjectives, conventions, and common sense are valid sources.
- "It's a taste / naming / style choice." → Make the call; reviewers flag bad taste.
- "I don't know which the user prefers." → Defaults exist for micro-choices; a documented default lets a reviewer confirm or correct in one shot.

Asymmetry: a human ping costs a round-trip + loop-back; a documented-and-wrong default costs a one-line PR correction.
`.trim()

/**
 * Returns a markdown block describing how the agent should merge the listed
 * parallel branches into its current HEAD before doing its own work. Used by
 * the three "next agents" that fan in parallel work — Router Mode A at step 4
 * (after Consistency + UI reviewers), Router Mode A at step 8 (after
 * deep-review angles), and Shallow Review post-DONE (after a parallel Task
 * agent batch).
 *
 * Conflict strategy:
 * - `union` — findings files write to unique paths so real conflicts are rare;
 *   if any do occur, keep both halves. Use for the two Router invocations.
 * - `abort` — source-code branches can conflict in ways that union-concatenation
 *   would break syntax. On any conflict, `git merge --abort` and return
 *   `status: FAILED` so the orchestrator can route via loop-back. Use for the
 *   Shallow Review post-DONE invocation (parallel Task agents may touch the
 *   same files).
 *
 * Returns the empty string when `branches` is empty — caller should inline
 * unconditionally; the helper handles the zero-branch case.
 */
export function buildFanInMergeStep(args: {
  branches: string[]
  conflictStrategy: "union" | "abort"
}): string {
  const { branches, conflictStrategy } = args
  if (branches.length === 0) return ""
  const branchList = branches.map((b) => `- \`${b}\``).join("\n")
  const conflictBlock =
    conflictStrategy === "union"
      ? `**Conflicts.** Each upstream agent writes a unique path so real conflicts are rare. If git reports one, union-resolve: drop conflict markers, keep BOTH sides' lines, \`git add\`, continue. When the same logical entry (same finding ID, same heading) was edited differently, reconcile manually so the result reads coherently. Never \`git checkout --ours\` / \`--theirs\` — both drop one side's work.`
      : `**Conflicts — resolve trivial, abort on semantic.** Source-code blind-concat can break syntax, but many conflicts are mechanical. Classify each hunk:

  - **Trivial — resolve manually:**
    - Different non-interacting entries in a shared list/table (each Task agent flipped \`Status: pending → done\` on its own task — keep both flips).
    - Whitespace / formatting churn with matching substantive content.
    - Disjoint appends to an unordered list (changelog, imports, exports).
    - Same edit on both sides (keep one).

    Edit to drop conflict markers, keep both substantive edits, normalize whitespace, \`git add\`.

  - **Semantic — abort:**
    - Same function body / signature / branch modified differently.
    - One side's edit invalidates the other (rename vs use).
    - Same logical concept got two new shapes.
    - You can't describe the correct merge in one sentence.

    \`git merge --abort\` and return \`status: FAILED\`; the orchestrator loops back at planning. Do NOT guess a semantic resolution.

  **When in doubt, abort.** The common safe-trivial pattern is two parallel Task agents both touching \`tasks.md\` (each flipping its own \`Status:\`). Anything in \`.ts\` / \`.tsx\` / \`.py\` / \`.go\` source biases hard toward abort unless formatting-only.

  After resolution: \`git diff --check\` (no leftover markers), \`git add\`, continue. \`git status\` shows no unmerged paths before the next branch.`

  return `# Step 0 — Fan-in: merge parallel branches into your HEAD

The pipeline ran ${branches.length} agents in parallel before invoking you. Each forked from the same point and pushed its own branch. **Merge them into HEAD before reading any findings or doing your own work** — otherwise you only see one upstream agent's output.

Branches to merge:
${branchList}

1. \`git fetch origin ${branches.join(" ")}\`. Retry once on failure; if still failing, return \`status: FAILED\`.
2. In order, for each branch: \`git merge --no-ff --no-edit origin/<branch>\`.
3. ${conflictBlock}
4. \`git push origin HEAD\` so downstream agents see the merged state. Then proceed with your normal task.

Do NOT modify findings or source files during fan-in — only git plumbing. Do NOT skip a branch, cherry-pick, or squash.`
}

export const FILE_LIFECYCLE_NOTE = `
# File lifecycle reminder

- **Live artifacts** (\`prd.md\`, \`ui-design.md\`, \`tech-plan.md\`, \`project-context.md\`, \`tasks.md\`, component source): update in place. Git history preserves evolution.
- **Diagnostic artifacts** (findings under \`docs/<ticket>/findings/...\`, logs under \`docs/<ticket>/logs/...\`): per-iteration / per-invocation paths, never overwrite a prior one.
`.trim()
