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

export const taskAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    taskId: z.string().describe("ID of the task worked on this iteration."),
    discoveredTaskIds: z
      .array(z.string())
      .describe("IDs of any newly appended tasks (may be empty)."),
  }),
  z.object({
    status: z.literal("NO_OP"),
  }),
  z.object({
    status: z.literal("BLOCKED"),
    reason: z.enum([
      "blocked_by-cycle",
      "all-tasks-blocked-no-progress",
      "ui-delta-out-of-scope",
      "plan-contradiction",
      "other",
    ]),
    taskFlagPath: z
      .string()
      .describe("Path to the committed task-flag file describing the block."),
    implicatedLayer: z
      .enum(["prd", "ui-design", "tech-plan", "task-creation"])
      .optional()
      .describe("Set when reason=plan-contradiction so Shallow Review can route."),
  }),
])
export type TaskAgentResult = z.infer<typeof taskAgentResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildTaskAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  hasOutstandingReview: boolean
  seq: number
}): string {
  const { ticketLabel, iteration, hasOutstandingReview, seq } = args
  const tasksPath = FILES.tasks.path(ticketLabel)
  const taskFlagPath = FILES.implTaskFlag.path(ticketLabel, iteration)

  return `You are the **Step 8a Task agent** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# What you read
- \`${tasksPath}\`
- Most recent shallow review findings under \`docs/${ticketLabel}/findings/implementation/\` (previous iteration only). ${hasOutstandingReview ? "**There is outstanding review feedback from the previous iteration — address it first.**" : "No outstanding review findings exist this iteration."}
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- Your own prior \`logs/\` entries (source-agent privilege).

# Selection priority (pick ONE item)
${hasOutstandingReview ? "1. Outstanding review findings from the previous iteration — the finding *is* the work." : "1. No outstanding findings; skip to (2)."}
2. Unblocked pending tasks (every entry in \`Blocked by\` has \`status: done\`). Among unblocked, higher \`Priority\` wins.

# Pre-flight checks
- **Cycle detection.** Verify the \`blocked_by\` graph in \`${tasksPath}\` has no cycles BEFORE picking work. If a cycle exists, do NOT modify code; write a task flag (template below) and return \`BLOCKED\` with \`reason: "blocked_by-cycle"\` and \`taskFlagPath\`.
- **No-progress detection.** If every pending task is blocked but no cycle is present, write a task flag and return \`BLOCKED\` with \`reason: "all-tasks-blocked-no-progress"\`.

# Allowed UI deltas
You MAY make small, mechanical UI changes WITHOUT looping back to UI Design:
- Adding states to existing components (loading skeletons, error toasts, empty-state placeholders)
- Adding props for new data shapes that don't change layout
- Copy fixes

You may NOT:
- Create new components
- Change layouts or information hierarchy
- Modify design tokens

Out-of-scope UI requests must return \`BLOCKED\` with \`reason: "ui-delta-out-of-scope"\` and a task flag describing the proposed change.

# Plan contradictions
If you discover that the task's premise contradicts the PRD / UI design / tech plan, do NOT guess. Write a task flag with \`reason: "plan-contradiction"\` and the layer responsible in \`implicatedLayer\` (\`prd\` | \`ui-design\` | \`tech-plan\` | \`task-creation\`).

# Tools
- For UI verification while implementing or extending components: \`chrome-devtools_*\` (\`navigate_page\`, \`take_screenshot\`, \`take_snapshot\`, \`click\`, \`fill_form\`, \`evaluate_script\`; \`resize_page\` / \`emulate\` for viewport coverage).
- For library API lookups: \`context7_resolve-library-id\` + \`context7_query-docs\`.
- Fall back to \`computer-use_*\` only when the target cannot be rendered in a browser.
- Do NOT call \`ask-question_*\` or \`linear_save_*\`. Ambiguities surface as \`BLOCKED\` with a task flag; routing happens via step 8b.

# Output
- Implement one task (or address outstanding review findings) end-to-end. Mark the task \`done\` in \`${tasksPath}\` BEFORE committing.
- Append any discovered follow-up tasks to \`${tasksPath}\` with \`Discovered from: <current task ID>\`.
- git commit and push every file you touched.
- Return JSON: \`{ status: "DONE", taskId, discoveredTaskIds }\` on success; \`{ status: "NO_OP" }\` ONLY if \`${tasksPath}\` has no pending items AND no outstanding review findings (verify BOTH explicitly).
- For \`BLOCKED\`, commit the task flag at \`${taskFlagPath}\` first, then return \`{ status: "BLOCKED", reason, taskFlagPath, ...implicatedLayer? }\`.

# Task flag template

\`\`\`markdown
${FILES.implTaskFlag.template.replaceAll("<M>", String(iteration)).trimEnd()}
\`\`\`

# Critical rules
- One task per run. Never batch multiple tasks. If a task is too big, split it and append the smaller pieces, then work on the first one only.
- Update \`${tasksPath}\` to mark the task \`done\` BEFORE committing source-code changes — both go in the same commit.
- Never silently expand scope. File new tasks with \`Discovered from\` linkage rather than doing extra work inside the current task.

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-8a-task-iter-${iteration}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runTaskAgent(args: {
  ctx: AgentRunContext
  iteration: number
  hasOutstandingReview: boolean
}): Promise<RunAgentWithHookResult<TaskAgentResult>> {
  "use workflow"
  const { ctx, iteration, hasOutstandingReview } = args
  return runAgentWithHook<TaskAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 8a Task (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildTaskAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      hasOutstandingReview,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(taskAgentResultSchema),
  })
}
