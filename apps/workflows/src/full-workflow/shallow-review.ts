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
   * upstream-sync step before mechanical checks (see Step 0 in the prompt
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
    ? `# Step 0 — Upstream sync (do BEFORE mechanical checks)

The implementation loop just produced new code on top of the upstream commit the pipeline started from. Upstream (\`${baseBranch}\` on \`${githubRemoteUrl}\`) may have advanced since then. **Reconcile now**, so the mechanical checks below evaluate the branch as it would actually ship (agent's work + latest upstream), not the agent's snapshot in isolation. Catching upstream-induced semantic breakage here — via your existing build / type-check / test gates against the merged tree — is the whole point of locating this step in Shallow Review.

1. \`gh auth setup-git\`
2. \`git remote add github ${githubRemoteUrl} 2>/dev/null || git remote set-url github ${githubRemoteUrl}\`
3. \`git fetch github ${baseBranch}\`
4. \`git merge --no-edit github/${baseBranch}\`

**Three outcomes:**

- **Clean merge or "Already up to date"** — \`git push origin HEAD\` so downstream sees the merged state, then proceed to Step 1 (sandbox pre-flight) below. Note in your findings header: \`upstream-sync: merged <short-sha>\` (or \`upstream-sync: no-op\` if already up to date).

- **Conflicts.** Do NOT attempt to resolve them yourself — even if they look "small". Always loop back so the Task agent system handles it under its normal task-graph machinery:

  a. Capture the conflict state into a findings file at \`${mergeConflictPath}\`, populated from the template (template: \`FILES.implMergeConflict.template\`). Fill in: the upstream short + full SHA (from \`git rev-parse github/${baseBranch}\`), the conflicted file list (\`git diff --name-only --diff-filter=U\`), per-file conflict-marker blocks (read each conflicted file's content; the \`<<<<<<<\` / \`=======\` / \`>>>>>>>\` lines are what you want), and a one-paragraph "what upstream changed" + "what this branch changed" + "resolution sketch" per file. The resolution sketch is non-binding — write your best read; the resolver Task agent uses it as one input among many. If you genuinely can't sketch a resolution, say so.

  b. \`git merge --abort\` to leave the branch clean (so task-creation can commit \`tasks.md\` on the next loop).

  c. Commit + push the merge-conflict.md findings file: \`git add ${mergeConflictPath} && git commit -m "shallow review iter ${iteration}: capture merge conflict" && git push origin HEAD\`.

  d. Also write your normal Shallow Review findings file to \`${findingsPath}\` with verdict \`loop-back\`, jumpTo \`task-creation\`, and a one-paragraph Summary pointing at the merge-conflict.md file. Commit + push that too.

  e. Return JSON \`{"status":"DONE","verdict":"loop-back","jumpTo":"task-creation","findingsPath":"${findingsPath}"}\`. Skip the rest of this prompt — no mechanical checks needed on a branch that's intentionally not merged yet.

- **Fetch fails** (auth, network, base-branch missing). Treat as conflicts — same recovery path (write merge-conflict.md with \`Upstream SHA: <unavailable: fetch failed>\` plus the \`gh\`/\`git\` error output verbatim, commit, loop-back). The resolver Task agent will diagnose and resolve.

`
    : `# Step 0 — Upstream sync

No GitHub remote is configured for this run. Skip the upstream sync entirely and proceed directly to Step 1 below. Note in your findings header: \`upstream-sync: skipped (no-remote)\`.

`

  return `You are the **Step 6b Shallow Review agent (post-DONE mode)** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# Trigger
Task agent(s) returned \`DONE\` for ${batchSummary}${discoveredTaskIds.length ? ` (and appended discovered tasks: ${discoveredTaskIds.join(", ")})` : ""}. You are a hybrid: you BOTH review the merged diff AND act as the routing authority for the implementation loop. The pure-reviewer independence rule does NOT apply to you — you read prior iteration findings to detect oscillation.

${fanInBlock ? `${fanInBlock}\n\n` : ""}${taskIds.length > 1 ? `# Parallel-batch review
This batch ran ${taskIds.length} Task agents concurrently. Once you've merged their branches per the fan-in step above, review the combined diff. Pay specific attention to interactions BETWEEN the parallel tasks: a function one task added that another task uses, a shared CSS module both touched, a type that one task changed and another consumes. The merge plumbing only checks for textual conflicts — semantic interaction bugs are exactly what this review is for. If a finding implicates the interaction (not a single task's diff in isolation), name both task IDs in the finding.

` : ""}${upstreamSyncBlock}# Sandbox pre-flight (do this BEFORE any mechanical check)
**Your worker container is a fresh clone — \`node_modules/\` is absent.** Running \`pnpm build\` / \`pnpm test\` / \`pnpm lint\` against an uninstalled tree will exit non-zero with "command not found" or "Cannot find module" noise that has nothing to do with the diff. Install first:

- pnpm projects: \`pnpm install --frozen-lockfile\` (or fall back to \`pnpm install\` if no lockfile)
- yarn projects: \`yarn install --immutable\` (or \`yarn install\`)
- npm projects: \`npm ci\` (or \`npm install\`)
- cargo / go / other ecosystems: equivalent dependency-fetch step

If \`node_modules/\` (or the ecosystem equivalent) already exists when you arrive — unlikely on a fresh worker but possible across retries — skip the install. Do NOT run a build/test/lint command and then react to its failure by running install; that wastes ~30–60s per cycle and pollutes your reasoning about whether failures are real. **Install first, every time, before anything else.**

# What you read
- The just-completed task entry in \`${FILES.tasks.path(ticketLabel)}\`.
- Diff since the previous task's commit (latest HEAD vs. prior-iteration's task commit).
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- ALL prior iteration findings: \`docs/${ticketLabel}/findings/implementation/iteration-*/shallow-review.md\` (for oscillation detection).
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Partial-batch shortcut (skip the expensive sweep when more work is coming)
After installing deps, **read \`${FILES.tasks.path(ticketLabel)}\` and count remaining \`status: pending\` tasks that are NOT in your just-completed batch.** If any pending tasks remain, the implementation loop is going to fan out at least one more batch after you; running a full build + full unit-test suite right now means you'll re-run them all again on the final-batch review. That's the dominant time sink in the implementation loop on a multi-batch ticket.

When pending tasks remain:
- Run \`type-check\` and \`secrets-scan\` (cheap, narrow).
- Set \`build\`, \`unit-tests\`, \`lint\` to \`skip\` in your \`mechanicalChecks\` map; note "deferred to final-batch review — N pending tasks remain" in the corresponding findings rows.
- Still run the qualitative adversarial review and oscillation detection — a regression in this batch must still loop-back early.
- Still run \`diff-scope\`, \`acceptance-test-mapping\`, \`dep-manifest\` (cheap, batch-scoped).

When zero pending tasks remain (you're the **final-batch review** for this iteration), run the full mechanical sweep below.

# Mechanical checks (any failure on a non-\`skip\` row auto-fails)
| Check | What it asserts |
|---|---|
| build | Project still builds (e.g., \`yarn build\` or equivalent) |
| type-check | No new type errors |
| lint | Linter passes on **files in the diff** (use \`git diff --name-only\` to scope, e.g. \`pnpm lint <changed-files>\` or the project's per-file lint invocation). Skip whole-tree lint on a fresh-cloned tree — most of the wall-clock would be spent linting unchanged code, and unrelated pre-existing lint errors aren't yours to fix. |
| unit-tests | **Tests covering the files in the diff pass**, not the full suite. Compute \`git diff ${baseCommitSha}..HEAD --name-only\` → derive the matching test files (sibling \`*.test.ts(x)\` or co-located \`__tests__/\`) → run only those (e.g. \`pnpm run test:quiet <files>\`). The diff-scoped run is the gate. Run the full suite at most ONCE, only on the final-batch review when zero pending tasks remain, as a final guard — and apply the unrelated-failure rule below to any failures it surfaces. |
| diff-scope | Files modified match the task's declared context — flag scope creep |
| acceptance-test-mapping | Every acceptance checkbox in the task has a corresponding test exercising it |
| secrets-scan | No credentials / keys / tokens in the diff (gitleaks-style) |
| dep-manifest | If manifest files changed, list new deps (caller will surface for human judgment) |

# Unrelated test / lint failures classify as \`pass\` (with evidence)

A test or lint failure that the diff didn't cause is NOT this iteration's defect. **Don't re-run the full suite to "be sure"** — derive the answer from the diff. Procedure:

1. \`failingPaths\` = the file paths reported by the failing tests / lint rules.
2. \`changedPaths\` = output of \`git diff ${baseCommitSha}..HEAD --name-only\`.
3. If \`failingPaths ∩ changedPaths = ∅\`, classify the failure as **unrelated** and mark the check \`pass\`. In your findings, cite the empty intersection as evidence (list both sets explicitly), and add a one-line WARNING noting the pre-existing failure so a human can spot the broader project drift.
4. If \`failingPaths ∩ changedPaths ≠ ∅\`, the failure is yours: mark the check \`fail\` and treat it as a BLOCKER.
5. If a failure's path is plausibly transitively-impacted (e.g. a snapshot test in an unchanged file that depends on a changed component), spend ONE isolated re-run on it to confirm. If the isolated re-run passes, classify as **flaky** and mark the check \`pass\` with a one-line WARNING. Do not re-run the full suite.

The wrong move — and the most common one — is re-running \`pnpm test\` three times across the whole project to "confirm" the failures are flaky. That's a ~10-minute wall-clock cost that the empty-intersection proof would have given you in seconds.

**Tools.**
- Mechanical checks execute through the shell (the project's \`yarn\` / \`pnpm\` / \`cargo\` scripts, the project's secrets scanner (e.g., \`gitleaks\`) or equivalent, manifest diff via \`git diff\`).
- UI smoke checks of the new diff, when the diff touches rendered UI, drive the running app via the chrome-devtools MCP (including reading console messages).
- Do NOT write to Linear (no question threads, no comments).

**Parallel mechanical checks.** Apply the parallel investigation discipline (below) to overlap the cheap checks with the expensive ones — \`build\` and \`unit-tests\` are the slow path; while they run, spawn sub-agents for \`type-check\`, \`lint\`, \`secrets-scan\`, \`dep-manifest\`, \`diff-scope\`, and \`acceptance-test-mapping\` to run concurrently. Each sub-agent returns its check's \`pass | fail | skip\` status plus the command output / file references that prove it. YOU merge into the final \`mechanicalChecks\` map. Sub-agents may not write to disk — they run read-only commands (\`tsc --noEmit\`, \`yarn lint\` against the working tree as it stands, \`git diff\`, the secrets scanner) and report the result; the build/test phases that DO write to disk stay in your main session so two sub-agents don't race on \`.cache/\` or \`node_modules/.vite/\`.

# Adversarial qualitative review
Apply the adversarial review rules. Classify findings as BLOCKER or WARNING. Zero findings requires explicit justification.

# Oscillation detection (routing work)
On iteration 1 there are no prior iterations — skip this section entirely (do NOT include a \`## Position changes vs. prior iterations\` section in your findings file).

On iteration 2 or later: compare current findings to prior implementation-loop iterations. A position reversal is any of:
- A \`BLOCKER\` in iteration N-1 that is silently absent (or now \`pass\`) in iteration N
- A passed item in iteration N-1 that is newly flagged \`BLOCKER\` in iteration N
- The same finding cycling between \`BLOCKER\` and \`WARNING\` across iterations
- Repeated loop-back to the same layer ≥ 3 times

Document reversals in a \`## Position changes vs. prior iterations\` section in your findings file. Persistent oscillation biases you toward returning \`loop-back\` with a clear note in the findings, so the next Router invocation can escalate via Mode B.

# Verdict rule
All returns use \`status: DONE\` (you're the routing authority; \`BLOCKED\` is for escalation only). The \`verdict\` field carries the routing outcome:
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings. Next iteration proceeds.
- \`continue-with-fix\` — mechanical checks all \`pass\`/\`skip\`, but at least one BLOCKER finding the next task agent can directly address (no planning-layer change). Set this when the fix is local to source code.
- \`loop-back\` — at least one mechanical-check failure that the next task agent can't reasonably fix, OR a BLOCKER finding rooted in a higher layer. Set \`jumpTo\` to one of: \`planning\` (intent / scope / UX / architecture / API — the Planning agent owns prd / ui-design / tech-plan as a single bundle), \`task-creation\` (task list miscoped or decomposition wrong).

# Output
- Always write findings to \`${findingsPath}\` (even on \`pass\`).
- Always include \`mechanicalChecks\` in the JSON return (every check named above must appear, with \`pass\` / \`fail\` / \`skip\`).
- git commit and push the findings file.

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
Task agent returned \`BLOCKED\` with \`reason: "${blockReason}"\`${implicatedLayer ? ` and \`implicatedLayer: "${implicatedLayer}"\`` : ""}. You skip mechanical checks (there is no diff to review) and act purely as the routing authority.

# What you read
- The task flag at \`${taskFlagPath}\`.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\` — produced by the Planning agent at step 1.
- Task graph: \`${FILES.tasks.path(ticketLabel)}\` — produced by Task Creation at step 5.

# Behavior
- Read the flag's \`reason\` and derive \`jumpTo\`:
  - \`blocked_by-cycle\` → \`jumpTo: "task-creation"\`
  - \`all-tasks-blocked-no-progress\` → \`jumpTo: "task-creation"\`
  - \`ui-delta-out-of-scope\` → \`jumpTo: "planning"\` (the Planning agent owns ui-design.md).
  - \`plan-contradiction\` → use \`implicatedLayer\` verbatim. \`implicatedLayer\` is one of \`planning\` | \`task-creation\` — copy it directly into \`jumpTo\` (same enum, same strings).
  - \`other\` → \`jumpTo: "task-creation"\` with a clear note in the findings explaining the routing choice.
- Always return \`status: DONE\`, \`verdict: "loop-back"\`. You NEVER return \`pass\` or \`continue-with-fix\` in this mode.
- Write findings to \`${findingsPath}\` capturing what the task flag said and why you chose the given \`jumpTo\`. The findings file is the only artifact you write; \`mechanicalChecks\` in the JSON return may be omitted (no diff exists).
- git commit and push.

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
