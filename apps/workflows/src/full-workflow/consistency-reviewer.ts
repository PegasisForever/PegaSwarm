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
Primary artifacts only:
- \`${FILES.prd.path(ticketLabel)}\`
- \`${FILES.uiDesign.path(ticketLabel)}\` plus the Storybook the Planning agent produced
- \`${FILES.techPlan.path(ticketLabel)}\`
- \`${FILES.projectContext.path(ticketLabel)}\` (if present)

You MAY drive Storybook via chrome-devtools MCP to verify \`ui-design.md\` claims against rendered components, and query context7 MCP to verify external API / library assumptions in \`tech-plan.md\`.

# Checks

All checks use the same \`<base>..HEAD\` diff defined in \`affected-components-vs-diff\`.

If any artifact the check depends on is absent (e.g., no migrations in the diff for migration-safety), set that check to \`skip\` with a one-line justification.

**Severity bar.** BLOCKER = "if Task Creation read these artifacts naively, would it produce a wrong tasks.md?" Terminology-only drift (locale-ID spelling, heading wording, sub-section names) → WARNING. All three primary artifacts come from the same Planning-agent session, so cross-artifact drift is a within-agent bug, not coordination failure.

Walk every relevant heading / file for each check — don't sample. Apply the parallel investigation discipline with each check as one "item":

- \`scope-coherence\` — PRD § Scope + Acceptance criteria, UI Design § Storybook states + screens, Tech Plan § Affected components. Same feature shape? Divergence on **what is being built** → BLOCKER; on **how it's labeled** → WARNING.
- \`affected-components-vs-diff\` — \`tech-plan.md\` § Affected components vs. \`git diff --name-only <base>..HEAD\`. Diff touches files NOT in the plan → BLOCKER (scope creep). Plan lists files NOT in the diff → WARNING (may be deferred).
- \`security\` — grep the diff for unsafe primitives (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, raw shell with concatenated user input); flag auth-boundary changes. Confirmed → BLOCKER.
- \`api-surface\` — every new / modified public API entry point in \`tech-plan.md\` and the diff; breaking-change risk vs. documented conventions → BLOCKER.
- \`migration-safety\` — if migrations changed: reversibility, rolling-deploy compatibility, backfill scope. Unsafe → BLOCKER.
- \`performance-posture\` — planned hot paths for N+1, full table scans, unbounded result sets, synchronous I/O in request handlers. Confirmed hot-path issue → BLOCKER; "needs measurement" → WARNING.
- \`project-context-conformance\` — proposed work vs. \`project-context.md\` (if present). Breaks something documented → BLOCKER; justified deviation → WARNING.

Sub-agents return structured findings per area; you dedupe and consolidate into one finding-ID space. When two sub-agents flag the same defect: max-severity wins, evidence is unioned. Also apply qualitative judgment for issues no check anticipated (contradictions, PRD-simplification opportunities).

The independence rule binds sub-agents too: don't pass them paths under \`findings/\` from prior iterations.

# Output
Write findings to \`${findingsPath}\` using the schema below, then return JSON with \`verdict\` and \`findingsPath\`.

# Verdict
- \`pass\` — no BLOCKER findings.
- \`fail\` — at least one BLOCKER finding.

This prompt uses \`pass | fail\` only — the other values in the frontmatter enum (\`proceed\`, \`loop-back\`, \`continue-with-fix\`) apply to router prompts.

**Severity-tier override (prototype loop):** BLOCKER forces \`loop-back\` with \`jumpTo: planning\` only — ignore the \`task-creation\` option from the shared severity-tier table.

**Finding-file schema override (prototype loop):** replace the \`SHOULD-FIX\` example in the schema below with a \`WARNING\` example — SHOULD-FIX is deep-review-only. In the "annotated drop / downgrade" example, treat \`F-001\` as the real ID and read the line as \`F-001 [WARNING → should be DROP-candidate]\` (ignore the literal \`F-XXX\` placeholder and the literal word "DROP" as a tier — it is a router-side disposition, not a severity).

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
