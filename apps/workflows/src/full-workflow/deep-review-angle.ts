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
import type { DeepReviewAngle } from "./deep-review-coordinator.ts"

// ============================================================
// Result schema
// ============================================================

export const deepReviewAngleResultSchema = z.object({
  status: z.literal("DONE"),
  verdict: z.enum(["pass", "fail"]),
  mechanicalChecks: z.record(z.string(), z.enum(["pass", "fail", "skip"])),
  findingsPath: z.string(),
})
export type DeepReviewAngleResult = z.infer<typeof deepReviewAngleResultSchema>

// ============================================================
// Angle-specific mechanical-check guidance (per spec)
// ============================================================

function angleSpecificChecks(angle: DeepReviewAngle): string {
  switch (angle) {
    case "desktop-ux":
      return `Drive the UI in a **desktop viewport** via \`chrome-devtools_*\` — \`new_page\`, \`navigate_page\`, \`click\`, \`fill\`, \`fill_form\`, \`hover\`, \`press_key\`, \`type_text\`, \`wait_for\`, \`take_screenshot\`. Visual regression compares screenshots vs. base. Run \`chrome-devtools_lighthouse_audit\` (desktop preset). Keyboard navigation via \`chrome-devtools_press_key\`.
- ui-walkthrough
- visual-regression
- lighthouse-desktop
- keyboard-nav`
    case "mobile-ux":
      return `Same UI traversal in a **mobile viewport** via \`chrome-devtools_emulate\` / \`resize_page\` + the same interaction tools as desktop. Touch-target sizing measured through \`chrome-devtools_evaluate_script\` + \`take_snapshot\`. Responsive breakpoints validated by alternating \`resize_page\` + \`take_screenshot\`.
- ui-walkthrough-mobile
- touch-target-sizing
- responsive-breakpoints`
    case "accessibility":
      return `\`chrome-devtools_lighthouse_audit\` (accessibility category) for axe-core / a11y scan and contrast audit. \`chrome-devtools_take_snapshot\` for semantic-HTML / landmark / ARIA inspection over the rendered tree.
- lighthouse-a11y
- semantic-html
- contrast`
    case "security":
      return `\`npm audit\` / \`cargo audit\` via shell. Full-branch secrets scan via shell tooling (e.g., \`gitleaks\`). Pattern grep over the diff (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, …). No external integrations beyond shell.
- dep-audit
- secrets-scan
- dangerous-patterns
- auth-boundary`
    case "performance":
      return `\`chrome-devtools_lighthouse_audit\` (performance category). Bundle size diff via shell. User-flow timing via \`chrome-devtools_performance_start_trace\` / \`performance_stop_trace\` / \`performance_analyze_insight\`, with \`chrome-devtools_list_network_requests\` / \`get_network_request\` and \`list_console_messages\` / \`get_console_message\` for supporting evidence; \`chrome-devtools_take_memory_snapshot\` when heap behavior is in question.
- lighthouse-perf
- bundle-size
- user-flow-timing
- memory-snapshot`
    case "correctness":
      return `E2E / integration tests via shell. API contract tests vs. tech-plan spec via shell. When contract tests exercise an HTTP surface in-browser, may drive \`chrome-devtools_*\` (\`navigate_page\`, \`evaluate_script\`, \`list_network_requests\`, \`handle_dialog\`).
- e2e-tests
- api-contract
- edge-cases`
  }
}

// ============================================================
// Prompt builder
// ============================================================

export function buildDeepReviewAnglePrompt(args: {
  ticketLabel: string
  pass: number
  angle: DeepReviewAngle
  area: string
  baseCommitSha: string
  seq: number
}): string {
  const { ticketLabel, pass, angle, area, baseCommitSha, seq } = args
  const findingsPath = FILES.deepReviewFindings.path(ticketLabel, pass, angle, area)

  return `You are a **Step 9 Deep Review agent** for ticket ${ticketLabel} (deep-review pass ${pass}).

Angle: **${angle}**
Feature area: **${area}**

# What you read
- Cumulative diff since commit \`${baseCommitSha}\` (pipeline-start HEAD), scoped to files relevant to the \`${area}\` area. Use \`git diff ${baseCommitSha}..HEAD -- <files>\`. If the SHA is not reachable (shallow clone), run \`git fetch --depth=100 origin ${baseCommitSha}\` first; deepen further if needed.
- The Step 9 coordinator's report at \`docs/${ticketLabel}/findings/deep-review/pass-${String(pass).padStart(3, "0")}/\` lists the \`touchedFiles\` for the \`${area}\` area — use that list to scope your diff.
- Planning artifacts (\`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`).

# Angle-specific mechanical checks
${angleSpecificChecks(angle)}

Capture per-check status (\`pass\` / \`fail\` / \`skip\`) in your JSON return under \`mechanicalChecks\`.

# Adversarial qualitative review
Apply the adversarial rules. Findings are BLOCKER or WARNING; zero findings requires explicit justification.

# Output
- Write findings to \`${findingsPath}\` (always).
- git commit and push.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

(The Router at step 10 — not you — decides routing. No oscillation check; commit findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-9-deep-${angle}-${area}-pass-${pass}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runDeepReviewAngleAgent(args: {
  ctx: AgentRunContext
  pass: number
  angle: DeepReviewAngle
  area: string
  baseCommitSha: string
}): Promise<RunAgentWithHookResult<DeepReviewAngleResult>> {
  "use workflow"
  const { ctx, pass, angle, area, baseCommitSha } = args
  return runAgentWithHook<DeepReviewAngleResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 9 Deep ${angle}/${area} (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildDeepReviewAnglePrompt({
      ticketLabel: ctx.ticketLabel,
      pass,
      angle,
      area,
      baseCommitSha,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(deepReviewAngleResultSchema),
  })
}
