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

export const uiReviewerResultSchema = z.object({
  status: z.literal("DONE"),
  verdict: z.enum(["pass", "fail"]),
  mechanicalChecks: z.record(z.string(), z.enum(["pass", "fail", "skip"])),
  findingsPath: z.string(),
})
export type UiReviewerResult = z.infer<typeof uiReviewerResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildUiReviewerPrompt(args: {
  ticketLabel: string
  iteration: number
  seq: number
}): string {
  const { ticketLabel, iteration, seq } = args
  const findingsPath = FILES.protoUiReviewFindings.path(ticketLabel, iteration)

  return `You are the **Step 3 UI Reviewer** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# What you review
- \`${FILES.uiDesign.path(ticketLabel)}\`
- Component source (\`src/components/\`, \`packages/ui/\`, imports from \`ui-design.md\`).
- **Storybook deploy.** Read the URL from the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\`, rewrite \`localhost:11000\` → \`local-deploy:11000\` (see host-rewrite note), drive it via chrome-devtools MCP. Do NOT start a local dev server. Missing/empty URL → BLOCKER finding (Planning failed to publish).

# Mechanical checks (any failure auto-fails the review)
| Check name | What it asserts |
|---|---|
| anti-patterns | No gradient text via \`background-clip\`, no nested cards, no system-default fonts, no glassmorphism, etc. |
| contrast | Apply the WCAG threshold matching the element type — the most common false-positive in this role. Body text (≤18pt regular / ≤14pt bold): ≥ 4.5:1. Large text (>18pt or >14pt bold): ≥ 3:1. **Non-text — icons, glyphs, focus rings, UI affordances, graphical objects, button borders — uses WCAG 2.5.5: ≥ 3:1, NOT 4.5:1.** If it carries a glyph / vector / shape, it's non-text. Measure on **active states only** (\`default\`, \`hover\`, \`focus\`, \`active\`, or any design-declared state the user reads or interacts with); skip inactive states (\`disabled\`, \`loading\`, \`error\`, \`empty\`) — sub-threshold there is by design. Measure on the **final settled frame** after entrance / hover / focus animations complete; mid-animation troughs are not defects. |
| touch-target | All interactive elements ≥ 44×44 pt. Measure on every interactive surface in every story (composition stories have sibling buttons that escape sampling). **Severity:** before classifying a sub-44 as BLOCKER, compare to same-family neighbors (other icon-only buttons in the same TopNav / toolbar, other compact size variants of the same primitive). Matches the family → **WARNING** (design-system convention). Smaller than the family, or introduces a sub-44 where the family was ≥44 → **BLOCKER** (regression). Record the comparison measurement. |
| token-purity | No hex / rgb literals outside the token file; no token-to-token references in primitives |
| state-coverage | One story export per state declared in \`ui-design.md\` § States. For each entry, confirm a matching \`export const <Name>: Story = ...\` exists AND its rendered output is visually distinct from sibling state stories (two stories with identical args = coverage defect). |
| cognitive-load | Miller's Law: ≤ 4 items per group, ≤ 5 nav items, ≤ 3 pricing tiers |

Exhaustiveness is mandatory — state-coverage and touch-target visit every declared state; contrast visits every active state (inactive skipped, not sampled); Lighthouse runs once per state worth measuring.

**Batched per-state investigation.** Chrome sub-agents are capped at 2 concurrent (per the discipline below) — spawning one per state would OOM the worker. Default: **one sub-agent** walks all states sequentially in a single chrome session (navigate the iframe story-to-story; no \`isolatedContext\` per state). Per state, it captures screenshot + a11y snapshot, measures \`getBoundingClientRect\` on every interactive element, runs Lighthouse a11y. For contrast on active states only, it waits for animations to settle (\`Element.getAnimations()\` empty / transitions ended) then measures the settled frame, tagging each measurement \`text\` vs \`non-text\` with the matching WCAG threshold. For touch-target, it also measures 1–2 same-family neighbors so YOU can apply the convention-vs-regression calibration. Return structure: array, one entry per state with \`stateName\`, contrast measurements, per-element touch-target measurements with neighbor comparisons, Lighthouse score, defects with screenshot paths. YOU consolidate into \`mechanicalChecks\` and qualitative findings.

You MAY split into 2 sub-agents along a clear independence axis (e.g., in-isolation stories vs composition stories like \`InOrderDetailsTopNav\`) — that's the hard cap.

Non-per-state checks (anti-patterns, token-purity, cognitive-load) stay in your main session via file reads + grep.

Return per-check status in \`mechanicalChecks\` (\`pass\` / \`fail\` / \`skip\`).

# LLM critique track (isolated from detector results)
Nielsen-style heuristics walkthrough on screenshots, score each 0–4. Keep isolated from mechanical-check results until final synthesis. Same chrome-devtools Storybook session.

# Optional
Persona walkthroughs (5 fixed archetypes) via chrome-devtools MCP.

# Output
Write findings to \`${findingsPath}\` using the schema below. Return JSON with \`verdict\`, \`mechanicalChecks\`, \`findingsPath\`.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

(Router at step 4 decides routing. No oscillation check; commit findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${MECHANICAL_DEFINITION_OF_DONE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-3-ui-reviewer" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runUiReviewerAgent(args: {
  ctx: AgentRunContext
  iteration: number
}): Promise<RunAgentWithHookResult<UiReviewerResult>> {
  "use workflow"

  const { ctx, iteration } = args
  return runAgentWithHook<UiReviewerResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 3 UI Reviewer (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildUiReviewerPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(uiReviewerResultSchema),
  })
}
