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
// Shallow Review (step 8b) — two modes.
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
  seq: number
}): string {
  const { ticketLabel, iteration, taskIds, discoveredTaskIds, parallelBranches, seq } = args
  const findingsPath = FILES.implShallowReviewFindings.path(ticketLabel, iteration)
  const batchSummary =
    taskIds.length === 1
      ? `task \`${taskIds[0]}\``
      : `${taskIds.length} parallel tasks: ${taskIds.map((id) => `\`${id}\``).join(", ")}`
  const fanInBlock = buildFanInMergeStep({
    branches: parallelBranches,
    conflictStrategy: "abort",
  })

  return `You are the **Step 8b Shallow Review agent (post-DONE mode)** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# Trigger
Task agent(s) returned \`DONE\` for ${batchSummary}${discoveredTaskIds.length ? ` (and appended discovered tasks: ${discoveredTaskIds.join(", ")})` : ""}. You are a hybrid: you BOTH review the merged diff AND act as the routing authority for the implementation loop. The pure-reviewer independence rule does NOT apply to you — you read prior iteration findings to detect oscillation.

${fanInBlock ? `${fanInBlock}\n\n` : ""}${taskIds.length > 1 ? `# Parallel-batch review
This batch ran ${taskIds.length} Task agents concurrently. Once you've merged their branches per Step 0 above, review the combined diff. Pay specific attention to interactions BETWEEN the parallel tasks: a function one task added that another task uses, a shared CSS module both touched, a type that one task changed and another consumes. The merge plumbing only checks for textual conflicts — semantic interaction bugs are exactly what this review is for. If a finding implicates the interaction (not a single task's diff in isolation), name both task IDs in the finding.

` : ""}

# What you read
- The just-completed task entry in \`${FILES.tasks.path(ticketLabel)}\`.
- Diff since the previous task's commit (latest HEAD vs. prior-iteration's task commit).
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- ALL prior iteration findings: \`docs/${ticketLabel}/findings/implementation/iteration-*/shallow-review.md\` (for oscillation detection).
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Mechanical checks (any failure auto-fails)
| Check | What it asserts |
|---|---|
| build | Project still builds (e.g., \`yarn build\` or equivalent) |
| type-check | No new type errors |
| lint | Linter passes on changed files |
| unit-tests | Full unit test suite passes |
| diff-scope | Files modified match the task's declared context — flag scope creep |
| acceptance-test-mapping | Every acceptance checkbox in the task has a corresponding test exercising it |
| secrets-scan | No credentials / keys / tokens in the diff (gitleaks-style) |
| dep-manifest | If manifest files changed, list new deps (caller will surface for human judgment) |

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

Document reversals in a \`## Position changes vs. prior iterations\` section in your findings file. Persistent oscillation biases you toward returning \`loop-back\` with a clear note in the findings, so the next Router invocation can escalate via Mode C.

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

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-8b-shallow-review-post-done-iter-${iteration}` })}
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
}): Promise<RunAgentWithHookResult<ShallowReviewResult>> {
  "use workflow"
  const { ctx, iteration, taskIds, discoveredTaskIds, parallelBranches } = args
  return runAgentWithHook<ShallowReviewResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 8b Shallow Review (post-DONE iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildShallowReviewPostDonePrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      taskIds,
      discoveredTaskIds,
      parallelBranches,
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

  return `You are the **Step 8b Shallow Review agent (post-BLOCKED mode)** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# Trigger
Task agent returned \`BLOCKED\` with \`reason: "${blockReason}"\`${implicatedLayer ? ` and \`implicatedLayer: "${implicatedLayer}"\`` : ""}. You skip mechanical checks (there is no diff to review) and act purely as the routing authority.

# What you read
- The task flag at \`${taskFlagPath}\`.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\` — produced by the Planning agent at step 1.
- Task graph: \`${FILES.tasks.path(ticketLabel)}\` — produced by Task Creation at step 7.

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

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-8b-shallow-review-post-blocked-iter-${iteration}` })}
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
    name: `Step 8b Shallow Review (post-BLOCKED iter ${iteration})`,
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
