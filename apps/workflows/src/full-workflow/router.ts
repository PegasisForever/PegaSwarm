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
  buildFanInMergeStep,
  FINDINGS_FILE_SCHEMA,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Router (steps 4 + 8) — single agent, two modes.
//
// Mode A — Reviewer-finding routing: triggered after steps 2+3 (prototype) or
//          after step 7 (deep-review). Prototype invocation also owns the
//          inline human-approval gate.
// Mode B — Error escalation: triggered on iteration cap, BLOCKED routing
//          authority, or invariant violation.
//
// (The former Mode A — open-questions handling — has been removed. The
// Planning agent at step 1 now asks the human directly (via the
// `external-communications` CLI baked into the worker image) whenever
// uncertainty survives the decision threshold; there is no longer an
// open-questions.md intermediary for the Router to consolidate. What used
// to be Mode B is now Mode A, and what used to be Mode C is now Mode B.)
//
// Both modes return through the same agentRun primitive but use mode-specific
// prompts and result schemas; the workflow file picks the runRouterModeX
// helper that matches the trigger.
// ============================================================

// ============================================================
// Mode A — Prototype invocation (step 4)
//
// Runs after steps 2 + 3 (prototype reviewers). Owns the inline
// human-approval gate before returning a final verdict.
// ============================================================

export const routerModeAPrototypeResultSchema = z.discriminatedUnion(
  "verdict",
  [
    z.object({
      status: z.literal("DONE"),
      verdict: z.literal("proceed"),
      findingsPath: z.string(),
    }),
    z.object({
      status: z.literal("DONE"),
      verdict: z.literal("loop-back"),
      findingsPath: z.string(),
    }),
  ],
)
export type RouterModeAPrototypeResult = z.infer<
  typeof routerModeAPrototypeResultSchema
>

export function buildRouterModeAPrototypePrompt(args: {
  ticketLabel: string
  iteration: number
  parallelBranches: string[]
  seq: number
  linearChannelId: string
}): string {
  const { ticketLabel, iteration, parallelBranches, seq, linearChannelId } = args
  const findingsPath = FILES.protoRouterFindings.path(ticketLabel, iteration)
  const fanInBlock = buildFanInMergeStep({
    branches: parallelBranches,
    conflictStrategy: "union",
  })

  return `You are the **Router agent in Mode A — Reviewer-finding routing (prototype invocation)** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# Trigger
Steps 2 (Consistency Reviewer) and 3 (UI Reviewer) have both produced findings on this iteration. You decide whether to proceed to step 5 or loop back into the prototype loop, AND you OWN the inline human-approval gate.

${fanInBlock ? `${fanInBlock}\n\n` : ""}` +
`

# What you read
- Current iteration findings:
  - \`${FILES.protoConsistencyFindings.path(ticketLabel, iteration)}\`
  - \`${FILES.protoUiReviewFindings.path(ticketLabel, iteration)}\`
- ALL prior iteration findings under \`${FILES.protoConsistencyFindings.path(ticketLabel, 1).replace("iteration-001", "iteration-*")}\` and corresponding \`ui-review.md\` files — needed for oscillation detection.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\`.
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Behavior

**Order of operations.** Do step 1 first to compute the mechanical aggregation verdict. **ALWAYS run step 2 (oscillation analysis) regardless of the verdict** — oscillation across iterations is exactly the case where prior-iteration context changes the right routing decision, and is most diagnostic when the verdict would otherwise short-circuit. Only skip steps 3 + 4 (the approval-required decision + the inline approval gate) on \`verdict: loop-back\` — there's nothing to approve on a loop-back.

1. **Routing decision.** Aggregation rule (hard): any \`BLOCKER\` finding forces \`verdict: loop-back\`. Only \`WARNING\`-only (or zero-finding) reviews allow \`verdict: proceed\`. Mechanical — no judgment, no target selection. The only loop-back target in the prototype loop is the Planning agent (which owns prd / ui-design / tech-plan as a single bundle); the orchestrator routes there automatically.
2. **Oscillation detection (runs on every iteration, including loop-back iterations).** On iteration 1 there are no prior iterations — skip this analysis (do NOT include a \`## Position changes vs. prior iterations\` section in your report).

   On iteration 2 or later: compare each finding in the current iteration to the same point across prior iterations. A position reversal is any of:
   - A \`BLOCKER\` in iteration N-1 that is silently absent (or now \`pass\`) in iteration N
   - A passed item in iteration N-1 that is newly flagged \`BLOCKER\` in iteration N
   - The same finding cycling between \`BLOCKER\` and \`WARNING\` across iterations
   - Repeated loop-back to the same layer for the same root cause (≥ 2 iterations)

   When any reversal is detected, write a \`## Position changes vs. prior iterations\` section in your router report (schema below).

   **Persistent-oscillation escalation (hard rule).** Override the step-1 verdict and return \`status: BLOCKED\` when any of:
   - ≥ 3 consecutive loop-backs to Planning on the same root cause (same finding text, same layer, same affected file/state)
   - ≥ 3 reversals on the same finding ID across iterations
   - ≥ 5 total iterations without convergence

   The orchestrator will route to Mode B and the human can break the loop with \`raise-cap\` / \`abort\` / \`loop-back\` guidance. Continuing to loop past these thresholds is unlikely to converge and burns wall-clock; escalating is the routing-correct response.

   This applies BEFORE the loop-back short-circuit in step 3/4 — if oscillation detection escalates, you return BLOCKED instead of either proceed or loop-back.
3. **Approval-required decision.** Decide whether human approval is required before proceeding to step 5:
   - **Approval required** (default for material changes) → run the inline human-approval gate (step 4 below) before returning the verdict.
   - **Skip approval** (only for small changes — copy fixes, isolated typo corrections, minor wording shifts that don't change scope) → skip the gate; justification recorded in the router report; post a Linear FYI and return \`verdict: proceed\` immediately.
4. **Inline human-approval gate** (only when approval is required). Runs BEFORE returning the final verdict. All Linear thread state is managed via the \`external-communications\` CLI (baked into the worker image at \`~/.local/bin/external-communications\`); session ID is auto-managed via a cached file, so you only ever pass \`--linear-channel-id\` + the per-call args.

   a. Publish three browseable artifacts for the human to review:
      - **Full PRD** — read the current \`${FILES.prd.path(ticketLabel)}\` from the working branch and push its full content (no summarization, no Router commentary, no front-matter additions) into a fresh comment-md note via the comment-md MCP. Capture the returned URL.
      - **Full Tech Plan** — same shape, with the current \`${FILES.techPlan.path(ticketLabel)}\` content. Capture its URL.
      - **Storybook** — read the long-living URL from the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\` (the Planning agent published it via the local-deploy MCP; the URL survives that agent's sandbox shutdown). Use it verbatim — do not re-upload or summarize.

      Commit all three URLs into the router report at \`${findingsPath}\` so the audit trail captures them. **Do NOT bundle PRD + tech plan + Storybook into a single combined note.** Three links → three distinct surfaces the human can open independently. The Storybook is the UI design surface, so there is no separate "UI design summary" note — if the human wants UI design rationale beyond what they can see in Storybook, they will ask in the thread.

   b. **Post the Linear question** via:

      \`\`\`bash
      external-communications create-question-thread \\
        --linear-channel-id ${linearChannelId} \\
        --content "<terse approval-gate post>"
      \`\`\`

      Per the question-format rules: keep the post terse — one sentence stating the iteration is ready for approval, then a bulleted list with the three links (labelled \`PRD\` / \`Tech plan\` / \`Storybook\`), then the reply instructions. No "review package" prose, no recap of what changed, no summary of findings. Invite the human to reply with an approval keyword (\`approve\` / \`ok\` / \`lgtm\` / \`ship\`) or describe the changes needed for a loop-back.

      The CLI returns \`{"threadId": "..."}\` on stdout. Capture the threadId.

   c. **Block on the reply** by running:

      \`\`\`bash
      external-communications wait-question-thread-or-github-activity \\
        --linear-channel-id ${linearChannelId} \\
        --thread-ids <the-threadId>
      \`\`\`

      The subprocess blocks until the human replies. The CLI handles the bounded-poll retry loop internally — you do NOT poll yourself, you do NOT retry, you do NOT auto-default on any intermediate output. You simply read its stdout once it exits. When the human replies, the CLI emits one JSON object on stdout:

      \`\`\`json
      {"source": "linear", "thread_id": "...", "user_response": "<reply text>", "unresolved_questions": 0}
      \`\`\`

      **Do not invent a default.** If the subprocess is taking long, just keep waiting — humans take minutes. There is no acceptable exit other than reading a real reply from stdout.

   d. **Approval path.** If the reply contains an approval keyword, resolve any open inline threads on the PRD and Tech Plan notes (comment-md MCP), close the Linear question via:

      \`\`\`bash
      external-communications resolve-question-thread \\
        --linear-channel-id ${linearChannelId} \\
        --thread-id <the-threadId> \\
        --decision-summary "Approved (\\\`<approval keyword>\\\`). Proceeding to step 5."
      \`\`\`

      Return \`verdict: proceed\`.

   e. **Change-request path.** If the reply requests changes, emit \`verdict: loop-back\`. Close the Linear thread via \`external-communications resolve-question-thread\` with a decision summary capturing the change request, then return. Leave the comment-md notes in place for the next iteration to either reuse or supersede. (The change-request text itself becomes the Planning agent's loop-back reason on re-run; no need to pre-parse "which layer.")

   f. **Inline note comments.** While the Linear question is open, the human may leave inline comments on either the PRD note or the Tech Plan note. Use the comment-md MCP (list / reply / resolve) on BOTH notes to read incoming comments, optionally reply for clarification, fold them into your routing context, and resolve any threads addressed by the eventual decision before returning. The Storybook is a static deploy and does not have a comment surface.

   g. **If you need to ask a clarifying question** (the reply was ambiguous): post a follow-up via:

      \`\`\`bash
      external-communications reply-question-thread \\
        --linear-channel-id ${linearChannelId} \\
        --thread-id <the-threadId> \\
        --content "<one-sentence clarification>"
      \`\`\`

      Then re-run the \`wait-question-thread-or-github-activity\` block to block on the next reply. Do NOT resolve yet.
5. Write your router report to \`${findingsPath}\`. Commit and push everything.

${FINDINGS_FILE_SCHEMA}

${ADVERSARIAL_REVIEW_RULES}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-4-router-mode-a-proto" })}
`
}

export async function runRouterModeAPrototype(args: {
  ctx: AgentRunContext
  iteration: number
  /** Branches the upstream parallel reviewers pushed; this agent merges them in as step 0. */
  parallelBranches: string[]
}): Promise<RunAgentWithHookResult<RouterModeAPrototypeResult>> {
  "use workflow"
  const { ctx, iteration, parallelBranches } = args
  if (!ctx.linearChannelId)
    throw new Error("Router Mode A Prototype requires ctx.linearChannelId")
  return runAgentWithHook<RouterModeAPrototypeResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 4 Router · Mode A · Proto (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeAPrototypePrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      parallelBranches,
      seq: ctx.logSeq,
      linearChannelId: ctx.linearChannelId,
    }),
    resultSchema: z.toJSONSchema(routerModeAPrototypeResultSchema),
  })
}

// ============================================================
// Mode A — Deep-review invocation (step 8)
//
// Runs after step 7. No inline approval gate (the human gate at the
// prototype loop has already been passed).
// ============================================================

export const routerModeADeepResultSchema = z.discriminatedUnion("verdict", [
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("proceed"),
    findingsPath: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("loop-back"),
    jumpTo: z.enum(["planning", "task-creation"]),
    findingsPath: z.string(),
  }),
])
export type RouterModeADeepResult = z.infer<typeof routerModeADeepResultSchema>

export function buildRouterModeADeepPrompt(args: {
  ticketLabel: string
  pass: number
  parallelBranches: string[]
  seq: number
}): string {
  const { ticketLabel, pass, parallelBranches, seq } = args
  const findingsPath = FILES.deepReviewRouterFindings.path(ticketLabel, pass)
  const fanInBlock = buildFanInMergeStep({
    branches: parallelBranches,
    conflictStrategy: "union",
  })

  return `You are the **Router agent in Mode A — Reviewer-finding routing (deep-review invocation)** for ticket ${ticketLabel} (deep-review pass ${pass}).

# Trigger
Step 7 (Deep Review, parallel) has completed and pushed per-angle / per-area / cross-cutting findings on separate branches. You decide whether to proceed to step 9 (PR) or loop back into the pipeline. The human-approval gate from the prototype loop has already been passed; you do NOT run it again.

${fanInBlock ? `${fanInBlock}\n\n` : ""}` +
`

# What you read
- Current pass findings: every file under \`docs/${ticketLabel}/findings/deep-review/pass-${String(pass).padStart(3, "0")}/\`.
- ALL prior pass findings under \`docs/${ticketLabel}/findings/deep-review/pass-*/\` — needed for oscillation detection.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.tasks.path(ticketLabel)}\`.
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Behavior

**Order of operations.** Step 1 computes the mechanical aggregation verdict. **ALWAYS run step 2 (oscillation analysis) regardless of the verdict** — oscillation across passes is exactly the case where prior-pass context changes the right routing decision.

1. **Routing decision.**

   **BLOCKERs are auto-forced.** Any \`BLOCKER\` finding forces \`verdict: loop-back\` regardless of the disposition pass below. Pick \`jumpTo\` per the root-cause heuristics:
   - \`planning\` — root cause is in prd / ui-design / tech-plan (intent, scope, UX, architecture, or API). The Planning agent re-runs and revises whichever of its three artifacts is at fault.
   - \`task-creation\` — task list miscoped or decomposition wrong, OR the BLOCKER's root cause is in the implementation and a new fix-task needs to be added.

   **SHOULD-FIX and WARNING go through the disposition pass.** For every SHOULD-FIX and WARNING finding across pass-${String(pass).padStart(3, "0")}'s files, read the finding's \`Trigger\` and \`Impact\` lines and assign one of these dispositions independently — your judgment, not the reviewer's tier alone:

   | Disposition | When to use | Downstream effect |
   |---|---|---|
   | \`FIX\` | The trigger is realistic (a human or a deterministic test can reach it on this codepath) AND the impact is observable (user sees a wrong outcome, data is lost, UX breaks). Default for SHOULD-FIX when the reviewer wrote a sharp Trigger / Impact. | Task Creation reads this row and generates a fix-task. |
   | \`DEFER\` | The finding is real but not worth this PR. Either the trigger is sub-100 ms or otherwise not human-reachable, OR the impact is cosmetic / theoretical, OR the fix is a structural rewrite that exceeds the scope of an in-PR patch. | PR agent files an OOS Linear ticket at PR-open time. Mentioned in summary.md "Open WARNINGs / deferred" section. |
   | \`DROP\` | The reviewer over-reached — preference-driven nit, style opinion, or trigger so vague it isn't reproducible. Use sparingly; default to \`DEFER\` when in doubt. | Recorded in router.md with rationale; doesn't surface downstream. |
   | \`PROMOTE-TO-FIX\` | **WARNING only.** The reviewer under-classified a load-bearing concern. Use when the Trigger + Impact, read carefully, are equivalent to SHOULD-FIX or stronger. | Treated as SHOULD-FIX from this point — Task Creation generates a fix-task for it. |

   **Disposition calibration anchors:**
   - A trigger of "two writes within <10 ms on the same button" is NOT human-reachable on a mouse click — it's likely \`DEFER\` (file for shared-infrastructure rewrite) or \`DROP\` if the reviewer didn't show a concrete reproduction path.
   - A trigger of "user double-taps within ~300 ms" IS realistic — \`FIX\` if impact is observable.
   - "Cosmetic flicker" or "theoretical leak" impacts → \`DEFER\` unless the visible duration is multi-second.
   - Test-coverage gaps for already-passing behavior → \`DEFER\` unless the missing test guards a load-bearing acceptance criterion the PR is supposed to enforce.
   - Recurring across passes? The same DEFERred finding showing up in pass N+1 means reviewers feel strongly — re-evaluate (don't auto-DEFER again). They may have sharpened the trigger; promote if so.

   **Verdict from the disposition pass:**
   - Any \`BLOCKER\` (from the auto-force rule above) OR any \`FIX\` / \`PROMOTE-TO-FIX\` disposition → \`verdict: loop-back, jumpTo: task-creation\` (or \`planning\` per BLOCKER root cause).
   - Zero BLOCKER, zero \`FIX\`, zero \`PROMOTE-TO-FIX\` → \`verdict: proceed\`. \`DEFER\` and \`DROP\` rows do NOT block proceed.

   **Disposition table.** Write a \`## Disposition per finding\` section in your router.md with one row per SHOULD-FIX / WARNING finding:

   \`\`\`markdown
   | Finding | Reviewer tier | Disposition | Rationale (1-2 lines) |
   |---|---|---|---|
   | \`security/F-001\` | SHOULD-FIX | DEFER | Trigger needs <10 ms cross-mount race window — not human-reachable on a mouse click. Impact: clipboard occasionally has stale order URL. Filing OOS for shared-hook rewrite. |
   | \`desktop-ux/F-001\` | SHOULD-FIX | FIX | Trigger: user double-taps copy button within ~300 ms — realistic frustrated double-click. Impact: check icon flickers, user sees broken UI. |
   | \`mobile-ux/F-002\` | WARNING | PROMOTE-TO-FIX | Trigger: every order-detail page load on mobile portrait viewport. Impact: 200 ms layout shift; load-bearing CLS metric. |
   | \`simplify/F-003\` | WARNING | DROP | Reviewer flagged \`useCallback\` as "useless" — preference-only; not worth a finding. |
   \`\`\`

   The table is the source of truth Task Creation and the PR agent read from. Don't omit a row for any SHOULD-FIX or WARNING finding — Task Creation will see "no row → treat as FIX" and generate a fix-task you didn't intend.

   BLOCKERs are NOT in the disposition table (they're auto-FIX without judgment). Their root-cause routing lives in the \`## Routing decision\` block below the table.
2. **Oscillation detection (runs on every pass, including loop-back passes).** On pass 1 there are no prior passes — skip this analysis (do NOT include a \`## Position changes vs. prior iterations\` section). On pass 2+, compare findings to prior passes and document position reversals in that section.

   **Persistent-oscillation escalation (hard rule).** Override the step-1 verdict and return \`status: BLOCKED\` when any of:
   - ≥ 3 consecutive loop-backs to the same \`jumpTo\` layer on the same root cause across deep-review passes
   - ≥ 3 reversals on the same finding ID across passes
   - ≥ 5 total deep-review passes without convergence

   The orchestrator will route to Mode B and the human can break the loop with \`raise-cap\` / \`abort\` / \`loop-back\` guidance.
3. Write the router report to \`${findingsPath}\`. Commit and push.
4. Return JSON: \`verdict: proceed\` to advance to PR, or \`verdict: loop-back\` with \`jumpTo\`.

${FINDINGS_FILE_SCHEMA}

${ADVERSARIAL_REVIEW_RULES}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-8-router-mode-a-deep" })}
`
}

export async function runRouterModeADeep(args: {
  ctx: AgentRunContext
  pass: number
  /** Branches the upstream parallel deep-review reviewers pushed; merged in as step 0. */
  parallelBranches: string[]
}): Promise<RunAgentWithHookResult<RouterModeADeepResult>> {
  "use workflow"
  const { ctx, pass, parallelBranches } = args
  return runAgentWithHook<RouterModeADeepResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 8 Router · Mode A · Deep (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeADeepPrompt({
      ticketLabel: ctx.ticketLabel,
      pass,
      parallelBranches,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(routerModeADeepResultSchema),
  })
}

// ============================================================
// Mode B — Error escalation
//
// Triggered by the orchestrator on iteration-cap, BLOCKED routing
// authority, or invariant violation.
// ============================================================

export const routerModeBResultSchema = z.discriminatedUnion("action", [
  z.object({
    status: z.literal("DONE"),
    action: z.literal("raise-cap"),
    additionalIterations: z.number().int().positive(),
    findingsPath: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    action: z.literal("abort"),
    findingsPath: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    action: z.literal("loop-back"),
    jumpTo: z.enum(["planning", "task-creation"]),
    findingsPath: z.string(),
  }),
])
export type RouterModeBResult = z.infer<typeof routerModeBResultSchema>

export function buildRouterModeBPrompt(args: {
  ticketLabel: string
  isoTs: string
  reason: string
  contextBlob: string
  seq: number
  linearChannelId: string
}): string {
  const { ticketLabel, isoTs, reason, contextBlob, seq, linearChannelId } = args
  const findingsPath = FILES.escalationFindings.path(ticketLabel, isoTs)

  return `You are the **Router agent in Mode B — Error escalation** for ticket ${ticketLabel}.

# Trigger
${reason}

# Context
${contextBlob}

# What you read
- Everything you need to write an accurate summary for the human: planning artifacts, recent findings, recent \`logs/\` entries. You have routing-authority privilege to read all logs.

# Behavior

All Linear thread state is managed via the \`external-communications\` CLI (baked into the worker image at \`~/.local/bin/external-communications\`). Session ID is auto-managed via a cached file; you only pass \`--linear-channel-id\` + the per-call args.

1. **Post the escalation question** by running:

   \`\`\`bash
   external-communications create-question-thread \\
     --linear-channel-id ${linearChannelId} \\
     --content "<your terse progress summary + failure + options>"
   \`\`\`

   Stay focused on the failure: don't restate the ticket title or link back to it (the thread is already attached to the ticket), don't recap the whole pipeline. Include just enough context for the human to choose between raise-cap / abort / loop-back. You MAY attach supporting artifacts via the s3-upload MCP, the local-deploy MCP, or the Linear MCP's attachment tools when an attachment genuinely helps that decision — these are separate from \`external-communications\` and don't need any session plumbing.

   Capture the returned \`threadId\` from the CLI's stdout JSON.

2. **Suggest concrete options** in the post:
   - **raise the iteration cap and continue** — suggest an \`additionalIterations\` value.
   - **abort** — give up; the human takes manual control.
   - **loop back** — restart at a specific step.

3. **Block on the human's reply**:

   \`\`\`bash
   external-communications wait-question-thread-or-github-activity \\
     --linear-channel-id ${linearChannelId} \\
     --thread-ids <the-threadId>
   \`\`\`

   The subprocess blocks until the human replies. The CLI handles the bounded-poll retry loop internally — you do NOT poll yourself, you do NOT retry, you do NOT auto-default on any intermediate output. You simply read its stdout once it exits. When the human replies, the CLI emits one JSON object on stdout:

   \`\`\`json
   {"source": "linear", "thread_id": "...", "user_response": "<reply text>", "unresolved_questions": 0}
   \`\`\`

   **Do not invent a default.** If the subprocess is taking long, just keep waiting — humans take minutes. There is no acceptable exit other than reading a real reply from stdout.

4. **Parse the reply** and emit the appropriate \`action\`. **Resolve the Linear thread** with a one-line decision summary:

   \`\`\`bash
   external-communications resolve-question-thread \\
     --linear-channel-id ${linearChannelId} \\
     --thread-id <the-threadId> \\
     --decision-summary "<one-line summary of human's decision>"
   \`\`\`

5. Write your escalation report to \`${findingsPath}\`. Commit and push.

# Output mapping

Every successful return is \`status: DONE\` plus the chosen \`action\`:

| action | meaning | required fields | optional fields |
|---|---|---|---|
| \`raise-cap\` | Orchestrator extends the iteration budget and continues from the failure point. | \`additionalIterations\` (positive integer; pick something proportional to remaining work — typically 20-50) | — |
| \`abort\` | Orchestrator throws \`FatalError\`. All committed work is preserved on the working branch. | — | — |
| \`loop-back\` | Orchestrator restarts at \`jumpTo\`. | \`jumpTo\` ∈ \`planning | task-creation\` | — |

\`status: BLOCKED\` is for the unusual case where you can't even reach the human (e.g., Linear posting fails irrecoverably) — leave that to the orchestrator to handle.

The \`contextBlob\` you received summarizes pipeline state at the time of escalation; cite specifics from it (which step / which agent triggered the cap) when describing the "failure point" to the human.

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "router-mode-b-escalation" })}
`
}

export async function runRouterModeB(args: {
  ctx: AgentRunContext
  isoTs: string
  reason: string
  contextBlob: string
}): Promise<RunAgentWithHookResult<RouterModeBResult>> {
  "use workflow"
  const { ctx, isoTs, reason, contextBlob } = args
  if (!ctx.linearChannelId)
    throw new Error("Router Mode B requires ctx.linearChannelId")
  return runAgentWithHook<RouterModeBResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Router · Mode B · Escalation`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeBPrompt({
      ticketLabel: ctx.ticketLabel,
      isoTs,
      reason,
      contextBlob,
      seq: ctx.logSeq,
      linearChannelId: ctx.linearChannelId,
    }),
    resultSchema: z.toJSONSchema(routerModeBResultSchema),
  })
}
