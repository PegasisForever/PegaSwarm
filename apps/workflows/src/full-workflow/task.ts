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
  MECHANICAL_DEFINITION_OF_DONE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"
import { taskEntrySchema } from "./task-creation.ts"

// ============================================================
// Result schema
// ============================================================

export const taskAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    taskId: z.string().describe("ID of the task worked on this iteration."),
    discoveredTasks: z
      .array(taskEntrySchema)
      .describe(
        "Full entries for any newly appended tasks (may be empty). The workflow's in-memory task graph is updated from this list — emit a complete entry per discovery (id, status, priority, blockedBy), not just an ID.",
      ),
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
      .enum(["planning", "task-creation"])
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
  /**
   * When set, the workflow has already selected this task for you — do NOT
   * apply selection priority logic; just work on this task. The workflow's
   * batch planner uses this to dispatch multiple Task agents in parallel
   * with non-overlapping work.
   */
  assignedTaskId?: string
  seq: number
}): string {
  const { ticketLabel, iteration, hasOutstandingReview, assignedTaskId, seq } =
    args
  const tasksPath = FILES.tasks.path(ticketLabel)
  const taskFlagPath = FILES.implTaskFlag.path(
    ticketLabel,
    iteration,
    assignedTaskId,
  )

  const outstandingNote =
    assignedTaskId && hasOutstandingReview
      ? `Outstanding review feedback on a prior iteration's batch may still be relevant — read the latest shallow-review.md and incorporate any findings that touch \`${assignedTaskId}\`'s files.`
      : ""

  const selectionBlock = assignedTaskId
    ? `# Assigned task (no selection)
You have been dispatched by the workflow to work on **\`${assignedTaskId}\`** specifically. Do NOT pick a different task; do NOT touch other tasks' \`status\` fields. ${outstandingNote}

If \`${assignedTaskId}\` cannot be picked up cleanly (its row was deleted, its \`Blocked by\` is unsatisfied, the task premise contradicts the plan), return \`BLOCKED\` with the appropriate reason rather than substituting another task.`
    : `# Selection priority (pick ONE item)
${hasOutstandingReview ? "1. Outstanding review findings from the previous iteration — the finding *is* the work." : "1. No outstanding findings; skip to (2)."}
2. Unblocked pending tasks (every entry in \`Blocked by\` has \`status: done\`). Among unblocked, higher \`Priority\` wins.

# Pre-flight checks
- **Cycle detection.** Verify the \`blocked_by\` graph in \`${tasksPath}\` has no cycles BEFORE picking work. If a cycle exists, do NOT modify code; write a task flag (template below) and return \`BLOCKED\` with \`reason: "blocked_by-cycle"\` and \`taskFlagPath\`.
- **No-progress detection.** If every pending task is blocked but no cycle is present, write a task flag and return \`BLOCKED\` with \`reason: "all-tasks-blocked-no-progress"\`.`

  return `You are the **Step 6a Task agent** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# What you read
- \`${tasksPath}\`
- Most recent shallow review findings under \`docs/${ticketLabel}/findings/implementation/\` (previous iteration only). ${hasOutstandingReview ? "**There is outstanding review feedback from the previous iteration — address it first.**" : "No outstanding review findings exist this iteration."}
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- Your own prior \`logs/\` entries (source-agent privilege).

${selectionBlock}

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
If you discover that the task's premise contradicts the PRD / UI design / tech plan, do NOT guess. Write a task flag with \`reason: "plan-contradiction"\` and the layer responsible in \`implicatedLayer\` — one of \`planning\` (the Planning agent owns prd / ui-design / tech-plan as a single bundle, so any contradiction in those three artifacts routes here) or \`task-creation\`.

# Tools
- For UI verification while implementing or extending components (including viewport coverage), drive the browser via the chrome-devtools MCP.
- For library API lookups, query the context7 MCP.
- Fall back to the computer-use MCP only when the target cannot be rendered in a browser.
- Do NOT write to Linear (no question threads, no comments). Ambiguities surface as \`BLOCKED\` with a task flag; routing happens via step 6b.

# Output
- Implement one task (or address outstanding review findings) end-to-end. Mark the task \`done\` in \`${tasksPath}\` BEFORE committing.
- Append any discovered follow-up tasks to \`${tasksPath}\` with \`Discovered from: <current task ID>\`.
- git commit and push every file you touched.
- Return JSON: \`{ status: "DONE", taskId, discoveredTasks }\` on success. For each discovered task, emit a full entry — \`id\`, \`status\` (typically \`pending\`), \`priority\`, and \`blockedBy\` (array of task IDs; \`"Blocked by: none"\` → \`[]\`) — matching the entry you wrote to \`tasks.md\`. The workflow's in-memory task graph relies on this; emit empty \`discoveredTasks: []\` if you didn't add any.
- Return \`{ status: "NO_OP" }\` ONLY if \`${tasksPath}\` has no pending items AND no outstanding review findings (verify BOTH explicitly).
- For \`BLOCKED\`, commit the task flag at \`${taskFlagPath}\` first, then return \`{ status: "BLOCKED", reason, taskFlagPath, ...implicatedLayer? }\`.

# Task flag template

\`\`\`markdown
${FILES.implTaskFlag.template.replaceAll("<M>", String(iteration)).trimEnd()}
\`\`\`

# Critical rules
- One task per run. Never batch multiple tasks. If a task is too big, split it and append the smaller pieces, then work on the first one only.
- Update \`${tasksPath}\` to mark the task \`done\` BEFORE committing source-code changes — both go in the same commit.
- Never silently expand scope. File new tasks with \`Discovered from\` linkage rather than doing extra work inside the current task.

${MECHANICAL_DEFINITION_OF_DONE}

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: assignedTaskId ? `step-6a-task-iter-${iteration}-${assignedTaskId}` : `step-6a-task-iter-${iteration}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runTaskAgent(args: {
  ctx: AgentRunContext
  iteration: number
  hasOutstandingReview: boolean
  assignedTaskId?: string
}): Promise<RunAgentWithHookResult<TaskAgentResult>> {
  "use workflow"
  const { ctx, iteration, hasOutstandingReview, assignedTaskId } = args
  return runAgentWithHook<TaskAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: assignedTaskId
      ? `Step 6a Task (iter ${iteration}, ${assignedTaskId})`
      : `Step 6a Task (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildTaskAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      hasOutstandingReview,
      assignedTaskId,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(taskAgentResultSchema),
  })
}
