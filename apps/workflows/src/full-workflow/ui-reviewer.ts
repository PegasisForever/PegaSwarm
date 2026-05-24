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
  PURE_REVIEWER_DISCIPLINE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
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
- **Storybook (long-living deploy).** The UI Design agent at step 2 published a static Storybook bundle via \`local-deploy_upload_website\` and recorded the URL in the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\`. Read that URL, **rewrite \`localhost:11000\` → \`local-deploy:11000\` before navigating** (see the host-rewrite note below), then drive it via \`chrome-devtools_navigate_page\`. Do NOT start a local Storybook dev server — the deployed URL is what you review against. If the URL section is missing or empty, treat that as a missing prerequisite: return a BLOCKER finding indicating the UI Design agent failed to publish.

# Mechanical checks (any failure auto-fails the review)
| Check name | What it asserts |
|---|---|
| anti-patterns | No gradient text via \`background-clip\`, no nested cards, no system-default fonts, no glassmorphism, etc. |
| contrast | ≥ 4.5:1 contrast on body text |
| touch-target | All interactive elements ≥ 44×44 pt |
| token-purity | No hex / rgb literals outside the token file; no token-to-token references in primitives |
| state-coverage | All required state stories present (\`default\`, \`hover\`, \`focus\`, \`active\`, \`disabled\`, \`loading\`, \`error\`, \`empty\`) |
| cognitive-load | Miller's Law: ≤ 4 items per group, ≤ 5 nav items, ≤ 3 pricing tiers |

**Tools.**
- Static-analysis checks (token purity, anti-pattern source scan, state-story presence) use file reads + grep over the component source.
- Runtime checks against the running Storybook drive the browser via \`chrome-devtools_*\`: \`navigate_page\` + \`take_screenshot\` / \`take_snapshot\` to capture each state, \`evaluate_script\` for measurements (computed styles for contrast, \`getBoundingClientRect\` for touch targets), \`lighthouse_audit\` (accessibility category) for an independent contrast / a11y pass, \`resize_page\` + \`emulate\` to cover viewports.

Return the per-check status in \`mechanicalChecks\` (every entry must be \`pass\`, \`fail\`, or \`skip\`).

# LLM critique track (isolated from detector results)
Run a Nielsen-style heuristics walkthrough on screenshots. Score each heuristic 0–4. Keep this track isolated from the mechanical-check results until final synthesis inside this agentRun. Drive it from \`chrome-devtools_take_screenshot\` / \`take_snapshot\` over the same Storybook session.

# Optional
Persona walkthroughs (5 fixed archetypes) as scripted browser sessions using \`chrome-devtools_click\`, \`fill\`, \`fill_form\`, \`type_text\`, \`press_key\`, \`hover\`, \`wait_for\`.

# Output
Write findings to \`${findingsPath}\` using the schema below. Return JSON with \`verdict\`, \`mechanicalChecks\`, \`findingsPath\`.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

(The Router at step 6 — not you — decides routing. No oscillation check; commit findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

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
