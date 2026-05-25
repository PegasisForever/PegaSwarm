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

  return `You are the **Step 5 UI Reviewer** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# What you review
Read ONLY the primary artifacts:
- \`${FILES.uiDesign.path(ticketLabel)}\`
- Component source files (locate via the project's typical conventions — \`src/components/\`, \`packages/ui/\`, etc. — and from imports referenced in \`ui-design.md\`)
- **Storybook (long-living deploy).** The Planning agent at step 1 published a static Storybook bundle via the local-deploy MCP and recorded the URL in the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\`. Read that URL, **rewrite \`localhost:11000\` → \`local-deploy:11000\` before navigating** (see the host-rewrite note below), then drive it via the chrome-devtools MCP. Do NOT start a local Storybook dev server — the deployed URL is what you review against. If the URL section is missing or empty, treat that as a missing prerequisite: return a BLOCKER finding indicating the Planning agent failed to publish.

# Mechanical checks (any failure auto-fails the review)
| Check name | What it asserts |
|---|---|
| anti-patterns | No gradient text via \`background-clip\`, no nested cards, no system-default fonts, no glassmorphism, etc. |
| contrast | ≥ 4.5:1 contrast on body text. **Measure on the active states only** — \`default\`, \`hover\`, \`focus\`, and \`active\` (any state the user is actually engaging with). **Do NOT enforce contrast on inactive states** (\`disabled\`, \`loading\`, \`error\`, \`empty\`, or anything semantically similar): these surfaces are intentionally muted, transient, or non-textual and a sub-4.5:1 ratio there is by design, not a defect. If \`ui-design.md\` declares a state name you can't cleanly bucket as active vs inactive, fall back to the WCAG spirit: enforce on states the user reads or interacts with, skip on states that indicate "not available right now". **Measure on the FINAL settled state only** — wait for any entrance / hover / focus animation or transition to complete before sampling. Mid-animation frames (e.g. opacity / color tweens, keyframe pulses) are NOT defects, even if their trough dips below 4.5:1. Within the audited states, do not sample. |
| touch-target | All interactive elements ≥ 44×44 pt. **Measure on every interactive surface in every story**, not just the headline component (composition stories often have sibling buttons that escape a sampled audit). |
| token-purity | No hex / rgb literals outside the token file; no token-to-token references in primitives |
| state-coverage | One story export per state declared in \`ui-design.md\` § States. Walk the declaration list; for each entry, confirm a matching \`export const <Name>: Story = ...\` exists AND that its rendered output is visually distinct from sibling state stories (two stories rendering identical args is a coverage defect even if both export names appear). |
| cognitive-load | Miller's Law: ≤ 4 items per group, ≤ 5 nav items, ≤ 3 pricing tiers |

**Exhaustiveness is mandatory, not optional.** The most common failure mode in this role is auditing a sample of states and missing a regression in an unaudited one. State-coverage and touch-target visit every declared state. Contrast visits every **active** state per the rule above (inactive states are skipped, not "sampled"). If a check needs Lighthouse, run Lighthouse once per state worth measuring, not once per Storybook deploy.

**Parallel per-state investigation.** Apply the parallel investigation discipline (below) with each state declared in \`ui-design.md\` § States as one "item". Spawn one sub-agent per state. Each sub-agent opens the story for its state in its own browser context (chrome-devtools MCP supports an \`isolatedContext\` parameter; use it so sub-agents don't share a page / cookie jar), captures a screenshot + a11y snapshot, measures \`getBoundingClientRect\` on every interactive element for touch-target sizing, and runs a Lighthouse accessibility audit. **For contrast: only if the state is active** (\`default\` / \`hover\` / \`focus\` / \`active\`, or a design-declared state the user reads or interacts with), wait for any entrance / hover / focus animation to settle (e.g. \`Element.getAnimations()\` reports zero running, or all CSS transitions have ended), then measure contrast on the settled rendering only. For inactive states (\`disabled\` / \`loading\` / \`error\` / \`empty\` etc.) skip contrast entirely. The sub-agent returns: \`stateName\`, contrast measurements (when applicable, settled-state only), per-element touch-target measurements, Lighthouse a11y score, and any defects it spotted with screenshot path evidence. YOU consolidate the per-state verdicts into the final \`mechanicalChecks\` map and the qualitative findings — a single failing state on any mandatory check (contrast on active settled states, touch-target, state-coverage) is a BLOCKER per the verdict rule below.

The non-per-state mechanical checks (anti-patterns, token-purity over the source tree, cognitive-load review of the whole UI) stay in your main session — they don't fan out per state.

**Tools.**
- Static-analysis checks (token purity, anti-pattern source scan, state-story presence) use file reads + grep over the component source.
- Runtime checks against the running Storybook drive the browser via the chrome-devtools MCP: snapshot each state, evaluate computed styles for contrast and bounding rects for touch targets, run Lighthouse (accessibility category) for an independent contrast / a11y pass, and use viewport emulation to cover multiple viewports.

Return the per-check status in \`mechanicalChecks\` (every entry must be \`pass\`, \`fail\`, or \`skip\`).

# LLM critique track (isolated from detector results)
Run a Nielsen-style heuristics walkthrough on screenshots. Score each heuristic 0–4. Keep this track isolated from the mechanical-check results until final synthesis inside this agentRun. Drive it via the chrome-devtools MCP — capture screenshots/snapshots over the same Storybook session.

# Optional
Persona walkthroughs (5 fixed archetypes) as scripted browser sessions driven through the chrome-devtools MCP.

# Output
Write findings to \`${findingsPath}\` using the schema below. Return JSON with \`verdict\`, \`mechanicalChecks\`, \`findingsPath\`.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

(The Router at step 6 — not you — decides routing. No oscillation check; commit findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${MECHANICAL_DEFINITION_OF_DONE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-5-ui-reviewer" })}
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
    name: `Step 5 UI Reviewer (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildUiReviewerPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(uiReviewerResultSchema),
  })
}
