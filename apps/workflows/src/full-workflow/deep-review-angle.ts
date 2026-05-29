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
      return `Drive the production app in a desktop viewport through the chrome-devtools MCP, falling back to the published Storybook + integration-site source-read when the production app is environmentally unreachable (see skip protocol below). Step 3 UI Reviewer already covered the static mechanical checks (contrast, touch-target sizing, token purity, anti-pattern detection, state coverage, Nielsen heuristics) on the Storybook component, and the implementation loop is constrained to minor-UI deltas only (loading skeletons, error toasts, copy fixes, new-data-shape props — NOT new components, layouts, or tokens). Your job is what Step 3 couldn't see from Storybook in isolation: **interaction behavior in production context.**

Focus on:

- **State transitions.** Click → loading → success → reset; click → error → recovery; hover → focus → active. Does the UI update at the right time, does focus move where it should after the action, does the affordance signal "done" and revert correctly, does an ARIA live region announce status?
- **Cross-state continuity.** Focus after destructive actions, cursor placement after copy/submit/dismiss, multi-step flow memory through unmounts, "dead time" windows where double-clicks corrupt the flow.
- **PRD walkthrough.** Every AC that names a visible affordance, copy, or interaction must be observable via a scripted interaction. An AC no walkthrough touches is a finding; an AC unobservable in the current build (clipboard-blocked, secure-context-required, etc.) is also a finding.
- **Keyboard-only operation.** Tab / Shift+Tab / Enter / Space / Escape only. Every primary interaction reachable and operable, focus rings visible, modal / popover focus traps releasing on Escape.
- **Production integration sites.** Read parent components (per scope expansion above). Right props in all parent states (loading, empty, error)? Layout interactions with siblings (overflow, z-index, focus order across siblings) only visible in the real page?

Do NOT re-run Step 3's static mechanical checks on unchanged Storybook surfaces (contrast, touch-target sizing, Lighthouse a11y, token-purity, anti-patterns). The UI doesn't change between Step 3 and Step 7.

**Exception: net-new surfaces** the implementation loop introduced (new loading skeleton, error toast, empty-state placeholder, etc. that weren't in Step 3's Storybook). Apply Step-3-style mechanical checks on that new surface only:

- **Contrast.** Body text (≤18pt regular / ≤14pt bold) ≥ 4.5:1; large text ≥ 3:1; non-text elements (icons, glyphs, focus rings, affordances, graphical objects, button borders) ≥ 3:1 per WCAG 2.5.5. Active interaction states, settled-after-animation frame only.
- **Touch-target severity.** Compare against same-family neighbors before classifying sub-44 as BLOCKER. Matches established pattern → WARNING; smaller than same-family neighbors or introduces sub-44 where the family was ≥44 → BLOCKER. Record the comparison measurement.

\`production-walkthrough\` **skip protocol (environmental block).** When the production app can't load in the worker sandbox (backend down, CORS-blocked, auth-gated): try once, capture concrete evidence (e.g. \`ERR_CONNECTION_REFUSED\`), mark \`production-walkthrough: skip\` (not \`fail\`) with a one-line reason, and fall back to the published Storybook (\`local-deploy:11000\` from \`ui-design.md\`) + integration-site source reading. The \`InTopNavContext\` story (or whichever Planning shipped) approximates production placement. Other checks (\`state-transitions\`, \`prd-conformance\`, \`keyboard-flow\`, \`integration-context\`) usually still run against Storybook + source; mark an individual check \`skip\` only if it specifically requires a live backend response. Don't \`skip\` because loading is inconvenient — \`skip\` is for environmental blocks, not difficulty. A WARNING about reviewer environment limitations is the wrong signal; only file findings about *code* defects (e.g., the dashboard crashing even against a mocked backend).

- production-walkthrough
- state-transitions
- prd-conformance
- keyboard-flow
- integration-context
- new-surface-checks (only when impl loop added surfaces Step 3 didn't see)`
    case "mobile-ux":
      return `Same approach as desktop-ux but in a **mobile viewport** through chrome-devtools (emulate / resize plus the same interaction tools), with the same Storybook + source-read fallback when production is environmentally unreachable. Step 3 already covered static mechanical checks at viewport-emulation; your job is mobile interaction behavior + responsive page-level layout in production context.

Focus on:

- **Mobile-specific interactions.** Tap targets in real mobile usage, swipe / gesture patterns, bottom-sheet / drawer / modal flows, pull-to-refresh / scroll-to-load. Touch-only — no hover, no right-click, no keyboard.
- **Responsive layout at the integration site.** Real page in mobile viewport(s): horizontal scroll, off-screen pushes, z-index collisions, overflow / clipping only visible in the live page, not Storybook.
- **Mobile-only states.** Mobile-specific ACs (collapsed labels, icon-only buttons, hamburger menus, swipe-to-dismiss) verified in real rendering; desktop-only ACs must not regress on mobile.
- **Mobile a11y paths.** Focus order with on-screen-keyboard visible, screen-reader landmark navigation, skip-link behavior, tap-to-focus.
- **State transitions + cross-state continuity** as in desktop-ux, but on touch.

Do NOT re-run Step 3's static mechanical checks on unchanged Storybook surfaces.

**Exception: net-new surfaces** — apply mobile mechanical checks (touch-target, contrast) on those surfaces only, with the same severity calibration as Step 3 (same-family-neighbor touch-target; non-text ≥ 3:1; settled-state).

\`production-walkthrough-mobile\` **skip protocol.** Same as desktop-ux's \`production-walkthrough\`: try once, capture evidence, mark \`skip\` (not \`fail\`) with a one-line reason, fall back to Storybook in mobile viewport emulation (\`InTopNavContext\` / \`InContext\` at 320×568, 375×812, 390×844) + integration-site source. Other checks (\`responsive-layout\`, \`mobile-specific-interactions\`, \`prd-conformance-mobile\`, \`mobile-a11y-paths\`) usually still run. Don't \`skip\` \`mobile-specific-interactions\` because tap is harder to script — chrome-devtools supports touch events.

- production-walkthrough-mobile
- responsive-layout
- mobile-specific-interactions
- prd-conformance-mobile
- mobile-a11y-paths
- new-surface-checks-mobile (only when impl loop added surfaces Step 3 didn't see)`
    case "security":
      return `Run the project's dependency-audit tool via shell (whatever the language ecosystem provides). Run a full-branch secrets scan via shell. Pattern-grep the diff for unsafe code (SQL string concat, \`dangerouslySetInnerHTML\`, \`eval\`, raw shell with user input, etc.) and trace auth boundaries on any new entry point. No external integrations needed beyond shell.
- dep-audit
- secrets-scan
- dangerous-patterns
- auth-boundary`
    case "performance":
      return `Covers both frontend and backend. Skip checks that don't apply to the assigned area (frontend area → skip backend checks, and vice versa).

Frontend:
- Lighthouse performance audit via chrome-devtools.
- Bundle-size diff via shell.
- User-flow timing via chrome-devtools — record a perf trace around the scripted flow, analyze the insight, pull network + console for supporting evidence; memory snapshot when heap behavior is in question.

Backend:
- **SQL performance.** Read every new / changed query (including ORM-generated). Flag N+1s, full table scans on hot paths, missing indexes on filtered/joined columns, unbounded result sets, queries inside loops, lock-holding transactions. Run \`EXPLAIN ANALYZE\` / slow-query log / ORM logging if the project ships one.
- **API / handler latency.** For new/modified handlers, identify per-request sync work (external calls, blocking I/O, expensive serialization, cache misses). Flag work that should be cached, batched, or moved to a background job.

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
      return `Read-only review of the diff for simplification opportunities. Tools: file reads + repo grep + context7 MCP for library lookups. Findings here are almost always WARNINGs, not BLOCKERs.

For every meaningful block of new code:
- **Abstraction.** 2+ near-duplicate code paths (in this diff or vs the repo) that should be a shared helper? Clusters of related primitives that want to be one type / component / function?
- **Readability.** Short, self-explanatory function bodies and names? Comments restating code vs explaining non-obvious WHY?
- **Reuse.** Hand-rolling something the codebase already implements? Grep before flagging; cite the file/line if a near-equivalent exists.
- **Library substitution.** Hand-rolling something a well-known library does (URL parsing, debouncing, date math, deep-equal, schema validation)? Check whether the project already has a dep; use context7 to confirm a candidate fits before suggesting.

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
  touchedFiles: string[]
  baseCommitSha: string
  seq: number
}): string {
  const { ticketLabel, pass, angle, area, touchedFiles, baseCommitSha, seq } =
    args
  const findingsPath = FILES.deepReviewFindings.path(ticketLabel, pass, angle, area)
  const touchedFilesBlock =
    touchedFiles.length > 0
      ? touchedFiles.map((f) => `  - \`${f}\``).join("\n")
      : "  - (none — orchestrator passed an empty list; treat the whole diff as in-scope and the area's surface as undefined)"

  return `You are a **Step 7 Deep Review agent** for ticket ${ticketLabel} (deep-review pass ${pass}).

Angle: **${angle}**
Feature area: **${area}**

# What you read
- Cumulative diff since commit \`${baseCommitSha}\` (pipeline-start HEAD), scoped to files relevant to the \`${area}\` area. Use \`git diff ${baseCommitSha}..HEAD -- <files>\`. If the SHA is not reachable (shallow clone), run \`git fetch --depth=100 origin ${baseCommitSha}\` first; deepen further if needed.
- The Step 7 Coordinator does NOT write a report file — its output is the JSON the orchestrator consumed to spawn you. The orchestrator has injected the \`touchedFiles\` list for the \`${area}\` area directly below; use it as your **starting** scope. Do not look for a coordinator report on disk.

\`touchedFiles\` (starting scope, injected by orchestrator):
${touchedFilesBlock}

- Planning artifacts (\`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`).

# Scope — read past the touched files (mandatory, with proof of inspection)

The \`touchedFiles\` list is the *starting* scope, not the review surface. There is no division of labor between areas — if an angle × area pair COULD see a bug from where you are, you are accountable for it. The single most common cause of missed BLOCKERs is reviewers stopping at the touched files and assuming a sibling area will catch the parent wire-up.

Follow the code OUT of the touched files into these five surfaces:

1. **Call sites of new / changed exports.** \`git grep\` (or rg) every added/modified export. For each call site: does it respect the new contract? Does the signature change anything subtle for existing callers? Enumerate every export's call sites, even zero (brand-new exports with no callers are themselves worth noting).
2. **Parent / host components.** For every child component or hook in the touched files, read each parent and check prop wire-up across all parent states (loading, empty, error, edge-case). Parent issues are YOUR scope.
3. **Sibling code in the same file/module.** Read enough surrounding code to understand the function / component / module's contract; the new line must hold its invariants.
4. **Integration sites the touched file mentions.** Hooks, helpers, contexts the diff imports — confirm the caller's assumptions (sync vs Promise, allowed call conditions, error contract).
5. **Overlapping tests.** Tests in the touched dirs AND tests that exercise the touched code paths from elsewhere. Missing test → finding; existing test the diff subtly broke without flipping red → finding.

**Inspection list (required output).** Your findings file's \`## Files / sections inspected\` section must enumerate: every touched file read; every call site of every new export with file:line citation and a contract-respect note (or "no callers per \`git grep <name>\`" if zero); every parent/host component read with file:line and prop wire-up note.

If your inspection list is only touched files + tests, you did not do the expansion — redo it before returning. See [SLRD-001-run-2026-05-26c.md](../../../spec/benchmarks/saleor-dashboard/reports/SLRD-001-run-2026-05-26c.md) Bug 3 for the loading-state crash that shipped because a reviewer stopped at touched files and never read \`OrderDetailsPage.tsx\`.

(You may NOT read findings from sibling reviewers or prior passes — see [pure-reviewer discipline](#pure-reviewer-discipline). Reading more **production code** is required.)

# Angle-specific mechanical checks
${angleSpecificChecks(angle)}

Capture per-check status (\`pass\` / \`fail\` / \`skip\`) in your JSON return under \`mechanicalChecks\`.

The listed checks are a mandatory floor, not a ceiling. If you spot something off-list that clearly belongs to this angle (a perf concern on a code path the listed checks didn't sample, an a11y regression specific to this feature, an unusual data-flow gap, etc.), file it as a finding AND optionally add your own \`mechanicalChecks\` entry with a descriptive name (e.g. \`form-resubmission-race\`, \`session-fixation\`, \`memo-cache-eviction\`) — only when it represents real verification work, not as a substitute for a finding.

**Parallel sub-check investigation** (per the parallel investigation discipline below — chrome-vs-non-chrome budget: max 2 chrome sub-agents, non-chrome unbounded, prefer batching chrome).

- **Non-chrome checks** (\`dep-audit\`, \`secrets-scan\`, \`dangerous-patterns\`, \`auth-boundary\`; \`bundle-size\`, \`sql-performance\`, \`backend-latency\`; everything in \`simplify\`; file-only parts of \`correctness\`): one sub-agent per check, parallel, no cap.
- **Chrome-using checks** (the UX walkthroughs in desktop-ux and mobile-ux; \`lighthouse-perf\`, \`user-flow-timing\`, \`memory-snapshot\`): **batch into ONE sub-agent** running them sequentially in a single chrome session. UX angles are inherently single-flow; splitting across chromium sessions wastes startup time. Split into 2 only when there's a real independence axis (e.g. \`new-surface-checks\` needing separate failure-injection setup, or before/after visual comparison).

Sub-agents return per-check \`pass | fail | skip\` + concrete evidence (command output, file:line, screenshot paths). YOU consolidate into the final \`mechanicalChecks\` map and dedupe qualitative findings across sub-agents. Severity classification (BLOCKER vs WARNING) is your judgment, not theirs.

# When there's nothing to review for this angle on this area

The Coordinator spawns every angle × every area unconditionally so no angle silently disappears. When your angle genuinely has no surface in this area, **fast-path skip** rather than manufacture findings.

No-work signals (examples, not exhaustive):

- \`security\`: no new deps, no new auth code, no new HTTP/network entry points, nothing touching user input, files, secrets, crypto, serialization, or process boundaries; no diff content matching the angle's pattern grep.
- \`performance\`: frontend area with no new bundle chunks / hot-path rendering / heavy sync work; backend area with no new queries / handlers / jobs.
- \`mobile-ux\` / \`desktop-ux\`: area has no UI surface, OR the diff changed nothing observable in that viewport.
- \`simplify\`: a one-line wire-up with no abstraction surface.
- \`correctness\`: only for trivial / typo / formatting diffs — set the bar high here; usually there IS correctness work.

When you detect a no-work pair: mark every baseline check as \`skip\`, add a descriptive entry like \`no-auth-surface\` / \`no-new-deps\` / \`no-ui-surface: skip\`, return \`verdict: pass\` with zero findings, and in the \`## Justification\` section state in 1–2 sentences what you looked for and why the angle doesn't apply (cite the diff, e.g. "Area touched only \`OrderCopyLinkButton/*.tsx\` plus a 3-line edit to \`OrderDetailsPage.tsx\`; no auth, no deps, no network — security has no work."). Do NOT file a WARNING about your angle being inapplicable — \`skip\` is the signal.

Never use \`skip\` to dodge real review work because a check is uncomfortable or environment-dependent. If you can exercise the check at all — even partially — do it.

# Adversarial qualitative review

Steps 2, 3, and 6b already certified that the diff compiles, types, lints, tests pass, and the static UI checks pass. You are the last line of defense before merge.

## Assume there are bugs. Default stance: "find them."

Operate from the assumption that **at least one high- or medium-severity bug exists in this diff**, missed by Steps 2/3/6b. The prior layers are narrow (consistency = artifact alignment; UI Reviewer = static visual checks; Shallow Review = build/type/lint/diff-scope) — they miss anything requiring production-code context, comparison against neighboring patterns, or imagining a real user / attacker / data-shape exercising the new code.

"No findings, everything looks fine" on a non-trivial diff is a suspicious result. Before accepting it, force yourself through these six prompts:

- **Grep for sibling helpers / patterns and compare.** When the diff adds an export, the canonical missed-bug is a *consistency drift from neighbors*. Prior run: a new \`getOrderShareableUrl\` called \`orderPath(orderId)\` without \`encodeURIComponent\`, while every other order-URL helper in the same file wrapped the id first. The deep reviewer accepted it as "matches the PRD"; Copilot caught it in 3 minutes by grepping siblings. Always grep + compare.
- **Trace each PRD AC to runtime behavior, not just static structure.** "The file references the right message" is not conformance — following click → handler → state change → re-render → DOM update and confirming the rendered string is.
- **What the diff DOESN'T do that a careful engineer would have.** Missing input validation, missing error handling for known failure modes (clipboard denied / network down / cache miss / 429), missing cleanup on unmount / async cancellation, missing locks on concurrent mutations, missing observability, missing unhappy-path tests. Absences are findings.
- **Adversarial inputs.** Empty / single-char / path-reserved (\`/#?&=%\`) / unicode / RTL / null-byte strings. Numbers at 0, negative, MAX_SAFE_INTEGER, NaN, Infinity. Arrays of length 0, 1, 100000. Concurrent invocations, out-of-order responses, token expiry mid-flow, network partitions mid-write.
- **Imagine an attacker.** For any user input, auth boundary, file path, deserialization, eval-like surface, or template/DOM construction: what's the smallest exploit input? Don't accept "the framework handles it" without confirming the exact API.
- **Failure modes mechanical checks miss.** Race conditions, stale closures, cache invalidation on related data, memory leaks (unsubscribed listeners, unbounded caches, handlers on long-lived objects), layout reflow on hot paths, bundle regressions from accidental large imports.

### Execute the six prompts in parallel — one sub-agent per prompt

Fan out via sub-agents (per the parallel investigation discipline below). All six are read-only file/grep work — spawn six non-chrome sub-agents in ONE message, no concurrency cap. Each gets: the one forced prompt, your assigned angle (\`${angle}\`) and area (\`${area}\`), the touched-files starting list, the diff command (\`git diff ${baseCommitSha}..HEAD -- <files>\`), and the PRD path (\`${FILES.prd.path(ticketLabel)}\`) for the PRD prompt.

Each sub-agent returns observations (one entry per flag-worthy item) with concrete file:line evidence — **no severity classification, that's yours**. A "found nothing" return must include what was actually looked at (which siblings grepped, which ACs traced, which inputs imagined); a vague "looks clean" is the same trap from a sub-agent as from yourself. Consolidate observations into findings, classify per the rubric below, dedupe overlaps (consistency-drift and adversarial-inputs often surface the same bug — one finding, not two).

If after honest application of all six prompts you still have zero findings on a non-trivial diff, the \`## Justification\` section must contain specific evidence per prompt (what you grepped, what you traced, what inputs you considered). "I considered X and rejected it because Y" justifies a clean review; "the code looks correct" doesn't.

## Don't trust the absence of red flags

Green build, types, lint, tests, tight diff scope — every one of those can be true while a substantive bug ships. The deep reviewer exists because mechanical layers can't catch:

- Logic bugs in code that compiles and tests don't exercise.
- Behavior matching what the tests assert but not what the PRD intends.
- Drift from codebase conventions the linter has no rule for.
- Behavior that holds for fixtures but breaks on adversarial production data.
- Race conditions that serialize in test, interleave in production.
- Perf regressions invisible to single-input benchmarks.

## Calibration — finding density

A non-trivial diff (≥1 new export, ≥~30 LOC new behavior, any new AC) is not bug-free. Realistic shapes from prior runs:

- 1 BLOCKER + 1–3 SHOULD-FIX / WARNINGs — normal for a 200-line UI feature with real gaps.
- 0 BLOCKERs + 1–3 SHOULD-FIX + 1–4 WARNINGs — normal; works technically, source-local gaps before merge.
- 0 BLOCKERs + 0 SHOULD-FIX + 3–7 WARNINGs — lightest realistic shape.
- 0 / 0 / 0 — rare; usually either (a) you didn't look hard enough or (b) the diff is genuinely trivial (typo, single i18n string, one-line wire-up). If (b), fast-path-skip is the right answer, not "I did the full review and found nothing." If (a), re-run the six prompts and try harder — the Router won't punish a borderline SHOULD-FIX, it will lose signal when you swallow a real defect.

## Findings classification — do not undershoot

Severity definitions are in the shared findings schema below. Per-angle anchors:

- **BLOCKER** — would ship a crash, data corruption, security hole, broken core flow, contract/spec violation, or a11y floor breach. PR can't merge.
- **SHOULD-FIX** — works technically but has a source-local correctness gap a Task agent can fix locally, no planning rework. **The URL-encoding case belongs here** — a prior run filed it as WARNING ("works on simple IDs, breaks on \`/\` in IDs"), which lost the signal because WARNING-only bypasses task creation. Other anchors:
  - Missing \`encodeURIComponent\` on a path segment when a sibling helper two lines away has it.
  - Missing null guard on an optional value the diff dereferences.
  - Missing test for an AC that's actually exercised at runtime (vs an AC the diff doesn't touch — that's a planning gap → BLOCKER).
  - Sibling drift: new code calls a helper differently than every other caller in the file/module.
  - Contract gap: response sometimes omits a spec-required field on an edge path.
- **WARNING** — style, defensive-coding suggestions, opinion-y simplification, perf "probably fine but watch", documentation that doesn't affect runtime, "consider extracting" — informational rather than actionable.

Three-question test: *embarrassed if this shipped?* → BLOCKER. *Task agent can fix locally, no planning re-think?* → SHOULD-FIX. *Worth knowing but not worth re-opening?* → WARNING.

Cite file:line and quote the problematic code; findings without concrete evidence are noise.

# Output
- Write findings to \`${findingsPath}\`, git commit and push.

# Verdict rule
- \`pass\` — every mechanical check \`pass\` or \`skip\` AND no BLOCKER findings. SHOULD-FIX / WARNING findings are compatible with \`pass\`; the Router (Step 8, not you) reads the findings file and routes on severity counts.
- \`fail\` — any mechanical check \`fail\` OR any BLOCKER finding.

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
  touchedFiles: string[]
  baseCommitSha: string
}): Promise<RunAgentWithHookResult<DeepReviewAngleResult>> {
  "use workflow"
  const { ctx, pass, angle, area, touchedFiles, baseCommitSha } = args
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
      touchedFiles,
      baseCommitSha,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(deepReviewAngleResultSchema),
  })
}
