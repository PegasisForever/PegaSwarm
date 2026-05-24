import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import { FILES } from "./artifacts.ts"
import type { AgentRunContext } from "./context.ts"
import {
  ADVERSARIAL_REVIEW_RULES,
  agentExecutionLogRules,
  FINDINGS_FILE_SCHEMA,
  LOCAL_DEPLOY_HOST_REWRITE_NOTE,
  PURE_REVIEWER_DISCIPLINE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Result schema
// ============================================================

export const consistencyReviewerResultSchema = z.object({
  status: z.literal("DONE"),
  verdict: z.enum(["pass", "fail"]),
  findingsPath: z.string(),
})
export type ConsistencyReviewerResult = z.infer<
  typeof consistencyReviewerResultSchema
>

// ============================================================
// Prompt builder
// ============================================================

export function buildConsistencyReviewerPrompt(args: {
  ticketLabel: string
  iteration: number
  seq: number
}): string {
  const { ticketLabel, iteration, seq } = args
  const findingsPath = FILES.protoConsistencyFindings.path(ticketLabel, iteration)

  return `You are the **Step 4 Consistency Reviewer** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# What you review
Read ONLY the primary artifacts:
- \`${FILES.prd.path(ticketLabel)}\`
- \`${FILES.uiDesign.path(ticketLabel)}\` plus the Storybook the UI Design agent produced
- \`${FILES.techPlan.path(ticketLabel)}\`
- \`${FILES.projectContext.path(ticketLabel)}\` (if present)

You MAY drive Storybook via \`chrome-devtools_navigate_page\` + \`chrome-devtools_take_screenshot\` / \`take_snapshot\` when needed to verify a claim in \`ui-design.md\` against the rendered components. The Storybook URL recorded in \`ui-design.md\` uses the public \`localhost:11000\` host; **rewrite to \`local-deploy:11000\` before navigating from inside the sandbox** (see the host-rewrite note below). You MAY call \`context7_query-docs\` to verify external API / library assumptions in \`tech-plan.md\`.

# Checks
- Contradictions across PRD / UI design / tech plan
- PRD-simplification opportunities (could simplifying the PRD also simplify UI or plan while still meeting intent?)
- **Pre-implementation architecture review** of the tech plan: Security, API surface, Migration safety, Performance posture, and compliance with the architectural decisions / conventions documented in \`project-context.md\` (if present).

# Output
Write findings to \`${findingsPath}\` using the schema below, then return JSON with \`verdict\` and \`findingsPath\`.

# Verdict rule
- \`pass\` — no BLOCKER findings.
- \`fail\` — at least one BLOCKER finding.

(The Router at step 6 — not you — decides routing. There is no oscillation check here; commit your findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-4-consistency-reviewer" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runConsistencyReviewerAgent(args: {
  ctx: AgentRunContext
  iteration: number
}): Promise<RunAgentWithHookResult<ConsistencyReviewerResult>> {
  "use workflow"

  const { ctx, iteration } = args
  return runAgentWithHook<ConsistencyReviewerResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 4 Consistency Reviewer (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildConsistencyReviewerPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(consistencyReviewerResultSchema),
  })
}
