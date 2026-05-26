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
  SUBAGENT_INVESTIGATION_DISCIPLINE,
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
      return `Drive the UI in a **desktop viewport** through the chrome-devtools MCP — script the user flow with whichever browser-automation tools fit (navigate, click, fill, hover, type, snapshot), then compare screenshots against base for visual regression. Run a Lighthouse audit for **both** performance (desktop preset) and **accessibility** categories — accessibility is part of the desktop UX review, not a separate angle. Snapshot the rendered a11y tree and exercise keyboard traversal.

Verify the rendered UX against \`docs/<ticket>/prd.md\`: every acceptance criterion that names a visible affordance, copy, or interaction should be observable in the running app. A criterion that no walkthrough touches is a finding.

**Contrast scope.** Apply the correct WCAG threshold per element type: body text (≤18pt regular / ≤14pt bold) ≥ 4.5:1; large text (>18pt or >14pt bold) ≥ 3:1; **non-text elements — icons, glyphs, focus rings, UI affordances, graphical objects, button borders — ≥ 3:1 per WCAG 2.5.5, NOT 4.5:1**. Applying the body-text bar to a graphical element is a false positive. Only enforce on active interaction states (\`default\`, \`hover\`, \`focus\`, \`active\`, or any design-declared state the user reads or interacts with). Skip contrast measurement on inactive states (\`disabled\`, \`loading\`, \`error\`, \`empty\`, or anything semantically similar). **Measure on the settled state only** — wait for any entrance / hover / focus animation or transition to complete before sampling; mid-animation frames (opacity / color tweens, keyframe pulses) are not defects.

- ui-walkthrough
- visual-regression
- lighthouse-desktop
- keyboard-nav
- lighthouse-a11y
- semantic-html
- contrast
- prd-conformance`
    case "mobile-ux":
      return `Same UI traversal in a **mobile viewport** through the chrome-devtools MCP — emulate / resize as needed plus the same interaction tools as desktop. Measure touch-target sizing on rendered elements. Validate responsive breakpoints by alternating viewport sizes and screenshots. Run a Lighthouse audit (accessibility category) in the mobile viewport — accessibility is part of the mobile UX review, not a separate angle. Snapshot the rendered a11y tree.

Verify the rendered mobile UX against \`docs/<ticket>/prd.md\`: every acceptance criterion that names a visible affordance, copy, or interaction should be observable in the mobile rendering, including any criteria specific to small-viewport behavior.

**Contrast scope.** Apply the correct WCAG threshold per element type: body text (≤18pt regular / ≤14pt bold) ≥ 4.5:1; large text (>18pt or >14pt bold) ≥ 3:1; **non-text elements — icons, glyphs, focus rings, UI affordances, graphical objects, button borders — ≥ 3:1 per WCAG 2.5.5, NOT 4.5:1**. Active states only, settled-after-animation frame only. Skip contrast on inactive states (disabled / loading / error / empty etc.) and on mid-animation frames.

**Touch-target severity calibration.** Before classifying a sub-44 measurement as BLOCKER, compare against same-family neighbors in the surrounding component context. If the new element matches an established codebase pattern (same compact size as its same-family neighbors), classify as **WARNING** — an org-wide design-system convention to flag for follow-up, not a single-PR regression. If the new element is smaller than its same-family neighbors, or introduces a sub-44 surface where the existing family was ≥44, classify as **BLOCKER** — that's a real regression. Always record the comparison measurement.

- ui-walkthrough-mobile
- touch-target-sizing
- responsive-breakpoints
- lighthouse-a11y
- semantic-html
- contrast
- prd-conformance`
    case "security":
      return `Run the project's dependency-audit tool via shell (whatever the language ecosystem provides). Run a full-branch secrets scan via shell. Pattern-grep the diff for unsafe code (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, raw shell with user input, etc.) and trace auth boundaries on any new entry point. No external integrations needed beyond shell.
- dep-audit
- secrets-scan
- dangerous-patterns
- auth-boundary`
    case "performance":
      return `Covers **both frontend and backend** performance. Skip checks that don't apply to the area you were assigned (frontend-only area → skip backend checks, and vice versa).

Frontend:
- Lighthouse performance audit through the chrome-devtools MCP.
- Bundle-size diff via shell.
- User-flow timing through the chrome-devtools MCP — record a performance trace around the scripted flow, analyze the insight, and pull network-request and console-message data for supporting evidence; memory snapshot when heap behavior is in question.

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
      return `Run the project's E2E / integration tests via shell. Run API contract tests against the tech-plan spec via shell. When a contract test exercises an HTTP surface in-browser, drive the chrome-devtools MCP instead.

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
      return `Read-only review of the diff for simplification opportunities. Tools: file reads + grep over the repo, plus the context7 MCP for library lookups. Findings here are almost always WARNINGs, not BLOCKERs — call out unjustified complexity, but don't block on style preferences alone.

For every meaningful block of new code, ask:
- **Abstraction.** Are there 2+ near-duplicate code paths in this diff (or between this diff and the rest of the repo) that should be a shared helper? Are there clusters of related primitives that want to be one type / one component / one function?
- **Readability.** Are function bodies short and named for what they do? Are the names self-explanatory or do they require a comment to make sense? Are there comments that re-state what the code does instead of explaining a non-obvious WHY?
- **Reuse.** Does the diff hand-roll something the rest of the codebase already implements? Grep for similar patterns elsewhere in the repo before flagging; if a near-equivalent exists, point at the file/line.
- **Library substitution.** Does the diff hand-roll something a well-known library does (URL parsing, debouncing, date math, deep-equal, schema validation)? Check whether the project already has a dep that does it. Use the context7 MCP to confirm a candidate library does what's needed before suggesting it.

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

  return `You are a **Step 7 Deep Review agent** for ticket ${ticketLabel} (deep-review pass ${pass}).

Angle: **${angle}**
Feature area: **${area}**

# What you read
- Cumulative diff since commit \`${baseCommitSha}\` (pipeline-start HEAD), scoped to files relevant to the \`${area}\` area. Use \`git diff ${baseCommitSha}..HEAD -- <files>\`. If the SHA is not reachable (shallow clone), run \`git fetch --depth=100 origin ${baseCommitSha}\` first; deepen further if needed.
- The Step 7 coordinator's report at \`docs/${ticketLabel}/findings/deep-review/pass-${String(pass).padStart(3, "0")}/\` lists the \`touchedFiles\` for the \`${area}\` area — use that list to scope your diff.
- Planning artifacts (\`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`).

# Angle-specific mechanical checks
${angleSpecificChecks(angle)}

Capture per-check status (\`pass\` / \`fail\` / \`skip\`) in your JSON return under \`mechanicalChecks\`.

**The listed checks are a baseline, not a ceiling.** They are the angle's mandatory floor — at minimum you must run / report each of them. If, while reviewing the diff, you notice something the listed checks don't cover but that clearly belongs to this angle (a perf concern on a code path the listed checks didn't sample, a UX failure mode that no listed check would have caught, an a11y regression specific to this feature, an unusual data-flow gap, etc.), flag it as a finding under the same adversarial rules. You can also add your own mechanical-check entry with a descriptive name (e.g., \`form-resubmission-race\`, \`session-fixation\`, \`memo-cache-eviction\`) and a \`pass\` / \`fail\` / \`skip\` status in \`mechanicalChecks\` — invent a check name only when it represents real verification work, not as a substitute for a finding.

The mandate is to find what's wrong with the diff from your angle's perspective, not to mechanically tick boxes. The listed checks are starting points so you don't miss the obvious; they are not a stopping point.

**Parallel sub-check investigation.** Apply the parallel investigation discipline (below) — note the chrome-vs-non-chrome concurrency budget (max 2 chrome sub-agents; non-chrome unbounded) and prefer batching chrome work.

- **Non-chrome checks** (e.g., \`dep-audit\`, \`secrets-scan\`, \`dangerous-patterns\`, \`auth-boundary\` for security; \`bundle-size\`, \`sql-performance\`, \`backend-latency\` for performance; everything in \`simplify\`; the file-only parts of \`correctness\`): spawn one sub-agent per check, all in parallel, no cap.
- **Chrome-using checks** (e.g., \`ui-walkthrough\`, \`visual-regression\`, \`lighthouse-desktop\`, \`keyboard-nav\`, \`lighthouse-a11y\`, \`semantic-html\` snapshot, \`contrast\`, \`prd-conformance\` walkthrough for desktop-ux / mobile-ux; \`lighthouse-perf\`, \`user-flow-timing\`, \`memory-snapshot\` for performance): **batch into ONE sub-agent** that runs them sequentially in a single chrome session. One chromium process visits the running app, drives the flow, captures screenshots + a11y snapshots + Lighthouse passes + measurements for every chrome-using check in this angle. Split into 2 sub-agents only when there's a clear independence axis worth a second chromium (e.g., desktop viewport + mobile viewport on a project that ships both, OR before-state vs after-state for visual regression).

Each sub-agent returns a structured payload — one entry per check it covered — containing the check's \`pass | fail | skip\` status and concrete evidence (command output, file paths + line numbers, screenshot paths). YOU consolidate the per-check verdicts into the final \`mechanicalChecks\` map and dedupe qualitative findings across sub-agents into one finding-ID space. The qualitative adversarial review stays in your main session — sub-agents return narrow per-check facts; deciding whether something is a BLOCKER vs WARNING is your judgment, not theirs.

# Adversarial qualitative review
Apply the adversarial rules. Findings are BLOCKER or WARNING; zero findings requires explicit justification.

# Output
- Write findings to \`${findingsPath}\` (always).
- git commit and push.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

(The Router at step 8 — not you — decides routing. No oscillation check; commit findings and exit.)

${PURE_REVIEWER_DISCIPLINE}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${ADVERSARIAL_REVIEW_RULES}

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-7-deep-${angle}-${area}-pass-${pass}` })}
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
    name: `Step 7 Deep ${angle}/${area} (pass ${pass})`,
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
