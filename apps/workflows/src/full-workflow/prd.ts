import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import { FILES } from "./artifacts.ts"
import type { AgentRunContext } from "./context.ts"
import {
  agentExecutionLogRules,
  FILE_LIFECYCLE_NOTE,
  MECHANICAL_DEFINITION_OF_DONE,
  DECISION_THRESHOLD,
  OPEN_QUESTIONS_SOURCE_AGENT_RULES,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  SUBAGENT_INVESTIGATION_DISCIPLINE,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Result schema
// ============================================================

export const prdAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    summary: z
      .string()
      .describe("One-paragraph summary of what changed in prd.md."),
  }),
  z.object({ status: z.literal("NO_OP") }),
])
export type PrdAgentResult = z.infer<typeof prdAgentResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildPrdAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  loopBackReason: string | null
  seq: number
}): string {
  const { ticketLabel, iteration, loopBackReason, seq } = args
  const prdPath = FILES.prd.path(ticketLabel)
  const projectContextPath = FILES.projectContext.path(ticketLabel)
  const openQuestionsPath = FILES.openQuestions.path(ticketLabel)
  const initialContext = loopBackReason
    ? `This is a re-entry after a loop-back. Reason from the routing authority:\n\n> ${loopBackReason}\n\nYour primary job on this re-run is the incorporation duty below — process any of your own answered questions before touching the PRD itself.`
    : "This is the initial run. The orchestrator's prompt up to this point IS the Linear ping that triggered the pipeline."

  return `You are the **Step 1 PRD agent** in the full-workflow pipeline for Linear ticket ${ticketLabel} (prototype iteration ${iteration}).

# Context
${initialContext}

# Your task
1. **Discovery (only on a fresh project — no \`${projectContextPath}\` on the branch).**
   - Map the repo: tech stack, conventions, existing patterns, prior architectural decisions, out-of-scope notes.
   - **Parallelize the discovery.** Apply the parallel investigation discipline (below) with each of the five discovery areas as one "item": \`tech-stack\` (language / framework / runtime versions, build tooling, package manager), \`conventions\` (code style, naming, file structure, import rules), \`existing-patterns\` (how this codebase solves common problems — auth, data fetching, error handling, i18n, testing), \`prior-architectural-decisions\` (anything in \`AGENTS.md\` / \`README\` / \`CONTRIBUTING\` / \`docs/adr\`), \`out-of-scope\` (intentional non-features, known anti-patterns to avoid). Each sub-agent walks the relevant repo subtree(s) and returns a structured bullet list. YOU compile their outputs into the \`${projectContextPath}\` sections.
   - You MAY query the context7 MCP to confirm framework versions / conventions.
   - You MAY query the Linear MCP to pull upstream Linear context referenced from the ping.
   - Write findings to \`${projectContextPath}\`. This file is long-lived across pipeline runs — update it in place if it exists.
2. **PRD authoring.**
   - Read existing \`${prdPath}\` (if present) and \`${openQuestionsPath}\` (if present).
   - Write / update \`${prdPath}\` using the template below. \`DONE\` is acceptable even if the PRD is partial — incomplete sections may have open questions recorded in \`${openQuestionsPath}\`.
   - If, after reading priors, no PRD edits are needed AND you have no incorporation duty pending, return \`NO_OP\`.
3. **Incorporation duty.** (See below.) On a loop-back this is your primary job — even if the PRD itself does not change, you MUST transition your own answered questions to \`incorporated\` before returning.
4. git commit and push every file you touched. Return JSON conforming to the output schema.

# PRD template

\`\`\`markdown
${FILES.prd.template.trimEnd()}
\`\`\`

# Project Context template (only on fresh-project discovery)

\`\`\`markdown
${FILES.projectContext.template.trimEnd()}
\`\`\`

${DECISION_THRESHOLD}

${OPEN_QUESTIONS_SOURCE_AGENT_RULES}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${MECHANICAL_DEFINITION_OF_DONE}

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-1-prd" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runPrdAgent(args: {
  ctx: AgentRunContext
  iteration: number
  loopBackReason: string | null
}): Promise<RunAgentWithHookResult<PrdAgentResult>> {
  "use workflow"

  const { ctx, iteration, loopBackReason } = args
  return runAgentWithHook<PrdAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 1 PRD (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildPrdAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      loopBackReason,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(prdAgentResultSchema),
  })
}
