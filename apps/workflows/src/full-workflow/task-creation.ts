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

export const taskCreationResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    taskCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Number of tasks created or modified."),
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

  return `You are the **Step 7 Task Creation agent** for ticket ${ticketLabel}.

# Context
${isLoopBack ? "This is a re-entry after loop-back. Read the existing tasks.md and update it — preserve completed tasks, transition obsolete ones to `cancelled`, append newly-needed tasks." : "This is the initial run. Write a fresh tasks.md."}

# What you read
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).
- Existing \`${tasksPath}\` (if any) — merge rather than overwrite.

# Tools
- You MAY call \`context7_resolve-library-id\` + \`context7_query-docs\` when drafting \`context\` excerpts that depend on external library APIs.
- Do NOT call \`chrome-devtools_*\`, \`ask-question_*\`, or \`linear_save_*\`. This agent only reads existing artifacts and writes \`tasks.md\`.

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
- Return JSON with \`taskCount\` (number of tasks created or modified).
- \`NO_OP\` is only valid if there is no existing \`tasks.md\` AND no work needs to be tracked (rare).

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-7-task-creation" })}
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
    name: `Step 7 Task Creation`,
    hookKey: ctx.hookKey,
    prompt: buildTaskCreationPrompt({
      ticketLabel: ctx.ticketLabel,
      isLoopBack,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(taskCreationResultSchema),
  })
}
