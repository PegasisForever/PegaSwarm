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

  return `You are the **Step 4 Consistency Reviewer** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# What you review
Read ONLY the primary artifacts:
- \`${FILES.prd.path(ticketLabel)}\`
- \`${FILES.uiDesign.path(ticketLabel)}\` plus the Storybook the UI Design agent produced
- \`${FILES.techPlan.path(ticketLabel)}\`
- \`${FILES.projectContext.path(ticketLabel)}\` (if present)

You MAY drive Storybook via the chrome-devtools MCP when needed to verify a claim in \`ui-design.md\` against the rendered components — navigate to the Storybook URL and snapshot the relevant state. The Storybook URL recorded in \`ui-design.md\` uses the public \`localhost:11000\` host; **rewrite to \`local-deploy:11000\` before navigating from inside the sandbox** (see the host-rewrite note below). You MAY query the context7 MCP to verify external API / library assumptions in \`tech-plan.md\`.

# Checks

**Mechanical floor — every "Cross-artifact coherence" item below MUST pass.** Don't sample; the items are short enough to verify exhaustively. A failure on any of them is a BLOCKER finding. Apply these in addition to the qualitative checks; they are the floor, not the ceiling.

Beyond the mechanical floor, also apply:
- Contradictions across PRD / UI design / tech plan that the floor doesn't catch (semantic mismatch, not just phase-tag drift).
- PRD-simplification opportunities (could simplifying the PRD also simplify UI or plan while still meeting intent?).
- **Pre-implementation architecture review** of the tech plan: Security, API surface, Migration safety, Performance posture, and compliance with the architectural decisions / conventions documented in \`project-context.md\` (if present).

**Exhaustiveness.** When you check phase tags, walk every heading. When you check the affected-components list, walk every file in the diff. Sampling is a failure mode — the only reason to sample is if a list is huge, in which case say so explicitly in the findings.

**Parallel per-check investigation.** Apply the parallel investigation discipline (below) with each major check area as one "item":

- \`phase-tag-coherence\` — walk every \`Prototype\` / \`Integration\` heading across PRD / UI Design / Tech Plan; return any mismatched or missing pairings.
- \`affected-components-vs-diff\` — read \`tech-plan.md\` § Affected components, run \`git diff --name-only <base>..HEAD\`, return drift in either direction (file in plan but not changed; file changed but not in plan; \`docs/\` and the agent's own log excepted).
- \`open-questions-incorporated\` — read \`open-questions.md\`, identify every \`answered\` / \`resolved-from-codebase\` entry, return whether each has been folded into the relevant primary artifact and transitioned to \`incorporated\`.
- \`security\` — pattern-grep the diff for unsafe primitives (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, raw shell with concatenated user input, etc.); flag auth-boundary changes.
- \`api-surface\` — list every new / modified public API entry point in \`tech-plan.md\` and the diff; return any breaking-change risk vs documented conventions.
- \`migration-safety\` — if migrations changed, inspect reversibility / rolling-deploy compatibility / data backfill scope; return clean / unsafe with evidence.
- \`performance-posture\` — read the planned hot paths and flag obvious concerns (N+1, full table scans on hot paths, unbounded result sets, synchronous I/O in request handlers).
- \`project-context-conformance\` — diff the proposed work against \`project-context.md\` (if present); flag departures from documented architectural decisions / conventions that are not justified somewhere readable.

Each sub-agent returns structured findings for its area. YOU dedupe and consolidate into the single findings file under one finding-ID space.

# Output
Write findings to \`${findingsPath}\` using the schema below, then return JSON with \`verdict\` and \`findingsPath\`.

# Verdict rule
- \`pass\` — no BLOCKER findings.
- \`fail\` — at least one BLOCKER finding.

(The Router at step 6 — not you — decides routing. There is no oscillation check here; commit your findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${MECHANICAL_DEFINITION_OF_DONE}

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
