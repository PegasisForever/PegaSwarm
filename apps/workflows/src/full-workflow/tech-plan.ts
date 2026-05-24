import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import { FILES } from "./artifacts.ts"
import type { AgentRunContext } from "./context.ts"
import {
  agentExecutionLogRules,
  DECISION_THRESHOLD,
  FILE_LIFECYCLE_NOTE,
  MECHANICAL_DEFINITION_OF_DONE,
  OPEN_QUESTIONS_SOURCE_AGENT_RULES,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Open-questions aggregate state
//
// Returned by the Tech Plan agent so the orchestrator can run the
// post-step-3 deterministic check on `open-questions.md` without doing
// its own git read. Discriminated union mirrors the spec's three cases:
//   - has-open          → Router Mode A
//   - needs-incorporation → loop back to earliest source step
//   - all-terminal      → run steps 4 + 5
// ============================================================

export const openQuestionsStateSchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("has-open") }),
  z.object({
    verdict: z.literal("needs-incorporation"),
    earliestSourceStep: z.enum(["prd", "ui-design", "tech-plan"]),
  }),
  z.object({ verdict: z.literal("all-terminal") }),
])
export type OpenQuestionsState = z.infer<typeof openQuestionsStateSchema>

// ============================================================
// Result schema
// ============================================================

export const techPlanAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    summary: z.string(),
    openQuestionsState: openQuestionsStateSchema,
  }),
  z.object({
    status: z.literal("NO_OP"),
    openQuestionsState: openQuestionsStateSchema,
  }),
])
export type TechPlanAgentResult = z.infer<typeof techPlanAgentResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildTechPlanAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  loopBackReason: string | null
  seq: number
}): string {
  const { ticketLabel, iteration, loopBackReason, seq } = args
  const openQuestionsPath = FILES.openQuestions.path(ticketLabel)

  const initialContext = loopBackReason
    ? `Re-entry after loop-back. Reason: ${loopBackReason}\nYour primary job on this re-run is the incorporation duty.`
    : "Initial run for this prototype iteration."

  return `You are the **Step 3 Tech Plan agent** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# Context
${initialContext}

# Your task
1. Read \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, every component file touched in step 2, and \`${openQuestionsPath}\`.
2. Write / update \`${FILES.techPlan.path(ticketLabel)}\` using the template below. Return \`NO_OP\` only if no edits are needed AND no incorporation work is pending for you.
3. You MAY query the context7 MCP for library APIs, integration patterns, and version-specific behavior referenced in the plan.
4. Run incorporation duty (below) for any of your own answered questions.
5. git commit and push.
6. **Aggregate open-questions state** (mandatory). After all edits, read \`${openQuestionsPath}\` and return the aggregate state in \`openQuestionsState\`:
   - \`{ verdict: "has-open" }\` if ANY entry has \`status: open\`.
   - \`{ verdict: "needs-incorporation", earliestSourceStep: "<prd|ui-design|tech-plan>" }\` if (a) no entries are \`open\` AND (b) at least one entry has \`status: answered\` or \`status: resolved-from-codebase\`. Set \`earliestSourceStep\` to the step that owns the earliest such entry.
   - \`{ verdict: "all-terminal" }\` if every entry is in a terminal state (\`incorporated\`, \`superseded\`, \`withdrawn\`, \`duplicate\`).
   The orchestrator uses this to decide whether to skip steps 4 + 5, loop back to an earlier source step for incorporation, or proceed.

# Technical plan template

\`\`\`markdown
${FILES.techPlan.template.trimEnd()}
\`\`\`

${DECISION_THRESHOLD}

${OPEN_QUESTIONS_SOURCE_AGENT_RULES}

${MECHANICAL_DEFINITION_OF_DONE}

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-3-tech-plan" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runTechPlanAgent(args: {
  ctx: AgentRunContext
  iteration: number
  loopBackReason: string | null
}): Promise<RunAgentWithHookResult<TechPlanAgentResult>> {
  "use workflow"

  const { ctx, iteration, loopBackReason } = args
  return runAgentWithHook<TechPlanAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 3 Tech Plan (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildTechPlanAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      loopBackReason,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(techPlanAgentResultSchema),
  })
}
