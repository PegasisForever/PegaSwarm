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
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Router (steps 6 + 10) — single agent, three modes.
//
// Mode A — Question handling: triggered when open-questions.md has open entries.
// Mode B — Reviewer-finding routing: triggered after steps 4+5 (prototype) or
//          after step 9 (deep-review). Prototype invocation also owns the
//          inline human-approval gate.
// Mode C — Error escalation: triggered on iteration cap, BLOCKED routing
//          authority, or invariant violation.
//
// All three modes return through the same agentRun primitive but use
// mode-specific prompts and result schemas; the workflow file picks the
// runRouterModeX helper that matches the trigger.
// ============================================================

// ============================================================
// Mode A
// ============================================================

export const routerModeAResultSchema = z.object({
  status: z.literal("DONE"),
  verdict: z.literal("loop-back"),
  jumpTo: z.enum(["prd", "ui-design", "tech-plan"]),
  findingsPath: z.string(),
})
export type RouterModeAResult = z.infer<typeof routerModeAResultSchema>

export function buildRouterModeAPrompt(args: {
  ticketLabel: string
  iteration: number
  seq: number
}): string {
  const { ticketLabel, iteration, seq } = args
  const findingsPath = FILES.protoRouterFindings.path(ticketLabel, iteration)

  return `You are the **Router agent in Mode A — Question handling** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# Trigger
\`${FILES.openQuestions.path(ticketLabel)}\` has at least one entry with \`status: open\`.

# What you read
- \`${FILES.openQuestions.path(ticketLabel)}\` (full file)
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present)
- The full codebase (you are permitted to explore freely)
- Any \`logs/\` entries you need (routing-authority privilege; pure reviewers cannot but you can)
- You MAY consult \`linear_get_issue\` / \`linear_list_comments\` / \`linear_get_project\` / \`linear_get_milestone\` / \`linear_get_document\` when artifacts reference Linear entities.

# Behavior
1. Read all \`open\` questions plus the surrounding artifacts.
2. **Deduplication.** If two or more open questions ask substantively the same thing, pick one as canonical and mark the others \`status: duplicate\` with a \`**Duplicate of:** Q-XYZ\` pointer.
3. **Codebase self-resolution.** For each remaining \`open\` question, attempt to answer by reading existing code. You MAY consult \`context7_resolve-library-id\` + \`context7_query-docs\` for external-library behavior. If determinable, update the entry in place: set \`status: resolved-from-codebase\` and append an \`**Answer:**\` block citing the evidence.
4. **If zero questions remain unresolved after steps 2 + 3** (everything was a duplicate or self-resolved), SKIP steps 5-7. Write your router report noting the resolutions, then jump to step 8.
5. Consolidate the remaining unresolved questions into a SINGLE Linear thread:
   - Post via \`ask-question_createQuestionThread\` with proper context and codebase pointers so the human can answer with minimal back-and-forth.
   - You MAY attach supporting artifacts via \`s3-upload_upload_file\` (or \`local-deploy_allocate_subpath\` + \`local-deploy_upload_website\` for a static-site snapshot), or \`linear_create_attachment\` / \`linear_prepare_attachment_upload\` + \`linear_create_attachment_from_upload\` when attaching directly to a Linear entity.
   - Block on \`ask-question_waitQuestionThread\` until the human responds.
6. For each remaining entry, update in place: set \`status: answered\` and append the human's answer.
7. Close the Linear thread via \`ask-question_resolveQuestionThread\` with a decision summary.
8. **Do NOT transition any question to \`incorporated\`** — that is the source agent's job on re-run.
9. Write your router report to \`${findingsPath}\` (see schema). Commit and push everything.
10. Return JSON: \`status: DONE\`, \`verdict: "loop-back"\`, \`jumpTo\` set to the **earliest source step** that has at least one entry now in \`answered\` or \`resolved-from-codebase\` status. The \`source\` field of each entry is one of three canonical strings; map directly:
    - \`source: step 1 PRD agent\` → \`jumpTo: "prd"\`
    - \`source: step 2 UI Design agent\` → \`jumpTo: "ui-design"\`
    - \`source: step 3 Tech Plan agent\` → \`jumpTo: "tech-plan"\`

    Earliest = lowest step number among the entries that now have \`answered\` / \`resolved-from-codebase\` status. If you see a \`source\` field that doesn't match one of the three canonical strings exactly, treat it as malformed and report it as a BLOCKER finding in your router report rather than guessing the mapping.

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-6-router-mode-a" })}
`
}

export async function runRouterModeA(args: {
  ctx: AgentRunContext
  iteration: number
}): Promise<RunAgentWithHookResult<RouterModeAResult>> {
  "use workflow"
  const { ctx, iteration } = args
  return runAgentWithHook<RouterModeAResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 6 Router · Mode A · Question handling (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeAPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(routerModeAResultSchema),
  })
}

// ============================================================
// Mode B — Prototype invocation (step 6)
//
// Runs after steps 4 + 5 (prototype reviewers). Owns the inline
// human-approval gate before returning a final verdict.
// ============================================================

export const routerModeBPrototypeResultSchema = z.discriminatedUnion(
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
      jumpTo: z.enum(["prd", "ui-design", "tech-plan"]),
      findingsPath: z.string(),
    }),
  ],
)
export type RouterModeBPrototypeResult = z.infer<
  typeof routerModeBPrototypeResultSchema
>

export function buildRouterModeBPrototypePrompt(args: {
  ticketLabel: string
  iteration: number
  seq: number
}): string {
  const { ticketLabel, iteration, seq } = args
  const findingsPath = FILES.protoRouterFindings.path(ticketLabel, iteration)

  return `You are the **Router agent in Mode B — Reviewer-finding routing (prototype invocation)** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# Trigger
Steps 4 (Consistency Reviewer) and 5 (UI Reviewer) have both produced findings on this iteration. You decide whether to proceed to step 7 or loop back into the prototype loop, AND you OWN the inline human-approval gate.

# What you read
- Current iteration findings:
  - \`${FILES.protoConsistencyFindings.path(ticketLabel, iteration)}\`
  - \`${FILES.protoUiReviewFindings.path(ticketLabel, iteration)}\`
- ALL prior iteration findings under \`${FILES.protoConsistencyFindings.path(ticketLabel, 1).replace("iteration-001", "iteration-*")}\` and corresponding \`ui-review.md\` files — needed for oscillation detection.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\`.
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Behavior

**Order of operations.** Do step 1 first. If it produces \`verdict: loop-back\`, SKIP steps 2-4 and emit the loop-back immediately (no oscillation analysis, no approval gate). Only when step 1 would yield \`verdict: proceed\` do you continue to step 2 (oscillation), step 3 (approval-required decision), and possibly step 4 (the inline gate).

1. **Routing decision.**
   - **Aggregation rule (hard).** Any \`BLOCKER\` finding forces \`verdict: loop-back\`. Only \`WARNING\`-only (or zero-finding) reviews allow \`verdict: proceed\`. This is mechanical — no judgment.
   - **\`jumpTo\` selection (judgment).** When the aggregation rule produces \`loop-back\` and reviewers point at different layers, decide which layer is at fault by weighing severity, scope, and reversibility. There's no fixed precedence among \`prd\` / \`ui-design\` / \`tech-plan\`; pick the one closest to the root cause.
2. **Oscillation detection.** On iteration 1 there are no prior iterations — skip this step entirely (do NOT include a \`## Position changes vs. prior iterations\` section in your report).

   On iteration 2 or later: compare each finding in the current iteration to the same point across prior iterations. A position reversal is any of:
   - A \`BLOCKER\` in iteration N-1 that is silently absent (or now \`pass\`) in iteration N
   - A passed item in iteration N-1 that is newly flagged \`BLOCKER\` in iteration N
   - The same finding cycling between \`BLOCKER\` and \`WARNING\` across iterations
   - Repeated loop-back to the same layer for the same root cause (≥ 3 iterations)

   When any reversal is detected, write a \`## Position changes vs. prior iterations\` section in your router report (schema below). Persistent oscillation (≥ 3 reversals on the same point, or ≥ 3 loop-backs to the same layer for the same root cause) should bias you toward returning \`status: BLOCKED\` so the orchestrator escalates via Router Mode C, rather than continuing the loop.
3. **Approval-required decision.** Decide whether human approval is required before proceeding to step 7:
   - **Approval required** (default for material changes) → run the inline human-approval gate (step 4 below) before returning the verdict.
   - **Skip approval** (only for small changes — copy fixes, isolated typo corrections, minor wording shifts that don't change scope) → skip the gate; justification recorded in the router report; post a Linear FYI via \`linear_save_comment\` and return \`verdict: proceed\` immediately.
4. **Inline human-approval gate** (only when approval is required). Runs BEFORE returning the final verdict:
   a. Create a markdown note via \`comment-md_create_note\` containing the PRD, the UI design summary, the **long-living Storybook URL** (read it from the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\` — the UI Design agent published it via \`local-deploy_upload_website\` and the URL survives that agent's sandbox shutdown), the tech plan, and your own router report. Commit the note URL into the router report at \`${findingsPath}\`.
   b. Post a Linear question via \`ask-question_createQuestionThread\` linking to the note. Invite the human to reply with an approval keyword (\`approve\` / \`ok\` / \`lgtm\` / \`ship\`) or describe the changes needed for a loop-back.
   c. Block on \`ask-question_waitQuestionThread\` until the human replies.
   d. **Approval path.** If the reply contains an approval keyword, resolve any open threads on the note via \`comment-md_resolve_thread\`, close the Linear question via \`ask-question_resolveQuestionThread\` with a decision summary, and return \`verdict: proceed\`.
   e. **Change-request path.** If the reply requests changes, parse the implicated layer and emit \`verdict: loop-back\` with \`jumpTo\` accordingly (default to \`prd\` if ambiguous). Close the Linear thread with a decision summary via \`ask-question_resolveQuestionThread\`; leave the comment-md note in place for the next iteration to update.
   f. **Inline note comments.** While the Linear question is open, the human may leave inline comments on the note. Read them via \`comment-md_list_comments\`, optionally reply via \`comment-md_reply_to_thread\` for clarification, and fold them into your routing context. Resolve any threads addressed by the eventual decision via \`comment-md_resolve_thread\` before returning.
5. Write your router report to \`${findingsPath}\`. Commit and push everything.

${FINDINGS_FILE_SCHEMA}

${ADVERSARIAL_REVIEW_RULES}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-6-router-mode-b-proto" })}
`
}

export async function runRouterModeBPrototype(args: {
  ctx: AgentRunContext
  iteration: number
}): Promise<RunAgentWithHookResult<RouterModeBPrototypeResult>> {
  "use workflow"
  const { ctx, iteration } = args
  return runAgentWithHook<RouterModeBPrototypeResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 6 Router · Mode B · Proto (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeBPrototypePrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(routerModeBPrototypeResultSchema),
  })
}

// ============================================================
// Mode B — Deep-review invocation (step 10)
//
// Runs after step 9. No inline approval gate (the human gate at the
// prototype loop has already been passed).
// ============================================================

export const routerModeBDeepResultSchema = z.discriminatedUnion("verdict", [
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("proceed"),
    findingsPath: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("loop-back"),
    jumpTo: z.enum(["prd", "ui-design", "tech-plan", "task-creation"]),
    findingsPath: z.string(),
  }),
])
export type RouterModeBDeepResult = z.infer<typeof routerModeBDeepResultSchema>

export function buildRouterModeBDeepPrompt(args: {
  ticketLabel: string
  pass: number
  seq: number
}): string {
  const { ticketLabel, pass, seq } = args
  const findingsPath = FILES.deepReviewRouterFindings.path(ticketLabel, pass)

  return `You are the **Router agent in Mode B — Reviewer-finding routing (deep-review invocation)** for ticket ${ticketLabel} (deep-review pass ${pass}).

# Trigger
Step 9 (Deep Review, parallel) has completed and all per-angle / per-area / cross-cutting findings have been merged onto the current branch. You decide whether to proceed to step 11 (PR) or loop back into the pipeline. The human-approval gate from the prototype loop has already been passed; you do NOT run it again.

# What you read
- Current pass findings: every file under \`docs/${ticketLabel}/findings/deep-review/pass-${String(pass).padStart(3, "0")}/\`.
- ALL prior pass findings under \`docs/${ticketLabel}/findings/deep-review/pass-*/\` — needed for oscillation detection.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.tasks.path(ticketLabel)}\`.
- Any \`logs/\` entries you find useful (routing-authority privilege).

# Behavior
1. **Routing decision.**
   - **Aggregation rule (hard).** Any \`BLOCKER\` finding forces \`verdict: loop-back\`. Only \`WARNING\`-only (or zero-finding) reviews allow \`verdict: proceed\`. This is mechanical — no judgment.
   - **\`jumpTo\` candidates when looping back:**
     - \`prd\` — intent / scope unclear or wrong.
     - \`ui-design\` — UX problem.
     - \`tech-plan\` — architecture / API problem.
     - \`task-creation\` — task list miscoped or decomposition wrong. **Also use this for BLOCKERs whose root cause is in the implementation** — the task list needs to gain a fix-task that addresses the finding (the implementation loop at steps 8a/8b then picks up that task).
2. **Oscillation detection.** On pass 1 there are no prior passes — skip this step entirely (do NOT include a \`## Position changes vs. prior iterations\` section). On pass 2+, compare findings to prior passes; document position reversals in that section. Persistent oscillation (≥ 3 reversals on the same point, or ≥ 3 loop-backs to the same layer for the same root cause) should bias you toward returning \`status: BLOCKED\` so the orchestrator escalates via Router Mode C.
3. Write the router report to \`${findingsPath}\`. Commit and push.
4. Return JSON: \`verdict: proceed\` to advance to PR, or \`verdict: loop-back\` with \`jumpTo\`.

${FINDINGS_FILE_SCHEMA}

${ADVERSARIAL_REVIEW_RULES}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-10-router-mode-b-deep" })}
`
}

export async function runRouterModeBDeep(args: {
  ctx: AgentRunContext
  pass: number
}): Promise<RunAgentWithHookResult<RouterModeBDeepResult>> {
  "use workflow"
  const { ctx, pass } = args
  return runAgentWithHook<RouterModeBDeepResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 10 Router · Mode B · Deep (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeBDeepPrompt({
      ticketLabel: ctx.ticketLabel,
      pass,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(routerModeBDeepResultSchema),
  })
}

// ============================================================
// Mode C — Error escalation
//
// Triggered by the orchestrator on iteration-cap, BLOCKED routing
// authority, or invariant violation.
// ============================================================

export const routerModeCResultSchema = z.discriminatedUnion("action", [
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
    jumpTo: z.enum(["prd", "ui-design", "tech-plan", "task-creation"]),
    findingsPath: z.string(),
  }),
])
export type RouterModeCResult = z.infer<typeof routerModeCResultSchema>

export function buildRouterModeCPrompt(args: {
  ticketLabel: string
  isoTs: string
  reason: string
  contextBlob: string
  seq: number
}): string {
  const { ticketLabel, isoTs, reason, contextBlob, seq } = args
  const findingsPath = FILES.escalationFindings.path(ticketLabel, isoTs)

  return `You are the **Router agent in Mode C — Error escalation** for ticket ${ticketLabel}.

# Trigger
${reason}

# Context
${contextBlob}

# What you read
- Everything you need to write an accurate summary for the human: planning artifacts, recent findings, recent \`logs/\` entries. You have routing-authority privilege to read all logs.

# Behavior
1. Post a progress summary + the failure to Linear via \`ask-question_createQuestionThread\`. Include enough context that the human can decide what to do. You MAY attach supporting artifacts using \`s3-upload_upload_file\`, \`local-deploy_upload_website\`, or \`linear_create_attachment\`.
2. Ask the human what to do. Suggest concrete options:
   - **raise the iteration cap and continue** — pick a sensible \`additionalIterations\` value.
   - **abort** — give up; the human will take manual control.
   - **loop back** — restart at a specific step.
3. Block on \`ask-question_waitQuestionThread\` until the human replies.
4. Parse the reply and emit the appropriate \`action\`. Close the Linear thread via \`ask-question_resolveQuestionThread\` with a decision summary.
5. Write your escalation report to \`${findingsPath}\`. Commit and push.

# Output mapping

Every successful return is \`status: DONE\` plus the chosen \`action\`:

| action | meaning | required fields | optional fields |
|---|---|---|---|
| \`raise-cap\` | Orchestrator extends the iteration budget and continues from the failure point. | \`additionalIterations\` (positive integer; pick something proportional to remaining work — typically 20-50) | — |
| \`abort\` | Orchestrator throws \`FatalError\`. All committed work is preserved on the working branch. | — | — |
| \`loop-back\` | Orchestrator restarts at \`jumpTo\`. | \`jumpTo\` ∈ \`prd | ui-design | tech-plan | task-creation\` | — |

\`status: BLOCKED\` is for the unusual case where you can't even reach the human (e.g., Linear posting fails irrecoverably) — leave that to the orchestrator to handle.

The \`contextBlob\` you received summarizes pipeline state at the time of escalation; cite specifics from it (which step / which agent triggered the cap) when describing the "failure point" to the human.

${FINDINGS_FILE_SCHEMA}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "router-mode-c-escalation" })}
`
}

export async function runRouterModeC(args: {
  ctx: AgentRunContext
  isoTs: string
  reason: string
  contextBlob: string
}): Promise<RunAgentWithHookResult<RouterModeCResult>> {
  "use workflow"
  const { ctx, isoTs, reason, contextBlob } = args
  return runAgentWithHook<RouterModeCResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Router · Mode C · Escalation`,
    hookKey: ctx.hookKey,
    prompt: buildRouterModeCPrompt({
      ticketLabel: ctx.ticketLabel,
      isoTs,
      reason,
      contextBlob,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(routerModeCResultSchema),
  })
}
