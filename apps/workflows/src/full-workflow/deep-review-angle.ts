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
      return `Drive the UI in a **desktop viewport** via \`chrome-devtools_*\` — \`new_page\`, \`navigate_page\`, \`click\`, \`fill\`, \`fill_form\`, \`hover\`, \`press_key\`, \`type_text\`, \`wait_for\`, \`take_screenshot\`. Visual regression compares screenshots vs. base. Run \`chrome-devtools_lighthouse_audit\` for **both** performance (desktop preset) and **accessibility** categories — accessibility is part of the desktop UX review, not a separate angle. Inspect the rendered a11y tree via \`chrome-devtools_take_snapshot\`. Keyboard traversal via \`chrome-devtools_press_key\`.

Verify the rendered UX against \`docs/<ticket>/prd.md\`: every acceptance criterion that names a visible affordance, copy, or interaction should be observable in the running app. A criterion that no walkthrough touches is a finding.

- ui-walkthrough
- visual-regression
- lighthouse-desktop
- keyboard-nav
- lighthouse-a11y
- semantic-html
- contrast
- prd-conformance`
    case "mobile-ux":
      return `Same UI traversal in a **mobile viewport** via \`chrome-devtools_emulate\` / \`resize_page\` + the same interaction tools as desktop. Touch-target sizing measured through \`chrome-devtools_evaluate_script\` + \`take_snapshot\`. Responsive breakpoints validated by alternating \`resize_page\` + \`take_screenshot\`. Run \`chrome-devtools_lighthouse_audit\` accessibility category in the mobile viewport — accessibility is part of the mobile UX review, not a separate angle. Inspect the rendered a11y tree via \`chrome-devtools_take_snapshot\`.

Verify the rendered mobile UX against \`docs/<ticket>/prd.md\`: every acceptance criterion that names a visible affordance, copy, or interaction should be observable in the mobile rendering, including any criteria specific to small-viewport behavior.

- ui-walkthrough-mobile
- touch-target-sizing
- responsive-breakpoints
- lighthouse-a11y
- semantic-html
- contrast
- prd-conformance`
    case "security":
      return `\`npm audit\` / \`cargo audit\` via shell. Full-branch secrets scan via shell tooling (e.g., \`gitleaks\`). Pattern grep over the diff (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, …). No external integrations beyond shell.
- dep-audit
- secrets-scan
- dangerous-patterns
- auth-boundary`
    case "performance":
      return `Covers **both frontend and backend** performance. Skip checks that don't apply to the area you were assigned (frontend-only area → skip backend checks, and vice versa).

Frontend:
- \`chrome-devtools_lighthouse_audit\` (performance category).
- Bundle size diff via shell.
- User-flow timing via \`chrome-devtools_performance_start_trace\` / \`performance_stop_trace\` / \`performance_analyze_insight\`, with \`chrome-devtools_list_network_requests\` / \`get_network_request\` and \`list_console_messages\` / \`get_console_message\` for supporting evidence; \`chrome-devtools_take_memory_snapshot\` when heap behavior is in question.

Backend:
- **SQL performance** — read every new / changed query (including ORM-generated ones). Flag N+1 patterns, full table scans on hot paths, missing indexes on filtered/joined columns, unbounded result sets, queries inside loops, lock-holding transactions. When the project ships a way to surface query plans (\`EXPLAIN ANALYZE\` script, slow-query log, ORM logging), run it for the diff's hot queries.
- **API / handler latency** — for any new or modified request handler, identify the synchronous work it does per request: external calls, blocking I/O, expensive serialization, cache misses. Flag work that should be cached, batched, or moved to a background job.

- lighthouse-perf
- bundle-size
- user-flow-timing
- memory-snapshot
- sql-performance
- backend-latency`
    case "correctness":
      return `E2E / integration tests via shell. API contract tests vs. tech-plan spec via shell. When contract tests exercise an HTTP surface in-browser, may drive \`chrome-devtools_*\` (\`navigate_page\`, \`evaluate_script\`, \`list_network_requests\`, \`handle_dialog\`).

This angle now also owns:

- **PRD conformance** — read \`docs/<ticket>/prd.md\` and walk every acceptance criterion. For each, point at the code path that implements it. A criterion with no traceable implementation is a finding.
- **Constitution compliance** — read \`docs/<ticket>/project-context.md\` and check the diff against documented architectural decisions, conventions, and out-of-scope notes. A departure that isn't justified somewhere readable is a finding.
- **Test coverage gaps** — for each acceptance criterion AND each obvious edge case visible in the diff (null/empty inputs, boundary numerics, concurrent access, error paths, permission boundaries), confirm a test exercises it. A missing test for a load-bearing path is a finding even when nothing is currently failing.

- e2e-tests
- api-contract
- prd-conformance
- constitution-compliance
- test-coverage`
    case "simplify":
      return `Read-only review of the diff for simplification opportunities. No tools needed beyond file reads + grep + \`context7_query-docs\` for library lookups. Findings here are almost always WARNINGs, not BLOCKERs — call out unjustified complexity, but don't block on style preferences alone.

For every meaningful block of new code, ask:
- **Abstraction.** Are there 2+ near-duplicate code paths in this diff (or between this diff and the rest of the repo) that should be a shared helper? Are there clusters of related primitives that want to be one type / one component / one function?
- **Readability.** Are function bodies short and named for what they do? Are the names self-explanatory or do they require a comment to make sense? Are there comments that re-state what the code does instead of explaining a non-obvious WHY?
- **Reuse.** Does the diff hand-roll something the rest of the codebase already implements? Grep for similar patterns elsewhere in the repo before flagging; if a near-equivalent exists, point at the file/line.
- **Library substitution.** Does the diff hand-roll something a well-known library does (URL parsing, debouncing, date math, deep-equal, schema validation)? Check whether the project already has a dep that does it. Use \`context7_resolve-library-id\` + \`context7_query-docs\` to confirm a candidate library does what's needed before suggesting it.

- abstraction-opportunities
- readability
- reuse-scan
- library-substitution`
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
