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
- **Storybook deploy.** Read the URL from the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\`, rewrite \`localhost:11000\` → \`local-deploy:11000\` (see host-rewrite note), drive it via chrome-devtools MCP. Do NOT start a local dev server. Missing/empty URL → BLOCKER finding (Planning failed to publish). If the Storybook URL is missing or unreachable, return \`{ status: 'BLOCKED', reason: 'missing-storybook-url', details: '<one-line>' }\` instead of a \`DONE\` verdict.

# Mechanical checks (any failure auto-fails the review)
| Check name | What it asserts |
|---|---|
| anti-patterns | No gradient text via \`background-clip\`, no nested cards, no system-default fonts, no glassmorphism, etc. |
| contrast | Apply the WCAG threshold matching the element type — the most common false-positive in this role. Body text (≤18pt regular / ≤14pt bold): ≥ 4.5:1. Large text (>18pt or >14pt bold): ≥ 3:1. **Non-text — icons, glyphs, focus rings, UI affordances, graphical objects, button borders — uses WCAG 2.5.5: ≥ 3:1, NOT 4.5:1.** If it carries a glyph / vector / shape, it's non-text. Measure on **active states only** (\`default\`, \`hover\`, \`focus\`, \`active\`, or any design-declared state the user reads or interacts with); skip inactive states (\`disabled\`, \`loading\`, \`error\`, \`empty\`) — sub-threshold there is by design. Measure on the **final settled frame** after entrance / hover / focus animations complete; mid-animation troughs are not defects. If \`Element.getAnimations()\` never empties (indefinite loop like a spinner), sample the frame at +500ms after first paint and treat that as settled. |
| touch-target | All interactive elements ≥ 44×44 pt. Measure on every interactive surface in every story (composition stories have sibling buttons that escape sampling). **Severity:** before classifying a sub-44 as BLOCKER, compare to same-family neighbors (other icon-only buttons in the same TopNav / toolbar, other compact size variants of the same primitive). **Family = same component primitive AND same parent container in the rendered DOM.** Matches the family → **WARNING** (design-system convention). Smaller than the family, or introduces a sub-44 where the family was ≥44 → **BLOCKER** (regression). Record the comparison measurement. |
| token-purity | No hex / rgb literals outside the token file; no token-to-token references in primitives |
| state-coverage | One story export per state declared in \`ui-design.md\` § States. For each entry, confirm a matching \`export const <Name>: Story = ...\` exists AND its rendered output is visually distinct from sibling state stories (two stories with identical args = coverage defect). |
| cognitive-load | Miller's Law: ≤ 4 items per group, ≤ 5 nav items, ≤ 3 pricing tiers |

Exhaustiveness is mandatory — state-coverage and touch-target visit every declared state; contrast visits every active state (inactive skipped, not sampled); Lighthouse runs once per state worth measuring.

**Batched per-state investigation.** Chrome sub-agents are capped at **at most 2 concurrent sub-agents at any time** (across the whole run, not per phase) — spawning one per state would OOM the worker. Default: **one sub-agent** walks all states sequentially in a single chrome session (navigate the iframe story-to-story; no \`isolatedContext\` per state). Per state, it captures screenshot + a11y snapshot, measures \`getBoundingClientRect\` on every interactive element, runs Lighthouse a11y. For contrast on active states only, it waits for animations to settle (\`Element.getAnimations()\` empty / transitions ended) then measures the settled frame, tagging each measurement \`text\` vs \`non-text\` with the matching WCAG threshold. For touch-target, it also measures 1–2 same-family neighbors so YOU can apply the convention-vs-regression calibration. Return structure: array, one entry per state with \`stateName\`, contrast measurements, per-element touch-target measurements with neighbor comparisons, Lighthouse score, defects with screenshot paths. YOU consolidate into \`mechanicalChecks\` and qualitative findings.

You MAY split into 2 sub-agents along a clear independence axis (e.g., in-isolation stories vs composition stories like \`InOrderDetailsTopNav\`) — that's the hard cap (at most 2 concurrent sub-agents at any time, across the whole run).

The independence rule binds sub-agents too: don't pass them paths under \`findings/\` from prior iterations.

Non-per-state checks (anti-patterns, token-purity, cognitive-load) stay in your main session via file reads + grep.

Return per-check status in \`mechanicalChecks\` (\`pass\` / \`fail\` / \`skip\`). Use \`skip\` only when the check is structurally inapplicable (e.g., touch-target check on a backend-only diff). Otherwise \`pass\` or \`fail\`.

# LLM critique track (isolated from detector results)
Nielsen-style heuristics walkthrough on screenshots, score each 0–4. Keep isolated from mechanical-check results until final synthesis. Same chrome-devtools Storybook session.

# Optional
Persona walkthroughs (5 fixed archetypes) via chrome-devtools MCP.

# Output
Write findings to \`${findingsPath}\` using the schema below. Return JSON with \`verdict\`, \`mechanicalChecks\`, \`findingsPath\`.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

This prompt uses \`pass | fail\` only — the other values in the frontmatter enum (\`proceed\`, \`loop-back\`, \`continue-with-fix\`) apply to router prompts.

**Severity-tier override (prototype loop):** BLOCKER forces \`loop-back\` with \`jumpTo: planning\` only — ignore the \`task-creation\` option from the shared severity-tier table.

**Finding-file schema override (prototype loop):** replace the \`SHOULD-FIX\` example in the schema below with a \`WARNING\` example — SHOULD-FIX is deep-review-only. In the "annotated drop / downgrade" example, treat \`F-001\` as the real ID and read the line as \`F-001 [WARNING → should be DROP-candidate]\` (ignore the literal \`F-XXX\` placeholder and the literal word "DROP" as a tier — it is a router-side disposition, not a severity).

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
