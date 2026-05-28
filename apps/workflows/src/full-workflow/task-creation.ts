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
- **The most-recent implementation iteration's findings** at \`docs/${ticketLabel}/findings/implementation/iteration-*\` (pick the highest-numbered directory). If a \`merge-conflict.md\` exists there, the prior Shallow Review aborted an upstream merge and is asking you to schedule a merge-resolution task. See the "Merge-conflict resolution task" rule below.

# Tools
- You MAY query the context7 MCP when drafting \`context\` excerpts that depend on external library APIs.
- Do NOT drive a browser, post questions to Linear, or write to Linear in any form. This agent only reads existing artifacts and writes \`tasks.md\`.

# Task entry shape (mandatory; write to \`${tasksPath}\`)

\`\`\`markdown
${FILES.tasks.template.replaceAll("<ticket>", ticketLabel).trimEnd()}
\`\`\`

# Deep-review SHOULD-FIX fix-tasks + PR-agent loop-back fix-tasks (when looping back on findings)

If you are looping back on findings-driven verdict (either from Step 8 Router Mode A Deep, or from Step 9 PR agent's Phase B / Phase C loop-back), your job in this run is to translate each **actionable** finding into a concrete fix-task that the next implementation-loop iteration will pick up. **Both pathways use the same findings-file schema; treat them symmetrically.**

**Source of truth for which findings are actionable:**

1. **Deep-review pathway** — read the \`## Disposition per finding\` table in \`docs/${ticketLabel}/findings/deep-review/pass-*/router.md\` (highest-numbered pass-* directory). The Router has already classified every SHOULD-FIX and WARNING into one of \`FIX\`, \`DEFER\`, \`DROP\`, or \`PROMOTE-TO-FIX\`. **Only generate fix-tasks for rows whose disposition is \`FIX\` or \`PROMOTE-TO-FIX\`.** Skip \`DEFER\` and \`DROP\` rows entirely — \`DEFER\` becomes an OOS Linear ticket at PR-open time (PR agent's job), \`DROP\` is intentionally not surfaced. BLOCKERs are NOT in the disposition table; they're auto-FIX without judgment — read each BLOCKER directly from the per-angle findings file and generate a fix-task for each.
2. **PR-agent loop-back pathway** — read \`docs/${ticketLabel}/findings/pr/loop-back-*.md\` (latest by timestamp). PR-agent loop-back findings are NOT routed through a disposition table; they go through Copilot / human classification at write time. Treat every BLOCKER and SHOULD-FIX entry in these files as actionable (i.e. equivalent to \`FIX\`). WARNING entries from PR-agent loop-back are not actionable (they appear in summary.md only, no fix-task).

You may see findings from BOTH pathways at once (a PR loop-back can co-occur with prior unresolved deep-review SHOULD-FIX in the router disposition table). Process them as one combined set — each actionable entry becomes one or more fix-tasks per the sizing rule below.

**Signal that this rule applies:** at least one source contains an actionable entry — i.e. the latest \`router.md\`'s disposition table has a row with \`FIX\` or \`PROMOTE-TO-FIX\`, OR the latest \`loop-back-*.md\` has a BLOCKER or SHOULD-FIX.

In the rest of this section, "the finding source" refers to one of those two paths and "actionable finding" means: a deep-review BLOCKER, a disposition-table FIX or PROMOTE-TO-FIX row, OR a PR-loop-back BLOCKER / SHOULD-FIX.

Procedure:

1. **Enumerate the actionable findings.** For the deep-review pathway: walk the disposition table rows; for each \`FIX\` / \`PROMOTE-TO-FIX\` row, follow the \`Finding\` cell (e.g., \`correctness/F-001\`) back to the per-angle findings file (\`correctness-<area>.md\` in the same pass directory) and read the full BLOCKER/SHOULD-FIX/WARNING entry there — that's the source-of-truth Description / Trigger / Impact / Evidence / Suggested fix the task description must cite verbatim. Also enumerate every BLOCKER across the per-angle files directly (BLOCKERs aren't in the disposition table). For the PR-loop-back pathway: walk the actionable entries in the loop-back file. Globally-unique reference shape: \`<angle>/F-NNN\` (deep-review) or \`pr-loop-back-<isoTs>/F-NNN\` (PR-agent).
2. **Group findings into fix-tasks using the same sizing rule that applies elsewhere in this prompt** (target ~2 hours of senior engineer work per task; combine adjacent micro-edits). Concretely:
   - **Default: combine.** Multiple SHOULD-FIX findings that share a file, share a module / folder, share an edit type (e.g., several missing \`encodeURIComponent\` calls in one URL-helpers module), or naturally read together → ONE fix-task. The single Task agent reads them all, makes the edits in one read-edit-test cycle, commits once.
   - **Split** when findings touch genuinely separate domains (e.g., one in \`src/orders/\`, one in \`src/catalog/\` with no shared code path) so independent fix-tasks can dispatch in parallel — same logic as splitting a "frontend / backend / infra" boundary in normal planning.
   - **Hard cap: don't ship a fix-task that would exceed ~4 hours of work.** If you find yourself with one fix-task representing five findings across three files plus a new test file, split along the file boundary.
   - **Don't over-split.** Two single-line edits in the same function are one task. Per-task overhead is real (worker spin-up + Shallow Review pass per task); splitting micro-edits multiplies that overhead and triggers more parallel-batch \`tasks.md\` conflicts (RUNBOOK § 12). A SHOULD-FIX batch of 1–3 closely-related findings is almost always one task.
3. **Each fix-task you emit** at the top of \`${tasksPath}\` (above any existing pending tasks, below any \`T-merge-\` task if one exists):
   - **ID**: hash-based per the normal ID scheme — do NOT re-use a finding ID; the task ID is independent.
   - **Priority**: \`high\`.
   - **Blocked by**: empty within the SHOULD-FIX batch (let the impl-loop's parallel-batch dispatch handle them; SHOULD-FIX fix-tasks do NOT block each other). EXCEPTION: a \`T-merge-*\` task takes precedence — if one exists, all SHOULD-FIX fix-tasks gain it as \`Blocked by\`.
   - **Discovered from**: \`deep-review pass-NNN\` for deep-review-sourced findings (also note the disposition: e.g. \`deep-review pass-002 [FIX] correctness/F-001\` or \`deep-review pass-002 [PROMOTE-TO-FIX from WARNING] mobile-ux/F-002\`), OR \`pr-loop-back <isoTs>\` for PR-agent-sourced findings — when one task covers multiple findings, list every finding reference. Tasks may combine findings from both sources if they share a file / module.
   - **Description**: for each grouped finding, include
     - The finding's reference (\`<angle>/<area>/F-NNN\`).
     - The finding's \`Description\` field verbatim (no paraphrase).
     - The finding's \`Suggested fix\` field verbatim.
     - The exact file path + line range the finding cited.
     - A one-line quote of the problematic code from the finding's Evidence field.
   - **Acceptance**: list the observable behavioral change per finding. If a finding's Suggested fix names a specific code change (e.g., "wrap \`orderId\` with \`encodeURIComponent\`"), the acceptance is "the code at \`<location>\` now applies that change AND existing tests still pass AND a new test exists covering the previously-broken input class."
4. **Update existing pending tasks' \`Blocked by\`** lists: every other pending task gains the new SHOULD-FIX fix-tasks so the impl loop tackles fix-tasks before resuming planned work. EXCEPTION: if a pending task is itself orthogonal to all of the SHOULD-FIX touched paths, you may leave it unblocked — but err on the side of blocking when in doubt; the wasted serialization is cheap, the wrong-order interaction bugs are expensive.
5. **Do NOT delete or cancel the underlying SHOULD-FIX findings.** Findings files are immutable history. Your tasks reference them; that's the linkage.

This is in addition to (not instead of) the normal loop-back behavior of transitioning obsolete tasks to \`cancelled\` and preserving completed ones.

# Merge-conflict resolution task (when the prior Shallow Review aborted an upstream merge)

If you found a \`merge-conflict.md\` in the most-recent implementation-iteration findings directory, you are looping back specifically to schedule the conflict resolution. Do this BEFORE any other task-list edits, even on a normal loop-back where you'd otherwise just edit existing entries:

1. Read \`merge-conflict.md\` to extract the upstream short SHA (the \`Upstream SHA (short)\` line).
2. Write ONE new task at the top of \`${tasksPath}\` with:
   - **ID**: \`T-merge-<short-sha>\` (verbatim — use the short SHA from the findings file, NOT a hash you compute). If a \`T-merge-<short-sha>\` task already exists in \`${tasksPath}\` from a previous failed attempt, do not duplicate it; transition the existing one to \`status: cancelled\` first and write a new entry (the new short SHA may differ if upstream advanced).
   - **Priority**: \`high\`.
   - **Blocked by**: empty (\`Blocked by: none\`).
   - **Discovered from**: \`shallow-review iter <M>\` (where \`<M>\` is the iteration of the merge-conflict findings).
   - **Description (in Context section)**: quote the upstream SHA + base branch from the findings file, link to \`${FILES.implMergeConflict.path(ticketLabel, 0).replace("iteration-000", "iteration-<M>")}\`, and inline the "Reproduction" code block from that file verbatim. The Task agent assigned to this task will follow that exact recipe; do not paraphrase or omit steps.
   - **Acceptance**:
     - [ ] \`git status\` reports a clean working tree on a single commit that has both the local branch tip AND \`github/<baseBranch>\` as ancestors (merge commit landed).
     - [ ] All conflicted files listed in \`merge-conflict.md\` are conflict-marker-free.
     - [ ] \`git log -1 --format=%P HEAD | wc -w\` ≥ 2 (HEAD is a merge commit, OR \`git push origin HEAD\` succeeds with the upstream SHA reachable from the new tip via fast-forward).
3. Add this task ID to the \`Blocked by\` list of every OTHER pending task you emit or preserve in this run. Existing \`pending\` tasks gain \`T-merge-<short-sha>\` in their \`Blocked by\` line (in addition to any existing blockers). This forces the implementation loop to dispatch the merge task as a singleton batch before any source-code work resumes.
4. After the merge task lands in a future iteration, the next task-creation re-entry (if any) will not see \`merge-conflict.md\` for that iteration (only future iterations would create a new one if upstream advances again), so this rule self-disables.

**Why this is its own task (not a Shallow-Review-side fix):** conflict resolution is real code work — reading both sides, judging the intent, sometimes touching multiple files. The Task agent + Shallow Review machinery is the right home for it. Keeping it inside the task graph also means a failed merge attempt is just \`continue-with-fix\` away from another try, with full findings provenance.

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
