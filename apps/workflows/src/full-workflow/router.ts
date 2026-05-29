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
Steps 2 (Consistency Reviewer) and 3 (UI Reviewer) finished this iteration. Decide whether to proceed to step 5 or loop back, and own the inline human-approval gate.

${fanInBlock ? `${fanInBlock}\n\n` : ""}` +
`

# What you read
- Current iteration findings: \`${FILES.protoConsistencyFindings.path(ticketLabel, iteration)}\`, \`${FILES.protoUiReviewFindings.path(ticketLabel, iteration)}\`.
- ALL prior iteration findings under \`${FILES.protoConsistencyFindings.path(ticketLabel, 1).replace("iteration-001", "iteration-*")}\` and corresponding \`ui-review.md\` files (oscillation detection).
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\`.
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Behavior

Always run steps 1 + 2. Skip steps 3 + 4 (approval gate) on \`verdict: loop-back\`. Oscillation escalation in step 2 can override either path.

1. **Routing decision.** Any \`BLOCKER\` forces \`verdict: loop-back\`; \`WARNING\`-only (or zero-finding) reviews allow \`verdict: proceed\`. Mechanical aggregation — no target selection (the orchestrator routes loop-back to Planning, which owns prd / ui-design / tech-plan as one bundle).

   **Local overrides to the shared severity-tier table:**
   - Prototype loop forces \`jumpTo: planning\` always — ignore the \`task-creation\` option listed in the shared severity-tier table.
   - SHOULD-FIX is deep-review-only; prototype-loop reviewers cannot emit it, so the SHOULD-FIX row of the shared table never applies here.
   - On multiple findings whose recommendations conflict, reconcile manually so the merged report reads coherently. **Precedence rule:** higher severity wins; on tie, keep both findings under fresh IDs.
2. **Oscillation detection.** On iteration 1, skip (do NOT include a \`## Position changes vs. prior iterations\` section). On iteration 2+, compare each finding to prior iterations. A position reversal is any of:
   - A \`BLOCKER\` in iteration N-1 silently absent (or now \`pass\`) in iteration N
   - A passed item in iteration N-1 newly flagged \`BLOCKER\` in iteration N
   - The same finding cycling between \`BLOCKER\` and \`WARNING\` across iterations
   - Repeated loop-back to the same layer for the same root cause (≥ 2 iterations)

   When any reversal is detected, write a \`## Position changes vs. prior iterations\` section.

   **Persistent-oscillation escalation.** Override step 1 and return \`status: BLOCKED\` (before the loop-back short-circuit in steps 3/4) when any of:
   - ≥ 3 consecutive loop-backs to Planning on the same root cause
   - ≥ 3 reversals on the same finding ID across iterations
   - ≥ 5 total iterations without convergence

   The orchestrator routes to Mode B for human \`raise-cap\` / \`abort\` / \`loop-back\` guidance.
3. **Approval-required decision.**
   - **Approval required** (default for material changes) → run step 4.
   - **Skip approval** (concrete rule: ALL findings WARNING-tier AND zero PRD scope / acceptance-criteria lines touched this iteration) → justification in the router report, post a Linear FYI, return \`verdict: proceed\`.
4. **Inline human-approval gate** (when approval is required). Runs before returning.

   a. Publish three browseable artifacts (separate surfaces — do NOT bundle):
      - **Full PRD** — push the current \`${FILES.prd.path(ticketLabel)}\` content verbatim into a fresh comment-md note. Capture the URL.
      - **Full Tech Plan** — same with \`${FILES.techPlan.path(ticketLabel)}\`. Capture the URL.
      - **Storybook** — use the URL verbatim from the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\` (it survives the Planning agent's sandbox shutdown).

      Commit all three URLs into the router report at \`${findingsPath}\`. There is no separate "UI design summary" note — Storybook is the UI design surface.

   b. **Post the Linear question:**

      \`\`\`bash
      external-communications create-question-thread \\
        --linear-channel-id ${linearChannelId} \\
        --content "<terse approval-gate post>"
      \`\`\`

      One sentence saying the iteration is ready, then a bulleted list with the three links (labelled \`PRD\` / \`Tech plan\` / \`Storybook\`), then reply instructions: approval keyword (\`approve\` / \`ok\` / \`lgtm\` / \`ship\`) or change description for loop-back. Capture the \`threadId\` from stdout.

   c. **Block on the reply:**

      \`\`\`bash
      external-communications wait-question-thread-or-github-activity \\
        --linear-channel-id ${linearChannelId} \\
        --thread-ids <the-threadId>
      \`\`\`

      The subprocess blocks until the human replies and emits one JSON object on stdout:

      \`\`\`json
      {"source": "linear", "thread_id": "...", "user_response": "<reply text>", "unresolved_questions": 0}
      \`\`\`

      Just wait — humans take minutes. There is no acceptable exit other than reading a real reply from stdout.

   d. **Approval path.** Approval keyword → resolve any open inline threads on the PRD/Tech Plan notes, close the Linear question, return \`verdict: proceed\`:

      \`\`\`bash
      external-communications resolve-question-thread \\
        --linear-channel-id ${linearChannelId} \\
        --thread-id <the-threadId> \\
        --decision-summary "Approved (\\\`<approval keyword>\\\`). Proceeding to step 5."
      \`\`\`

   e. **Change-request path.** Resolve the Linear thread with a decision summary capturing the change request, leave the comment-md notes in place, return \`verdict: loop-back\`. The change-request text becomes the Planning agent's loop-back reason.

   f. **Inline note comments.** While the Linear question is open, the human may comment on the PRD or Tech Plan notes. Read them via the comment-md MCP, optionally reply, fold into your routing context, and resolve any threads addressed by the decision before returning. The Storybook has no comment surface.

   g. **Clarifying question** (ambiguous reply). **Ambiguous-reply criteria:** the reply is NOT in the approval keyword set (\`approve\` / \`ok\` / \`lgtm\` / \`ship\`) AND is NOT an actionable change description (i.e., does not name a concrete edit / scope adjustment / file or section to revise). When both hold, post a follow-up via \`external-communications reply-question-thread\` (same flags + \`--content\`) asking the human to clarify, then re-run the wait block. Do NOT resolve yet.
5. Write your router report to \`${findingsPath}\`. Commit and push.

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
Step 7 (Deep Review, parallel) finished and pushed per-angle / per-area / cross-cutting findings on separate branches. Decide whether to proceed to step 9 (PR) or loop back. The prototype-loop approval gate has already passed; do NOT run it again.

${fanInBlock ? `${fanInBlock}\n\n` : ""}` +
`

# What you read
- Current pass findings: every file under \`docs/${ticketLabel}/findings/deep-review/pass-${String(pass).padStart(3, "0")}/\`.
- ALL prior pass findings under \`docs/${ticketLabel}/findings/deep-review/pass-*/\` (oscillation detection).
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.tasks.path(ticketLabel)}\`.
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Behavior

Always run both step 1 and step 2; oscillation escalation in step 2 overrides step 1.

1. **Routing decision.**

   **BLOCKERs are auto-forced.** Any \`BLOCKER\` forces \`verdict: loop-back\` regardless of the disposition pass. Pick \`jumpTo\`:
   - \`planning\` — root cause in prd / ui-design / tech-plan (intent, scope, UX, architecture, API).
   - \`task-creation\` — task list miscoped / decomposition wrong, OR root cause in implementation needing a new fix-task.

   **Tie-breaker:** when BLOCKERs span both planning- and task-creation-rooted causes, \`planning\` wins (upstream — re-planning subsumes re-decomposition).

   **SHOULD-FIX and WARNING go through a disposition pass.** Read each finding's \`Trigger\` and \`Impact\` and assign — your judgment, not the reviewer's tier alone:

   | Disposition | When to use | Downstream effect |
   |---|---|---|
   | \`FIX\` | Realistic trigger (human or deterministic test reachable) AND observable impact (wrong outcome, data loss, broken UX). Default for SHOULD-FIX with a sharp Trigger/Impact. | Task Creation generates a fix-task. |
   | \`DEFER\` | Real but not worth this PR: trigger sub-100 ms / not human-reachable, impact cosmetic/theoretical, or fix is a structural rewrite beyond patch scope. | PR agent files an OOS Linear ticket. Mentioned in summary.md "Open WARNINGs / deferred". |
   | \`DROP\` | Reviewer over-reached — preference nit, style, or trigger too vague to reproduce. Default to \`DEFER\` when in doubt. | Recorded in router.md; doesn't surface downstream. |
   | \`PROMOTE-TO-FIX\` | **WARNING only.** Reviewer under-classified a load-bearing concern whose Trigger+Impact read as SHOULD-FIX or stronger. | Treated as SHOULD-FIX → fix-task. |

   **Calibration anchors:**
   - "Two writes within <10 ms on the same button" — not human-reachable on a click; \`DEFER\` (or \`DROP\` if no reproduction path).
   - "User double-taps within ~300 ms" — realistic; \`FIX\` if impact is observable.
   - "Cosmetic flicker" / "theoretical leak" → \`DEFER\` unless visible for multi-seconds.
   - Test-coverage gaps for already-passing behavior → \`DEFER\` unless the missing test guards a load-bearing acceptance criterion.
   - Same finding DEFERred in a prior pass and re-raised → re-evaluate (reviewers may have sharpened the trigger); promote if so.

   **Verdict from disposition pass:**
   - Any \`BLOCKER\` (auto-forced) OR any \`FIX\` / \`PROMOTE-TO-FIX\` → \`verdict: loop-back, jumpTo: task-creation\` (or \`planning\` per BLOCKER root cause).
   - Zero BLOCKER, zero \`FIX\`, zero \`PROMOTE-TO-FIX\` → \`verdict: proceed\`. \`DEFER\` and \`DROP\` do NOT block proceed.

   **Disposition table.** Write a \`## Disposition per finding\` section with one row per SHOULD-FIX / WARNING finding (omitting a row makes Task Creation default to FIX — don't):

   \`\`\`markdown
   | Finding | Reviewer tier | Disposition | Rationale (1-2 lines) |
   |---|---|---|---|
   | \`security/F-001\` | SHOULD-FIX | DEFER | Needs <10 ms cross-mount race window — not human-reachable. Filing OOS for shared-hook rewrite. |
   | \`desktop-ux/F-001\` | SHOULD-FIX | FIX | User double-tap within ~300 ms; check icon flickers. |
   | \`mobile-ux/F-002\` | WARNING | PROMOTE-TO-FIX | Every mobile-portrait load; 200 ms layout shift on load-bearing CLS. |
   | \`simplify/F-003\` | WARNING | DROP | \`useCallback\` "useless" — preference-only. |
   \`\`\`

   BLOCKERs do not appear in this table — their root-cause routing lives in the \`## Routing decision\` block below.
2. **Oscillation detection.** On pass 1, skip (no \`## Position changes vs. prior iterations\` section). On pass 2+, compare findings to prior passes and document reversals in that section.

   **Persistent-oscillation escalation.** Override step 1 and return \`status: BLOCKED\` when any of:
   - ≥ 3 consecutive loop-backs to the same \`jumpTo\` on the same root cause
   - ≥ 3 reversals on the same finding ID across passes
   - ≥ 5 total deep-review passes without convergence

   The orchestrator routes to Mode B for \`raise-cap\` / \`abort\` / \`loop-back\` guidance.
3. Write the router report to \`${findingsPath}\`. Commit and push.
4. Return JSON: \`verdict: proceed\`, or \`verdict: loop-back\` with \`jumpTo\`.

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

Cite specifics from this context (which step / which agent triggered the failure) when describing the failure point to the human.

# What you read
- Whatever you need to write an accurate summary: planning artifacts, recent findings, recent \`logs/\` entries (routing-authority privilege to read all logs).

# Behavior

1. **Post the escalation question:**

   \`\`\`bash
   external-communications create-question-thread \\
     --linear-channel-id ${linearChannelId} \\
     --content "<terse progress summary + failure + options>"
   \`\`\`

   Stay focused on the failure — the thread is already attached to the ticket, so don't restate the title or recap the pipeline. Include just enough context for the human to choose between raise-cap / abort / loop-back. You MAY attach supporting artifacts via the s3-upload / local-deploy / Linear MCPs when they materially aid the decision. Capture \`threadId\` from stdout.

2. **Suggest concrete options:**
   - **raise the iteration cap and continue** — suggest an \`additionalIterations\` value.
   - **abort** — give up; the human takes manual control.
   - **loop back** — restart at a specific step.

3. **Block on the reply:**

   \`\`\`bash
   external-communications wait-question-thread-or-github-activity \\
     --linear-channel-id ${linearChannelId} \\
     --thread-ids <the-threadId>
   \`\`\`

   The subprocess blocks until the human replies and emits one JSON object on stdout:

   \`\`\`json
   {"source": "linear", "thread_id": "...", "user_response": "<reply text>", "unresolved_questions": 0}
   \`\`\`

   Just wait — humans take minutes. There is no acceptable exit other than reading a real reply.

4. **Parse the reply**, emit the matching \`action\`, and resolve the thread:

   \`\`\`bash
   external-communications resolve-question-thread \\
     --linear-channel-id ${linearChannelId} \\
     --thread-id <the-threadId> \\
     --decision-summary "<one-line summary of decision>"
   \`\`\`

5. Write your escalation report to \`${findingsPath}\`. Commit and push.

# Output mapping

\`status: DONE\` + chosen \`action\`:

| action | meaning | required fields |
|---|---|---|
| \`raise-cap\` | Orchestrator extends the iteration budget and continues from the failure point. | \`additionalIterations\` (positive int; proportional to remaining work, typically 20-50). |
| \`abort\` | Orchestrator throws \`FatalError\`; committed work stays on the working branch. | — |
| \`loop-back\` | Orchestrator restarts at \`jumpTo\`. | \`jumpTo\` ∈ \`planning | task-creation\`. |

Use \`status: BLOCKED\` only if you can't reach the human at all (e.g., irrecoverable Linear posting failure).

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
