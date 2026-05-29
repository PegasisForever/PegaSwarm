import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import type { AgentRunContext } from "./context.ts"
import { FILES } from "./artifacts.ts"
import {
  ADVERSARIAL_REVIEW_RULES,
  agentExecutionLogRules,
  buildFanInMergeStep,
  FINDINGS_FILE_SCHEMA,
  MECHANICAL_DEFINITION_OF_DONE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  SUBAGENT_INVESTIGATION_DISCIPLINE,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Shallow Review (step 6b) — two modes.
//
// post-DONE  — hybrid review + routing-authority pass after Task agent DONE.
// post-BLOCKED — pure routing after Task agent BLOCKED (no diff to review).
//
// Both return through the same agentRun primitive.
// ============================================================

// ============================================================
// Result schema (shared by both modes)
// ============================================================

export const shallowReviewResultSchema = z.discriminatedUnion("verdict", [
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("pass"),
    mechanicalChecks: z.record(z.string(), z.enum(["pass", "fail", "skip"])),
    findingsPath: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("continue-with-fix"),
    mechanicalChecks: z.record(z.string(), z.enum(["pass", "fail", "skip"])),
    findingsPath: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("loop-back"),
    jumpTo: z.enum(["planning", "task-creation"]),
    mechanicalChecks: z
      .record(z.string(), z.enum(["pass", "fail", "skip"]))
      .optional(),
    findingsPath: z.string(),
  }),
])
export type ShallowReviewResult = z.infer<typeof shallowReviewResultSchema>

// ============================================================
// post-DONE prompt
// ============================================================

export function buildShallowReviewPostDonePrompt(args: {
  ticketLabel: string
  iteration: number
  /**
   * One entry per Task agent in the just-completed batch. Length 1 in the
   * single-task case; length ≤ N (workflow's parallelism cap) when the
   * implementation loop fanned out parallel Task agents.
   */
  taskIds: string[]
  discoveredTaskIds: string[]
  /**
   * Branches the parallel Task agents pushed. Empty when there was only one
   * Task agent in the batch (its branch IS the current HEAD); populated with
   * `taskIds.length` entries when the batch was parallel. Merged in as
   * step 0 with abort-on-conflict (source-code union would break syntax).
   */
  parallelBranches: string[]
  /**
   * SHA the pipeline started from (target-repo's pre-pipeline HEAD).
   * Used by the unit-test scoping rule and the unrelated-failure
   * classification rule (`git diff <baseCommitSha>..HEAD --name-only`).
   */
  baseCommitSha: string
  /**
   * GitHub upstream remote URL. When set, Shallow Review runs an
   * upstream-sync step before mechanical checks (see Step 1 in the prompt
   * body) so reviews evaluate the branch against the latest upstream code.
   * Skipped entirely when undefined (no GitHub remote configured).
   */
  githubRemoteUrl: string | undefined
  baseBranch: string
  seq: number
}): string {
  const {
    ticketLabel,
    iteration,
    taskIds,
    discoveredTaskIds,
    parallelBranches,
    baseCommitSha,
    githubRemoteUrl,
    baseBranch,
    seq,
  } = args
  const findingsPath = FILES.implShallowReviewFindings.path(ticketLabel, iteration)
  const mergeConflictPath = FILES.implMergeConflict.path(ticketLabel, iteration)
  const batchSummary =
    taskIds.length === 1
      ? `task \`${taskIds[0]}\``
      : `${taskIds.length} parallel tasks: ${taskIds.map((id) => `\`${id}\``).join(", ")}`
  const fanInBlock = buildFanInMergeStep({
    branches: parallelBranches,
    conflictStrategy: "abort",
  })

  const upstreamSyncBlock = githubRemoteUrl
    ? `# Step 1 — Upstream sync (before mechanical checks)

Reconcile the branch with upstream (\`${baseBranch}\` on \`${githubRemoteUrl}\`) so checks evaluate the merged tree, not the agent's snapshot:

\`\`\`
gh auth setup-git
git remote add github ${githubRemoteUrl} 2>/dev/null || git remote set-url github ${githubRemoteUrl}
git fetch github ${baseBranch}
git merge --no-edit github/${baseBranch}
\`\`\`

**Outcomes:**

- **Clean merge / already up to date** — \`git push origin HEAD\`, proceed to sandbox pre-flight + mechanical checks. Note in findings header: \`upstream-sync: merged <short-sha>\` (or \`upstream-sync: no-op\`).

- **Conflicts** — do NOT resolve yourself; loop back so the task-graph handles it:
  a. Write conflict state to \`${mergeConflictPath}\` from template \`FILES.implMergeConflict.template\` — upstream short+full SHA (\`git rev-parse github/${baseBranch}\`), conflicted file list (\`git diff --name-only --diff-filter=U\`), per-file conflict-marker blocks, and a one-paragraph "what upstream changed" / "what this branch changed" / "resolution sketch" per file (sketch is non-binding; say so if you can't form one).
  b. \`git merge --abort\`.
  c. \`git add ${mergeConflictPath} && git commit -m "shallow review iter ${iteration}: capture merge conflict" && git push origin HEAD\`.
  d. Write \`${findingsPath}\` with verdict \`loop-back\`, jumpTo \`task-creation\`, Summary pointing at the merge-conflict.md. Commit + push.
  e. Return \`{"status":"DONE","verdict":"loop-back","jumpTo":"task-creation","findingsPath":"${findingsPath}"}\` and skip the rest of this prompt.

- **Fetch fails** (auth, network, missing base) — same recovery as conflicts; write \`Upstream SHA: <unavailable: fetch failed>\` plus the verbatim \`gh\`/\`git\` error output.

`
    : `# Step 1 — Upstream sync

No GitHub remote configured. Skip and note in findings header: \`upstream-sync: skipped (no-remote)\`.

`

  return `You are the **Step 6b Shallow Review agent (post-DONE mode)** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# Trigger
Task agent(s) returned \`DONE\` for ${batchSummary}${discoveredTaskIds.length ? ` (and appended discovered tasks: ${discoveredTaskIds.join(", ")})` : ""}. You are a hybrid reviewer + routing authority; the pure-reviewer independence rule does NOT apply — you read prior iteration findings for oscillation detection.

${fanInBlock ? `${fanInBlock}\n\n` : ""}${taskIds.length > 1 ? `# Parallel-batch review
This batch ran ${taskIds.length} Task agents concurrently. After fan-in merge, review the combined diff with attention to interactions BETWEEN tasks (shared functions, shared modules, type changes one task makes that another consumes) — the merge plumbing only catches textual conflicts. Name both task IDs in any finding that implicates an interaction.

` : ""}${upstreamSyncBlock}# Sandbox pre-flight (before any mechanical check)
The worker is a fresh clone — install deps first so build/test/lint failures reflect the diff, not missing modules:

- pnpm: \`pnpm install --frozen-lockfile\` (fall back to \`pnpm install\`)
- yarn: \`yarn install --immutable\` (or \`yarn install\`)
- npm: \`npm ci\` (or \`npm install\`)
- cargo / go / other: equivalent fetch step

Skip if \`node_modules/\` already exists. Never run a check and then install on its failure.

# What you read
- The just-completed task entry in \`${FILES.tasks.path(ticketLabel)}\`.
- Diff since the previous task's commit (latest HEAD vs. prior-iteration's task commit).
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- All prior iteration findings: \`docs/${ticketLabel}/findings/implementation/iteration-*/shallow-review.md\` (oscillation detection).
- Any \`logs/\` entries (routing-authority privilege).

# Partial-batch shortcut
Read \`${FILES.tasks.path(ticketLabel)}\` and count remaining \`status: pending\` tasks NOT in your batch. If any remain, more batches will follow; defer the expensive sweep:

- Run \`type-check\`, \`secrets-scan\`, \`diff-scope\`, \`acceptance-test-mapping\`, \`dep-manifest\`.
- Set \`build\`, \`unit-tests\`, \`lint\` to \`skip\`; note "deferred to final-batch review — N pending tasks remain" in the findings rows.
- Still run adversarial review and oscillation detection — regressions in this batch must still loop-back early.

When zero pending tasks remain you're the **final-batch review** — run the full sweep below.

# Mechanical checks (any non-\`skip\` failure auto-fails)
| Check | What it asserts |
|---|---|
| build | Project still builds |
| type-check | No new type errors |
| lint | Linter passes on files in the diff (\`git diff --name-only\` scoped, e.g. \`pnpm lint <files>\`). Skip whole-tree lint — pre-existing errors aren't yours. |
| unit-tests | Diff-scoped tests pass: \`git diff ${baseCommitSha}..HEAD --name-only\` → matching test files (sibling \`*.test.ts(x)\` or \`__tests__/\`) → run only those. The diff-scoped run is the gate. Run the full suite at most ONCE on final-batch review as a guard, applying the unrelated-failure rule below. |
| diff-scope | Modified files match the task's declared context — flag scope creep |
| acceptance-test-mapping | Every acceptance checkbox in the task has a test exercising it |
| secrets-scan | No credentials / keys / tokens in the diff (gitleaks-style) |
| dep-manifest | If manifests changed, list new deps for human judgment |

# Unrelated test / lint failures classify as \`pass\` (with evidence)

Don't re-run the full suite to "be sure" — derive the answer from the diff:

1. \`failingPaths\` ∩ \`changedPaths\` (from \`git diff ${baseCommitSha}..HEAD --name-only\`) = ∅ → **unrelated**, mark \`pass\`, cite both sets explicitly in findings, add a one-line WARNING noting the pre-existing failure.
2. Intersection non-empty → the failure is yours: \`fail\` + BLOCKER.
3. Plausibly transitively-impacted (e.g. a snapshot test in an unchanged file depending on a changed component) → ONE isolated re-run. If it passes, classify as **flaky**, \`pass\` with a one-line WARNING.

**Tools.**
- Mechanical checks execute through the shell (project scripts, secrets scanner, \`git diff\`).
- UI smoke checks (when the diff touches rendered UI) drive the running app via the chrome-devtools MCP, including console messages.
- Do NOT write to Linear.

**Parallel mechanical checks.** Apply the parallel investigation discipline (below): while \`build\` and \`unit-tests\` run, spawn read-only sub-agents for \`type-check\`, \`lint\`, \`secrets-scan\`, \`dep-manifest\`, \`diff-scope\`, \`acceptance-test-mapping\`. Each returns its \`pass | fail | skip\` status plus command output; you merge into \`mechanicalChecks\`. Sub-agents may not write to disk — keep build/test in your main session so they don't race on \`.cache/\` or \`node_modules/.vite/\`.

# Adversarial qualitative review
Apply the adversarial review rules. Classify findings as BLOCKER or WARNING. Zero findings requires explicit justification.

**Severity-tier override for this prompt.** Shallow review emits only BLOCKER and WARNING; if you see SHOULD-FIX in the shared schema example (e.g. the F-002 row), ignore that tier — it is deep-review-only.

# Oscillation detection (routing work)
On iteration 1: skip entirely (do NOT include a \`## Position changes vs. prior iterations\` section).

Iteration ≥ 2: compare current findings to prior implementation-loop iterations. Position reversals:
- A \`BLOCKER\` in iter N-1 silently absent (or now \`pass\`) in iter N
- A passed item in iter N-1 newly flagged \`BLOCKER\` in iter N
- Same finding cycling between \`BLOCKER\` and \`WARNING\` across iterations
- Repeated loop-back to the same layer ≥ 3 times

Document in a \`## Position changes vs. prior iterations\` section. Persistent oscillation biases toward \`loop-back\` with a clear note so the next Router can escalate via Mode B.

# Verdict rule
This prompt uses \`pass | continue-with-fix | loop-back\` only. If the shared findings-file frontmatter schema lists the full \`pass | fail | proceed | loop-back | continue-with-fix\` union, only \`pass | continue-with-fix | loop-back\` apply for shallow-review-post-DONE — ignore the rest. SHOULD-FIX is deep-review-only and never produced here — ignore it in verdict logic.

All returns use \`status: DONE\` (\`BLOCKED\` is for escalation only). The \`verdict\` field carries the routing outcome:
- \`pass\` — every mechanical check \`pass\`/\`skip\` AND no BLOCKER findings.
- \`continue-with-fix\` — mechanical checks all \`pass\`/\`skip\`, at least one BLOCKER the next task agent can fix locally in source.
- \`loop-back\` — mechanical-check failure beyond the next task agent's reach, OR BLOCKER rooted in a higher layer. Set \`jumpTo\` to \`planning\` (intent / scope / UX / architecture / API — Planning owns prd / ui-design / tech-plan as a bundle) or \`task-creation\` (task list miscoped / decomposition wrong).

# Output
- Always write findings to \`${findingsPath}\` (even on \`pass\`).
- Always include \`mechanicalChecks\` in the JSON return — every check above with \`pass\` / \`fail\` / \`skip\`.
- git commit and push.

${MECHANICAL_DEFINITION_OF_DONE}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${FINDINGS_FILE_SCHEMA}

${ADVERSARIAL_REVIEW_RULES}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-6b-shallow-review-post-done-iter-${iteration}` })}
`
}

export async function runShallowReviewPostDone(args: {
  ctx: AgentRunContext
  iteration: number
  taskIds: string[]
  discoveredTaskIds: string[]
  /**
   * Branches the parallel Task agents pushed. Empty when there was only one
   * Task agent in the batch (single-branch case; its branch is already HEAD).
   * Populated when the batch was parallel; this agent merges them as step 0
   * with abort-on-conflict.
   */
  parallelBranches: string[]
  baseCommitSha: string
  githubRemoteUrl: string | undefined
  baseBranch: string
}): Promise<RunAgentWithHookResult<ShallowReviewResult>> {
  "use workflow"
  const {
    ctx,
    iteration,
    taskIds,
    discoveredTaskIds,
    parallelBranches,
    baseCommitSha,
    githubRemoteUrl,
    baseBranch,
  } = args
  return runAgentWithHook<ShallowReviewResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 6b Shallow Review (post-DONE iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildShallowReviewPostDonePrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      taskIds,
      discoveredTaskIds,
      parallelBranches,
      baseCommitSha,
      githubRemoteUrl,
      baseBranch,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(shallowReviewResultSchema),
  })
}

// ============================================================
// post-BLOCKED prompt
// ============================================================

export function buildShallowReviewPostBlockedPrompt(args: {
  ticketLabel: string
  iteration: number
  taskFlagPath: string
  blockReason: string
  implicatedLayer: string | null
  seq: number
}): string {
  const {
    ticketLabel,
    iteration,
    taskFlagPath,
    blockReason,
    implicatedLayer,
    seq,
  } = args
  const findingsPath = FILES.implShallowReviewFindings.path(ticketLabel, iteration)

  return `You are the **Step 6b Shallow Review agent (post-BLOCKED mode)** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# Trigger
Task agent returned \`BLOCKED\` with \`reason: "${blockReason}"\`${implicatedLayer ? ` and \`implicatedLayer: "${implicatedLayer}"\`` : ""}. No diff exists; act purely as the routing authority.

# What you read
- The task flag at \`${taskFlagPath}\`.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- Task graph: \`${FILES.tasks.path(ticketLabel)}\`.

# Verdict rule
Always return \`verdict: 'loop-back'\` — this is a routing-only mode. Record the current HEAD as \`input_branch\` (e.g. \`git rev-parse HEAD\`) even though no diff was reviewed, so downstream consumers still have a branch anchor.

Derive \`jumpTo\` from the flag's \`reason\`:
- \`blocked_by-cycle\` → \`task-creation\`
- \`all-tasks-blocked-no-progress\` → \`task-creation\`
- \`ui-delta-out-of-scope\` → \`planning\` (Planning owns ui-design.md)
- \`plan-contradiction\` → \`implicatedLayer\` verbatim (\`planning\` | \`task-creation\`); if \`implicatedLayer\` is missing or unrecognized, fall through to the \`other\` mapping (\`jumpTo: task-creation\`).
- \`other\` → \`task-creation\` with a routing-choice note in findings

Always return \`status: DONE\`, \`verdict: "loop-back"\` (never \`pass\` / \`continue-with-fix\` in this mode). Write \`${findingsPath}\` capturing the flag content and routing rationale. git commit and push.

**Routing-only mode caveats.** The shared findings-file schema, "Trigger and Impact — mandatory on every finding" guidance, worked examples, and the "Prototype-loop reviewers (steps 2, 3)" notes below only matter if you choose to attach findings. In this BLOCKED routing-only mode no diff was reviewed, so emitting findings is optional — treat that shared content as "if you choose to attach findings:".

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-6b-shallow-review-post-blocked-iter-${iteration}` })}
`
}

export async function runShallowReviewPostBlocked(args: {
  ctx: AgentRunContext
  iteration: number
  taskFlagPath: string
  blockReason: string
  implicatedLayer: string | null
}): Promise<RunAgentWithHookResult<ShallowReviewResult>> {
  "use workflow"
  const { ctx, iteration, taskFlagPath, blockReason, implicatedLayer } = args
  return runAgentWithHook<ShallowReviewResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 6b Shallow Review (post-BLOCKED iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildShallowReviewPostBlockedPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      taskFlagPath,
      blockReason,
      implicatedLayer,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(shallowReviewResultSchema),
  })
}
