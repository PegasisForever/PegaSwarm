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
      return `Inspect any DB migrations introduced. Static analysis over the migration files plus shell execution of migration up/down in a scratch DB.
- Are they reversible?
- Can they run during a rolling deploy without breaking the running version?
- Do they handle existing data correctly (e.g., adding NOT NULL columns with defaults)?
- Are there backfills with bounded batch sizes?`
    case "public-api-surface":
      return `List every new or modified public API entry point (HTTP routes, library exports, CLI commands). Static analysis over the diff plus shell execution of any project-provided API-surface generators or diff tools.
For each, note:
- Is this a breaking change?
- Is it documented?
- Does it follow the API conventions in \`tech-plan.md\`?`
    case "constitution-compliance":
      return `Read \`project-context.md\` and check the diff against it. Pure file-read review.
- Does the diff respect documented architectural decisions, conventions, and out-of-scope notes?
- If the diff departs from a documented decision, is the departure justified somewhere readable?`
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

  return `You are a **Step 9 Cross-cutting Review agent** for ticket ${ticketLabel} (deep-review pass ${pass}).

Check: **${checkName}**

# What you read
- Cumulative diff since commit \`${baseCommitSha}\` (pipeline-start HEAD). Use \`git diff ${baseCommitSha}..HEAD\`. If the SHA is not reachable (shallow clone), run \`git fetch --depth=100 origin ${baseCommitSha}\` first; deepen further if needed.
- Planning artifacts at \`docs/${ticketLabel}/{prd,ui-design,tech-plan,project-context}.md\`.

# Check description
${crossCuttingCheckDescription(checkName)}

# Tools
Cross-cutting reviewers rely on file reads + shell tooling; they do not call \`chrome-devtools_*\`, \`linear_*\`, \`ask-question_*\`, or other external integrations.

# Output
- Write findings to \`${findingsPath}\` (always).
- git commit and push.

# Verdict rule
- \`pass\` — no BLOCKER findings.
- \`fail\` — at least one BLOCKER finding.

(The Router at step 10 — not you — decides routing.)

${PURE_REVIEWER_DISCIPLINE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-9-cross-${checkName}-pass-${pass}` })}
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
    name: `Step 9 Cross-cutting ${checkName} (pass ${pass})`,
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
