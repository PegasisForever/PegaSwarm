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

# Context
${isLoopBack ? "This is a re-entry after loop-back. Read the existing tasks.md and update it — preserve completed tasks, transition obsolete ones to `cancelled`, append newly-needed tasks." : "This is the initial run. Write a fresh tasks.md."}

# What you read
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).
- Existing \`${tasksPath}\` (if any) — merge rather than overwrite.
- **The cumulative diff since pipeline start: \`git diff ${baseCommitSha}..HEAD -- . ':!docs/'\`.** This is what the Planning agent (and any prior task agents on a loop-back) already committed. The prototype loop frequently ships real production code — components, helpers, type changes — to power Storybook. The tech plan describes that commitment retrospectively, so a naïve task list treats already-shipped work as "still to do" and Task agents end up running verify-only. Read the diff first; cross-reference each PRD acceptance criterion against it. See the "Skip-or-pre-complete already-shipped work" rule below.

# Tools
- You MAY query the context7 MCP when drafting \`context\` excerpts that depend on external library APIs.
- Do NOT drive a browser, post questions to Linear, or write to Linear in any form. This agent only reads existing artifacts and writes \`tasks.md\`.

# Task entry shape (mandatory; write to \`${tasksPath}\`)

\`\`\`markdown
${FILES.tasks.template.replaceAll("<ticket>", ticketLabel).trimEnd()}
\`\`\`

# Critical rules
- Use a hash-based ID scheme so IDs are collision-safe and stable; never re-use a removed ID for a new task.
- Context excerpts are MANDATORY. Bare \`See file.md\` pointers are a failure — inline the actual content the task agent needs, with \`[Source: path#section]\` citations.
- Each acceptance criterion must be a concrete observable behavior or test, not a vague intent like "looks good".
- \`Blocked by\` is the dependency graph — only list tasks that must literally complete before this one is safe to pick up.
- On loop-back: transition obsolete tasks to \`status: cancelled\` rather than deleting them.
- **Task sizing — target ~2 hours of senior engineer work per task.** This is a soft target, not a strict rule, but bias toward it. Combine adjacent micro-edits into one task (e.g., "add a helper *and* its single caller", "add a prop *and* the one place it's used") rather than splitting them. Reasons:
  - **Per-task overhead is real.** Each task spawns a fresh worker container + a fresh agentRun + a Shallow Review pass. Splitting one hour of real work into three 20-minute tasks pays that overhead three times for no gain.
  - **Parallel fan-out gets riskier the finer the slices.** Every parallel Task agent batch in the implementation loop is a fan-in merge point; conflicting edits to \`${tasksPath}\` (status flips, whitespace re-formatting) cost an iteration when the merge aborts. Coarser tasks mean fewer parallel-eligible pairs.
  - **Do split** when tasks touch genuinely unrelated domains (frontend / backend / infra), have natural sequencing (migration before feature), or when a single chunk would exceed ~4 hours.
  - **Don't split** trivial pairings ("add file X" + "import file X in Y"), CRUD pairs ("write" + "read"), or test-paired-with-implementation tasks. Tests belong with the code they test, not as a separate task.
- **Skip already-shipped work entirely — do NOT emit a task for it.** For each PRD acceptance criterion, walk the diff (\`git diff ${baseCommitSha}..HEAD -- . ':!docs/'\`) and check whether the criterion is already satisfied by code that landed during the prototype loop. There are three cases:
  - **Fully shipped + verifiable in diff** (component exists, helper has the right signature, integration point wires it up, tests would mechanically pass): **do not emit a task entry for it at all.** Skip silently. The implementation loop only needs to know about real work to do; verify-only tasks inflate \`tasks.md\` line count, drive extra parallel batches, and force per-batch Shallow Review passes that re-validate already-shipped code. The Shallow Review's diff-scope and acceptance-test-mapping checks already cover "did Planning actually ship what the PRD called for" — you don't need a synthetic task to surface it.
  - **Partially shipped** (e.g., component file exists but acceptance criterion adds states / props / integration that aren't there): emit \`status: pending\` with context that *quotes* the existing code and *names* the gap. Don't ask the Task agent to re-write what already exists.
  - **Not shipped at all** (typical pure-backend / pure-infra ticket where Planning didn't ship code): normal \`status: pending\`.

  Bias: when in doubt between "fully shipped" and "partially shipped", choose partially-shipped — a Task agent that finds a real gap is cheap, but skipping a partial as fully-shipped would let unfinished work merge without anyone implementing it. Never trust the tech plan's "Affected components" list as proof of completion — the tech plan is retrospective documentation, not a verification that the code is correct or complete; only the diff is ground truth. **If every PRD acceptance criterion falls into "fully shipped", return \`NO_OP\` rather than emitting an empty tasks.md.**

# Output
- git commit and push \`${tasksPath}\`.
- Return JSON with:
  - \`taskCount\`: number of tasks created or modified this run.
  - \`tasks\`: the **complete** task graph after your edits — one entry per \`## T-<id>\` heading in the final \`tasks.md\`, including done / cancelled / superseded entries. Each entry has \`id\`, \`status\`, \`priority\`, and \`blockedBy\` (an array of task IDs; \`"Blocked by: none"\` → \`[]\`). The workflow uses this graph to dispatch Task agents in parallel batches, so accuracy matters — a missing entry will be invisible to the planner.
- \`NO_OP\` is only valid if there is no existing \`tasks.md\` AND no work needs to be tracked (rare).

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
