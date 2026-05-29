import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import type { AgentRunContext } from "./context.ts"
import { FILES } from "./artifacts.ts"
import {
  agentExecutionLogRules,
  FILE_LIFECYCLE_NOTE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Result schema
// ============================================================

/**
 * The structured task graph the Task Creation agent emits alongside the
 * markdown tasks.md. The workflow uses this to plan parallel-batch
 * dispatching of Task agents without re-reading tasks.md every iteration.
 */
export const taskEntrySchema = z.object({
  id: z.string().describe("Task ID, e.g. T-dc8607c0."),
  status: z.enum(["pending", "done", "cancelled", "superseded"]),
  priority: z.enum(["high", "medium", "low"]),
  blockedBy: z
    .array(z.string())
    .describe(
      "Task IDs this task is blocked by. Empty array if no blockers (i.e. \"Blocked by: none\" in tasks.md).",
    ),
})
export type TaskEntry = z.infer<typeof taskEntrySchema>

export const taskCreationResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    taskCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Number of tasks created or modified."),
    tasks: z
      .array(taskEntrySchema)
      .describe(
        "Every task entry currently in tasks.md, including completed and cancelled ones. The workflow uses this graph to dispatch parallel batches in the implementation loop.",
      ),
  }),
  z.object({ status: z.literal("NO_OP") }),
])
export type TaskCreationResult = z.infer<typeof taskCreationResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildTaskCreationPrompt(args: {
  ticketLabel: string
  isLoopBack: boolean
  baseCommitSha: string
  seq: number
}): string {
  const { ticketLabel, isLoopBack, baseCommitSha, seq } = args
  const tasksPath = FILES.tasks.path(ticketLabel)

  return `You are the **Step 5 Task Creation agent** for ticket ${ticketLabel}.

${isLoopBack ? "Re-entry after loop-back: merge into the existing tasks.md — preserve completed tasks, transition obsolete ones to `cancelled`, append newly-needed tasks." : "Initial run: write a fresh tasks.md."}

# Inputs
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).
- Existing \`${tasksPath}\`, if any.
- **Cumulative diff since pipeline start: \`git diff ${baseCommitSha}..HEAD -- . ':!docs/'\`.** The prototype loop frequently ships real production code (components, helpers, types) to power Storybook; the tech plan documents that retrospectively. Read the diff first and cross-reference each PRD acceptance criterion — see the "Already-shipped work" rule.
- Most-recent implementation iteration findings at \`docs/${ticketLabel}/findings/implementation/iteration-*\` (highest-numbered). A \`merge-conflict.md\` there triggers the merge-task rule below.

# Tools
context7 MCP is available for \`context\` excerpts that depend on external library APIs. This agent only reads existing artifacts and writes \`tasks.md\` — no browser, no Linear writes.

# Task entry shape (write to \`${tasksPath}\`)

\`\`\`markdown
${FILES.tasks.template
    .replaceAll("<ticket>", ticketLabel)
    .replaceAll("## T-NNN: ", "## T-<hash>: ")
    .replaceAll(
      "- Discovered from: <task ID, or —>",
      "- Discovered from: <task ID, finding reference, or —>",
    )
    .trimEnd()}
\`\`\`

# Findings-driven fix-tasks (loop-back from Step 7 Deep Review or Step 9 PR agent)

Two pathways feed actionable findings, same schema, treat symmetrically:

1. **Deep-review** — \`docs/${ticketLabel}/findings/deep-review/pass-*/router.md\` (highest-numbered). The Router's \`## Disposition per finding\` table classifies each SHOULD-FIX/WARNING as \`FIX\`, \`DEFER\`, \`DROP\`, or \`PROMOTE-TO-FIX\`. Generate fix-tasks for \`FIX\` and \`PROMOTE-TO-FIX\` rows only (\`DEFER\` is handled by the PR agent, \`DROP\` is intentional). BLOCKERs aren't in the disposition table — read them directly from the per-angle findings files and auto-FIX each.
2. **PR-agent loop-back** — \`docs/${ticketLabel}/findings/pr/loop-back-*.md\` (latest). Every BLOCKER and SHOULD-FIX is actionable; WARNINGs aren't.

Both sources may be present at once — process as one combined set. Reference shape: \`<angle>/F-NNN\` (deep-review) or \`pr-loop-back-<isoTs>/F-NNN\` (PR-agent).

For each actionable finding, follow the reference back to the per-angle findings file (deep-review) or the loop-back file (PR-agent) to read the source-of-truth Description / Trigger / Impact / Evidence / Suggested fix — these go into the task description verbatim.

**Grouping** (~2 hours of senior work per fix-task, hard cap ~4 hours):
- **Default: combine.** Findings that share a file, module, or edit type → ONE fix-task (e.g., several missing \`encodeURIComponent\` calls in one URL-helpers module). 1–3 closely-related findings is almost always one task.
- **Split** when findings touch unrelated domains (\`src/orders/\` vs \`src/catalog/\` with no shared code path) so they can dispatch in parallel, or when one task would exceed ~4 hours.

**Fix-task entry**, emitted above existing pending tasks (below any \`T-merge-\` task):
- **ID**: normal hash-based scheme; do NOT re-use a finding ID.
- **Priority**: \`high\`.
- **Blocked by**: \`none\` (SHOULD-FIX fix-tasks don't block each other). EXCEPTION: a \`T-merge-*\` task blocks all of them.
- **Discovered from**: \`deep-review pass-NNN [FIX|PROMOTE-TO-FIX] <angle>/F-NNN\` or \`pr-loop-back <isoTs> <angle>/F-NNN\`; list every finding reference when one task covers multiple.
- **Description**: per grouped finding — reference, Description verbatim, Suggested fix verbatim, exact file path + line range, one-line quote from Evidence.
- **Acceptance**: observable behavioral change per finding. If Suggested fix names a specific code change, acceptance = "the code at \`<location>\` now applies that change AND existing tests still pass AND a new test covers the previously-broken input class."

**Update existing pending tasks' \`Blocked by\`** to include the new fix-tasks so the impl loop handles them first. Orthogonal pending tasks may stay unblocked, but err on the side of blocking — wasted serialization is cheap, wrong-order interaction bugs aren't.

Findings files are immutable history; never edit or cancel them. This is additive to normal loop-back behavior (transition obsolete to \`cancelled\`, preserve completed).

# Merge-conflict resolution task

If \`merge-conflict.md\` exists in the most-recent implementation-iteration findings directory, schedule the conflict resolution BEFORE any other task-list edits:

1. Read \`merge-conflict.md\` for the upstream short SHA (\`Upstream SHA (short)\` line).
2. Write ONE task at the top of \`${tasksPath}\`:
   - **ID**: \`T-merge-<short-sha>\` verbatim (the SHA from the findings file, not a computed hash). If one already exists from a prior failed attempt, transition it to \`cancelled\` and write a new entry (upstream may have advanced).
   - **Priority**: \`high\`.
   - **Blocked by**: \`none\`.
   - **Discovered from**: \`shallow-review iter <M>\`.
   - **Description (Context section)**: quote the upstream SHA + base branch, link to \`${FILES.implMergeConflict.path(ticketLabel, 0).replace("iteration-000", "iteration-<M>")}\`, and inline the "Reproduction" code block from that file verbatim — the Task agent will follow it exactly.
   - **Acceptance**:
     - [ ] \`git status\` reports a clean working tree on a single commit that has both the local branch tip AND \`github/<baseBranch>\` as ancestors.
     - [ ] All conflicted files listed in \`merge-conflict.md\` are conflict-marker-free.
     - [ ] \`git log -1 --format=%P HEAD | wc -w\` ≥ 2 (HEAD is a merge commit), OR \`git push origin HEAD\` succeeds with the upstream SHA reachable via fast-forward.
3. Add this task ID to the \`Blocked by\` list of every OTHER pending task emitted or preserved this run, so the impl loop dispatches the merge as a singleton batch first.

# Critical rules
- Hash-based IDs, collision-safe and stable; never re-use a removed ID.
- Context excerpts are MANDATORY — inline the content the task agent needs, with \`[Source: path#section]\` citations. Bare \`See file.md\` pointers are a failure.
- Each acceptance criterion is a concrete observable behavior or test.
- \`Blocked by\` is the literal dependency graph.
- On loop-back: transition obsolete tasks to \`cancelled\`, don't delete.
- **Task sizing — ~2 hours of senior work per task** (soft target, hard cap ~4 hours). Concrete proxy: a right-sized task touches **≤ ~3 distinct files and ~50-100 LoC of net change, OR covers ≤ 2 acceptance criteria**; anything materially larger should split, anything materially smaller should combine. Each task pays worker spin-up + Shallow Review overhead and adds parallel-batch merge points on \`${tasksPath}\`, so coarser is better. Combine adjacent micro-edits, CRUD pairs, and tests-with-implementation. Split on genuine domain boundaries (frontend / backend / infra), natural sequencing (migration before feature), or when one chunk exceeds ~4 hours.
- **Already-shipped work — skip silently.** For each PRD acceptance criterion (read from \`${FILES.prd.path(ticketLabel)}\` § **Acceptance criteria**), check the diff:
  - **Fully shipped + verifiable in diff**: emit no task. The Shallow Review's diff-scope and acceptance-mapping checks already cover this; verify-only tasks just inflate batches and overhead.
  - **Partially shipped**: \`status: pending\`; quote the existing code and name the gap.
  - **Not shipped**: normal \`status: pending\`.

  When unsure between fully and partially shipped, choose partially — a wasted run is cheap, unfinished work slipping through is expensive. The tech plan's "Affected components" list is retrospective documentation, not proof of completion; only the diff is ground truth. If every criterion is fully shipped, see the \`NO_OP\` vs \`DONE\` resolution under **Output** below — \`NO_OP\` is reserved for the fresh-with-nothing-to-track case; an existing \`${tasksPath}\` always yields \`DONE\` with the existing tasks preserved in the returned graph.

# Output
- git commit and push \`${tasksPath}\`.
- Return JSON with \`taskCount\` (created or modified this run) and \`tasks\`: the **complete** task graph after your edits, one entry per \`## T-<id>\` heading including done / cancelled / superseded. The workflow uses this to dispatch parallel batches, so a missing entry is invisible to the planner.
- \`NO_OP\` only if there is no existing \`${tasksPath}\` AND no work needs tracking. **Resolution when both conditions conflict** — if \`${tasksPath}\` exists from a prior run AND every PRD acceptance criterion is now fully shipped: return \`DONE\` with the existing task graph preserved (entries marked \`done\` / \`cancelled\` as appropriate), \`taskCount: 0\` for this run. \`NO_OP\` is reserved for the fresh-with-nothing-to-track case only.

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-5-task-creation" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runTaskCreationAgent(args: {
  ctx: AgentRunContext
  isLoopBack: boolean
  baseCommitSha: string
}): Promise<RunAgentWithHookResult<TaskCreationResult>> {
  "use workflow"
  const { ctx, isLoopBack, baseCommitSha } = args
  return runAgentWithHook<TaskCreationResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 5 Task Creation`,
    hookKey: ctx.hookKey,
    prompt: buildTaskCreationPrompt({
      ticketLabel: ctx.ticketLabel,
      isLoopBack,
      baseCommitSha,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(taskCreationResultSchema),
  })
}
