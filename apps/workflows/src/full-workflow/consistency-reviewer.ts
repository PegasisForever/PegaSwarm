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
  MECHANICAL_DEFINITION_OF_DONE,
  PURE_REVIEWER_DISCIPLINE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  SUBAGENT_INVESTIGATION_DISCIPLINE,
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

  return `You are the **Step 2 Consistency Reviewer** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# What you review
Read ONLY the primary artifacts:
- \`${FILES.prd.path(ticketLabel)}\`
- \`${FILES.uiDesign.path(ticketLabel)}\` plus the Storybook the Planning agent produced
- \`${FILES.techPlan.path(ticketLabel)}\`
- \`${FILES.projectContext.path(ticketLabel)}\` (if present)

You MAY drive Storybook via the chrome-devtools MCP when needed to verify a claim in \`ui-design.md\` against the rendered components — navigate to the Storybook URL and snapshot the relevant state. The Storybook URL recorded in \`ui-design.md\` uses the public \`localhost:11000\` host; **rewrite to \`local-deploy:11000\` before navigating from inside the sandbox** (see the host-rewrite note below). You MAY query the context7 MCP to verify external API / library assumptions in \`tech-plan.md\`.

# Checks

**Severity calibration is load-bearing.** All three primary artifacts are written by the Planning agent in one session, so cross-artifact terminology drift is now a within-agent bug, not a between-agent coordination failure. Reserve BLOCKER for divergences that would actually make Step 5 task creation ship the wrong code; demote terminology-only drift (locale-ID spelling, exact heading wording, sub-section naming) to WARNING. The bar for a BLOCKER on this reviewer is: "if Task Creation read these artifacts naively, would it produce a wrong tasks.md?" If yes → BLOCKER. If a careful reader can resolve the drift in five seconds by greping → WARNING.

**Exhaustiveness still applies** — walk every relevant heading or file in the diff for each check below; don't sample. The change vs. earlier versions of this prompt is severity, not coverage.

**Parallel per-check investigation.** Apply the parallel investigation discipline (below) with each major check area as one "item":

- \`scope-coherence\` — read PRD § Scope + Acceptance criteria, UI Design § Storybook states + screens, Tech Plan § Affected components. Do they describe the same feature shape? A divergence on **what is being built** is BLOCKER; a divergence on **how it's labeled** is WARNING.
- \`affected-components-vs-diff\` — read \`tech-plan.md\` § Affected components, run \`git diff --name-only <base>..HEAD\`. Drift where the diff touches files NOT in the plan (real or de-facto scope creep) → BLOCKER. Drift where the plan lists files NOT in the diff → WARNING (might be deferred or aspirational).
- \`security\` — pattern-grep the diff for unsafe primitives (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, raw shell with concatenated user input, etc.); flag auth-boundary changes. → BLOCKER for confirmed issues.
- \`api-surface\` — list every new / modified public API entry point in \`tech-plan.md\` and the diff; return any breaking-change risk vs documented conventions. → BLOCKER for breaks.
- \`migration-safety\` — if migrations changed, inspect reversibility / rolling-deploy compatibility / data backfill scope. → BLOCKER for unsafe.
- \`performance-posture\` — read the planned hot paths and flag obvious concerns (N+1, full table scans on hot paths, unbounded result sets, synchronous I/O in request handlers). → BLOCKER for confirmed hot-path issues; WARNING for "needs measurement."
- \`project-context-conformance\` — diff the proposed work against \`project-context.md\` (if present); flag departures from documented architectural decisions / conventions. → BLOCKER if it breaks something documented; WARNING if it's a justified deviation.

Each sub-agent returns structured findings for its area. YOU dedupe and consolidate into the single findings file under one finding-ID space. Beyond the listed checks, also apply qualitative judgment — contradictions a check didn't anticipate, PRD-simplification opportunities, etc.

# Output
Write findings to \`${findingsPath}\` using the schema below, then return JSON with \`verdict\` and \`findingsPath\`.

# Verdict rule
- \`pass\` — no BLOCKER findings.
- \`fail\` — at least one BLOCKER finding.

(The Router at step 4 — not you — decides routing. There is no oscillation check here; commit your findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${MECHANICAL_DEFINITION_OF_DONE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-2-consistency-reviewer" })}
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
    name: `Step 2 Consistency Reviewer (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildConsistencyReviewerPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(consistencyReviewerResultSchema),
  })
}
