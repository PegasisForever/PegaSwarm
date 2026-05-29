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
Work on **\`${assignedTaskId}\`** specifically — do NOT pick a different task or touch other tasks' \`status\` fields. ${outstandingNote}

If \`${assignedTaskId}\` cannot be picked up cleanly (row deleted, \`Blocked by\` unsatisfied, premise contradicts the plan), return \`BLOCKED\` rather than substituting another task.`
    : `# Selection priority (pick ONE item)
1. **Address outstanding shallow-review findings** from the previous iteration — the finding *is* the work. ${hasOutstandingReview ? "Outstanding findings are present this iteration: pick this branch." : "No outstanding findings exist this iteration — this branch is unreachable; fall through to (2)."}
2. Unblocked pending tasks (every entry in \`Blocked by\` has \`Status: done\`). Among unblocked, higher \`Priority\` wins.

# Pre-flight checks
Verify the \`Blocked by\` graph in \`${tasksPath}\` has no cycles before picking work. Cycle → \`BLOCKED\` with \`reason: "blocked_by-cycle"\` (the enum value keeps its snake_case spelling — only the tasks.md field name is \`Blocked by\`). Every pending task blocked but no cycle → \`BLOCKED\` with \`reason: "all-tasks-blocked-no-progress"\`. Write a task flag (template below) in either case before returning.`

  return `You are the **Step 6a Task agent** for ticket ${ticketLabel} (implementation iteration ${iteration}).

# What you read
- \`${tasksPath}\`
- Most recent shallow review findings under \`docs/${ticketLabel}/findings/implementation/\` (previous iteration only). ${hasOutstandingReview ? "**There is outstanding review feedback from the previous iteration — address it first.**" : "No outstanding review findings exist this iteration."}
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`.
- Your own prior \`logs/\` entries (source-agent privilege).

${selectionBlock}

# Merge-resolution task (when assigned task id starts with \`T-merge-\`)

If your assigned task ID starts with \`T-merge-\`, skip PRD/UI work entirely — apply the upstream merge whose conflicts caused the prior Shallow Review to loop back.

1. Read the linked \`docs/${ticketLabel}/findings/implementation/iteration-<M>/merge-conflict.md\` from the task's Context: upstream SHA, base branch, conflicted-files list, per-file resolution sketches.
2. Run the reproduction recipe inlined in the task's Context (\`gh auth setup-git\`, add/set the \`github\` remote, \`git fetch\`, \`git merge github/<baseBranch>\`). The merge is expected to stop with conflicts before reaching the commit step, so no \`--no-edit\` is needed here — it only applies to step 5's \`git commit\`.
3. Resolve each conflict using the findings file's sketch — preserve both sides' intent (true merge) rather than take-one-side when both are doing legitimate work; follow renames when one side replaces the other.
4. Cheap sanity check on touched files (e.g., \`pnpm tsc --noEmit\` on them) — skip the full suite, Shallow Review runs that. **If the check fails, re-resolve from step 3; if still failing after one re-attempt, write a task flag and return BLOCKED with \`reason: "other"\` and \`details\` quoting the failure** rather than committing a broken merge.
5. \`git add\` resolved files then \`git commit --no-edit\` (do NOT pass \`-m\` — preserve git's standard merge message).
6. Mark the task \`done\` in \`${tasksPath}\` in the same commit, then \`git push origin HEAD\`.
7. Return \`{ status: "DONE", taskId, discoveredTasks: [] }\` — merge resolution never discovers tasks.

**Edge cases.** Merge fails for non-conflict reasons (network, auth, missing base): task flag with \`reason: "other"\`, \`details: "Merge resolution blocked: <error>"\`, return BLOCKED. \`git status\` already clean (someone merged elsewhere): note the no-op in the log, commit/push the marked-done \`tasks.md\`, return DONE.

**Strict scope.** Do NOT touch files outside the conflicted-files list, with two explicit carve-outs: (a) \`${tasksPath}\` — required for step 6 to mark the merge task \`done\`; (b) this agent's execution log under \`docs/${ticketLabel}/logs/\` — required by the agent-log rules. Both are exempt from the conflicted-files-only restriction. File unrelated cleanups as discovered tasks (\`Discovered from: T-merge-...\`) for the next batch.

# Allowed UI deltas
Small, mechanical changes are in-scope: adding states to existing components (loading, error, empty), props for new data shapes that don't change layout, copy fixes. New components, layout / hierarchy changes, and design-token edits are out — return \`BLOCKED\` with \`reason: "ui-delta-out-of-scope"\` and a task flag describing the proposed change.

# Plan contradictions
If the task's premise contradicts the PRD / UI design / tech plan, write a task flag with \`reason: "plan-contradiction"\` and \`implicatedLayer\` — \`planning\` (covers prd / ui-design / tech-plan as a bundle) or \`task-creation\`.

# Tools
- chrome-devtools MCP for UI verification (including viewport coverage); computer-use MCP only when the target isn't browser-renderable.
- context7 MCP for library API lookups.
- Do NOT write to Linear. Ambiguities surface as \`BLOCKED\`; routing happens via step 6b.

# Output
- Implement one task (or address outstanding findings) end-to-end. Mark it \`done\` in \`${tasksPath}\` in the same commit as the code changes, then push every touched file.
- Append discovered follow-ups to \`${tasksPath}\` with \`Discovered from: <current task ID>\`. Emit each as a full entry in \`discoveredTasks\` matching the row you wrote (the workflow's in-memory graph mirrors this list; \`"Blocked by: none"\` → \`[]\`).
- \`NO_OP\` ONLY when \`${tasksPath}\` has no pending items AND no outstanding review findings (verify both).
- \`BLOCKED\`: commit the task flag at \`${taskFlagPath}\` first, then return \`{ status: "BLOCKED", reason, taskFlagPath, ...implicatedLayer? }\`. **\`implicatedLayer\` contract:** REQUIRED iff \`reason == "plan-contradiction"\` (set to \`"planning"\` or \`"task-creation"\`); FORBIDDEN (omit the field) for every other \`reason\`. Step 6b shallow-review-post-blocked relies on this — emitting it for non-plan-contradiction reasons or omitting it for plan-contradiction is a contract violation.

# Task flag template

\`\`\`markdown
${FILES.implTaskFlag.template.replaceAll("<M>", String(iteration)).trimEnd()}
\`\`\`

# Critical rules
- One task per run. If a task is too big, split it, append the smaller pieces, work on the first only.
- Never silently expand scope — file discovered tasks with \`Discovered from\` linkage instead.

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
