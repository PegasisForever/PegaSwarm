import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import type { AgentRunContext } from "./context.ts"
import {
  agentExecutionLogRules,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Merge Findings (workflow helper, not part of the spec's agent list)
//
// Fan-in for parallel deep-review reviewers. Each reviewer pushes its own
// branch with findings on a unique file path; this agent merges all of them
// back so the downstream Router (step 10) sees every finding on one branch.
// ============================================================

export const mergeFindingsResultSchema = z.object({
  status: z.literal("DONE"),
  mergedBranches: z.array(z.string()),
  conflictsResolved: z.number().int().nonnegative(),
})
export type MergeFindingsResult = z.infer<typeof mergeFindingsResultSchema>

export type MergeConflictStrategy = "union" | "abort"

export function buildMergeFindingsPrompt(args: {
  ticketLabel: string
  pass: number
  branches: string[]
  conflictStrategy: MergeConflictStrategy
  seq: number
}): string {
  const { ticketLabel, pass, branches, conflictStrategy, seq } = args
  const branchList = branches.map((b) => `- \`${b}\``).join("\n")

  const conflictBlock =
    conflictStrategy === "union"
      ? `3. **Conflicts.** By design, each reviewer writes to a unique file path, so true conflicts should not occur. If git reports a conflict anyway, resolve with the union strategy: keep BOTH sides' content (drop the conflict markers; concatenate the two halves). Concretely: for each conflicted file, edit to remove the \`<<<<<<<\`, \`=======\`, \`>>>>>>>\` markers while preserving every line between them; then \`git add\` and continue the merge. Never \`git checkout --ours\` or \`--theirs\` — both would drop a reviewer's findings.`
      : `3. **Conflicts.** You are merging source-code branches, not findings files. Concatenating conflicted source produces broken syntax, so the union strategy is NOT acceptable here. If git reports any conflict, \`git merge --abort\` and return \`status: FAILED\` immediately. The orchestrator will route the un-merged branches through a loop-back. Do NOT attempt to manually resolve a source-code conflict — that's a planning-layer responsibility, not yours.`

  return `You are the **Merge Findings agent** (workflow helper, pass ${pass}) for ticket ${ticketLabel}.

The pipeline ran ${branches.length} agents in parallel. Each forked from the same starting point and pushed its own branch. Your job is purely git plumbing: merge every listed branch into your current HEAD so downstream work sees all changes on one branch.

# Conflict policy
**${conflictStrategy === "union" ? "union" : "abort"}** — see step 3.

# Branches to merge
${branchList}

# Your task
1. \`git fetch origin ${branches.join(" ")}\`. If a fetch fails, retry once with the same command; if it still fails, return \`status: FAILED\` so the orchestrator can retry the whole agentRun.
2. Merge each branch into your current HEAD in turn:
   - \`git merge --no-ff --no-edit origin/<branch>\` for each branch in the list above.
   - Use \`--no-ff\` so the merge commits are visible in history.
${conflictBlock}
4. After all merges succeed, \`git push origin HEAD\`. The sandbox's checked-out branch is what you push to.

\`NO_OP\` and \`BLOCKED\` do not apply to this agent — you always have at least one branch to merge, and the merge work is mechanical. Any irrecoverable error should be \`FAILED\`.

# Output
Return JSON: \`mergedBranches\` (the full list you successfully merged) and \`conflictsResolved\` (number of merge conflicts you had to resolve manually).

# Critical rules
- Do NOT modify findings files themselves. Your job is purely git plumbing.
- Do NOT skip a branch. Every branch in the list MUST be merged or the run must fail loudly.
- Do NOT cherry-pick or squash. Use real merges so the commit graph stays accurate.

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `merge-findings-pass-${pass}` })}
`
}

export async function runMergeFindingsAgent(args: {
  ctx: AgentRunContext
  pass: number
  branches: string[]
  /**
   * `union` (default): on conflict, keep both sides' content (correct for
   * findings files that are intended to be combined). `abort`: on conflict,
   * fail the merge so the orchestrator can route via loop-back (correct for
   * source-code merges in the implementation loop, where union-concatenating
   * conflicted code produces broken syntax).
   */
  conflictStrategy?: MergeConflictStrategy
  /** Optional display-label override; defaults to "Merge Findings (pass N)". */
  label?: string
}): Promise<RunAgentWithHookResult<MergeFindingsResult>> {
  "use workflow"
  const { ctx, pass, branches, conflictStrategy, label } = args
  return runAgentWithHook<MergeFindingsResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: label ?? `Merge Findings (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildMergeFindingsPrompt({
      ticketLabel: ctx.ticketLabel,
      pass,
      branches,
      conflictStrategy: conflictStrategy ?? "union",
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(mergeFindingsResultSchema),
  })
}
