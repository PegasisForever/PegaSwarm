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

export function buildMergeFindingsPrompt(args: {
  ticketLabel: string
  pass: number
  branches: string[]
  seq: number
}): string {
  const { ticketLabel, pass, branches, seq } = args
  const branchList = branches.map((b) => `- \`${b}\``).join("\n")

  return `You are the **Merge Findings agent** (workflow helper, pass ${pass}) for ticket ${ticketLabel}.

The deep review phase ran ${branches.length} reviewers in parallel. Each forked from the same starting point and pushed its own branch containing its findings file. Your job is purely git plumbing: merge every listed branch into your current HEAD so the downstream Router agent sees all findings on one branch.

# Branches to merge
${branchList}

# Your task
1. \`git fetch origin ${branches.join(" ")}\`. If a fetch fails, retry once with the same command; if it still fails, return \`status: FAILED\` so the orchestrator can retry the whole agentRun.
2. Merge each branch into your current HEAD in turn:
   - \`git merge --no-ff --no-edit origin/<branch>\` for each branch in the list above.
   - Use \`--no-ff\` so the merge commits are visible in history.
3. **Conflicts.** By design, each reviewer writes to a unique file path, so true conflicts should not occur. If git reports a conflict anyway, resolve with the union strategy: keep BOTH sides' content (drop the conflict markers; concatenate the two halves). Concretely: for each conflicted file, edit to remove the \`<<<<<<<\`, \`=======\`, \`>>>>>>>\` markers while preserving every line between them; then \`git add\` and continue the merge. Never \`git checkout --ours\` or \`--theirs\` — both would drop a reviewer's findings.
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
}): Promise<RunAgentWithHookResult<MergeFindingsResult>> {
  "use workflow"
  const { ctx, pass, branches } = args
  return runAgentWithHook<MergeFindingsResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Merge Findings (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildMergeFindingsPrompt({
      ticketLabel: ctx.ticketLabel,
      pass,
      branches,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(mergeFindingsResultSchema),
  })
}
