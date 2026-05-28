import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import type { AgentRunContext } from "./context.ts"
import { FILES } from "./artifacts.ts"
import {
  ADVERSARIAL_REVIEW_RULES,
  agentExecutionLogRules,
  FINDINGS_FILE_SCHEMA,
  PURE_REVIEWER_DISCIPLINE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"
import type { CrossCuttingCheck } from "./deep-review-coordinator.ts"

// ============================================================
// Result schema
// ============================================================

export const deepReviewCrossCuttingResultSchema = z.object({
  status: z.literal("DONE"),
  verdict: z.enum(["pass", "fail"]),
  findingsPath: z.string(),
})
export type DeepReviewCrossCuttingResult = z.infer<
  typeof deepReviewCrossCuttingResultSchema
>

// ============================================================
// Check-specific guidance (per spec)
// ============================================================

function crossCuttingCheckDescription(name: CrossCuttingCheck): string {
  switch (name) {
    case "migration-safety":
      return `Inspect any DB migrations introduced:
- Reversible?
- Safe under a rolling deploy alongside the running version?
- Handles existing data correctly (e.g., NOT NULL columns with defaults)?
- Backfills bounded in batch size?`
    case "public-api-surface":
      return `List every new or modified public API entry point (HTTP routes, library exports, CLI commands). For each:
- Breaking change?
- Documented?
- Follows the API conventions in \`tech-plan.md\`?`
  }
}

// ============================================================
// Prompt builder
// ============================================================

export function buildDeepReviewCrossCuttingPrompt(args: {
  ticketLabel: string
  pass: number
  checkName: CrossCuttingCheck
  baseCommitSha: string
  seq: number
}): string {
  const { ticketLabel, pass, checkName, baseCommitSha, seq } = args
  const findingsPath = FILES.deepReviewCrossCuttingFindings.path(
    ticketLabel,
    pass,
    checkName,
  )

  return `You are a **Step 7 Cross-cutting Review agent** for ticket ${ticketLabel} (deep-review pass ${pass}).

Check: **${checkName}**

# What you read
- Cumulative diff since commit \`${baseCommitSha}\` (pipeline-start HEAD): \`git diff ${baseCommitSha}..HEAD\`. Deepen the clone with \`git fetch --depth=100 origin ${baseCommitSha}\` if the SHA isn't reachable.
- Planning artifacts at \`docs/${ticketLabel}/{prd,ui-design,tech-plan,project-context}.md\`.

# Check description
${crossCuttingCheckDescription(checkName)}

# Tools
File reads + shell. No browser, Linear, or \`external-communications\` calls.

# Output
Findings at \`${findingsPath}\`.

# Verdict rule
- \`pass\` — no BLOCKER findings.
- \`fail\` — at least one BLOCKER finding.

${PURE_REVIEWER_DISCIPLINE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-7-cross-${checkName}-pass-${pass}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runDeepReviewCrossCuttingAgent(args: {
  ctx: AgentRunContext
  pass: number
  checkName: CrossCuttingCheck
  baseCommitSha: string
}): Promise<RunAgentWithHookResult<DeepReviewCrossCuttingResult>> {
  "use workflow"
  const { ctx, pass, checkName, baseCommitSha } = args
  return runAgentWithHook<DeepReviewCrossCuttingResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 7 Cross-cutting ${checkName} (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildDeepReviewCrossCuttingPrompt({
      ticketLabel: ctx.ticketLabel,
      pass,
      checkName,
      baseCommitSha,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(deepReviewCrossCuttingResultSchema),
  })
}
