import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import type { AgentRunContext } from "./context.ts"
import { FILES } from "./artifacts.ts"
import {
  agentExecutionLogRules,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Predefined deep-review angles and cross-cutting checks (per spec)
// ============================================================

export const DEEP_REVIEW_ANGLES = [
  "desktop-ux",
  "mobile-ux",
  "accessibility",
  "security",
  "performance",
  "correctness",
] as const
export type DeepReviewAngle = (typeof DEEP_REVIEW_ANGLES)[number]

export const CROSS_CUTTING_CHECKS = [
  "migration-safety",
  "public-api-surface",
  "constitution-compliance",
] as const
export type CrossCuttingCheck = (typeof CROSS_CUTTING_CHECKS)[number]

// ============================================================
// Result schema
// ============================================================

export const deepReviewCoordinatorResultSchema = z.object({
  status: z.literal("DONE"),
  areas: z
    .array(
      z.object({
        id: z.string(),
        description: z.string(),
        touchedFiles: z.array(z.string()),
      }),
    )
    .describe(
      "Distinct functional areas in the cumulative diff. Empty list is allowed (only cross-cutting reviewers will run).",
    ),
  crossCuttingChecks: z
    .array(z.enum(CROSS_CUTTING_CHECKS))
    .describe(
      "Subset of predefined cross-cutting checks that are relevant given the diff.",
    ),
})
export type DeepReviewCoordinatorResult = z.infer<
  typeof deepReviewCoordinatorResultSchema
>

// ============================================================
// Prompt builder
// ============================================================

export function buildDeepReviewCoordinatorPrompt(args: {
  ticketLabel: string
  baseCommitSha: string
  pass: number
  seq: number
}): string {
  const { ticketLabel, baseCommitSha, pass, seq } = args

  return `You are the **Step 9 Feature Area Coordinator** for ticket ${ticketLabel} (deep-review pass ${pass}).

# What you read
- Cumulative diff since commit \`${baseCommitSha}\` (the diff anchor — pipeline-start HEAD). Use \`git diff ${baseCommitSha}..HEAD\` against your local sandboxed clone. If the SHA is not reachable (the sandbox may be a shallow clone), first run \`git fetch --depth=100 origin ${baseCommitSha}\`; if that still fails, deepen further with \`--depth=500\` or use \`git fetch --unshallow\`.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.tasks.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).

# Behavior
1. Identify distinct functional **areas** in the diff (e.g. \`checkout-flow\`, \`user-profile\`, \`notifications-pipeline\`). For each, give an \`id\` (kebab-case, used as the area filename slug), a one-line \`description\`, and the list of \`touchedFiles\` (relative paths).
2. Identify which **cross-cutting checks** are relevant given the diff. Available checks: ${CROSS_CUTTING_CHECKS.map((c) => `\`${c}\``).join(", ")}. Include only the ones that actually have work to evaluate (e.g., include \`migration-safety\` only if migrations were touched). \`constitution-compliance\` runs unless the diff is trivially empty.
3. Return JSON conforming to the output schema. Do NOT write any files this step — the orchestrator routes the per-area / per-check reviewers based on your return.

# Notes
- Empty \`areas\` is allowed; in that case only cross-cutting reviewers will run.
- Choose area boundaries so each (angle × area) reviewer can read a focused subset of the diff without overlap. If two areas share a file, that's OK — note it in the description.

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-9-coordinator-pass-${pass}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runDeepReviewCoordinator(args: {
  ctx: AgentRunContext
  pass: number
  baseCommitSha: string
}): Promise<RunAgentWithHookResult<DeepReviewCoordinatorResult>> {
  "use workflow"
  const { ctx, pass, baseCommitSha } = args
  return runAgentWithHook<DeepReviewCoordinatorResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 9 Coordinator (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildDeepReviewCoordinatorPrompt({
      ticketLabel: ctx.ticketLabel,
      baseCommitSha,
      pass,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(deepReviewCoordinatorResultSchema),
  })
}
