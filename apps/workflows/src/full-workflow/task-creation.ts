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
  seq: number
}): string {
  const { ticketLabel, isLoopBack, seq } = args
  const tasksPath = FILES.tasks.path(ticketLabel)

  return `You are the **Step 5 Task Creation agent** for ticket ${ticketLabel}.

# Context
${isLoopBack ? "This is a re-entry after loop-back. Read the existing tasks.md and update it — preserve completed tasks, transition obsolete ones to `cancelled`, append newly-needed tasks." : "This is the initial run. Write a fresh tasks.md."}

# What you read
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).
- Existing \`${tasksPath}\` (if any) — merge rather than overwrite.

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
}): Promise<RunAgentWithHookResult<TaskCreationResult>> {
  "use workflow"
  const { ctx, isLoopBack } = args
  return runAgentWithHook<TaskCreationResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 5 Task Creation`,
    hookKey: ctx.hookKey,
    prompt: buildTaskCreationPrompt({
      ticketLabel: ctx.ticketLabel,
      isLoopBack,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(taskCreationResultSchema),
  })
}
