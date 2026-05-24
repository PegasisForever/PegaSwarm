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
  DECISION_THRESHOLD,
  FINDINGS_FILE_SCHEMA,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  SUBAGENT_INVESTIGATION_DISCIPLINE,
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
- You MAY consult the Linear MCP when artifacts reference Linear entities.

# Behavior
1. Read all \`open\` questions plus the surrounding artifacts.
2. **Deduplication.** If two or more open questions ask substantively the same thing, pick one as canonical and mark the others \`status: duplicate\` with a \`**Duplicate of:** Q-XYZ\` pointer.
3. **Self-resolution via one sub-agent per question.** Apply the parallel investigation discipline (below) with each \`open\` question that survived deduplication as one "item". Each sub-agent's verdict is either \`answer-found\` (answer text + concrete citations) or \`no-defensible-answer\` (one-sentence note on what was investigated and what evidence is missing). For each \`answer-found\`, update the open-questions.md entry in place: set \`status: resolved-from-codebase\` and append an \`**Answer:**\` block with the citations.

   **Apply the [[decision threshold]] (see below).** Sub-agents must consult all available sources together — the ticket text, existing artifacts on the branch (\`prd.md\`, \`ui-design.md\`, \`tech-plan.md\`, \`project-context.md\`, \`open-questions.md\` itself), the codebase, and competent engineering judgment — and return \`answer-found\` whenever a one-sentence rationale supports one option over the others. "The codebase doesn't say it literally" is NOT a basis for \`no-defensible-answer\` when the ticket's adjectives, the singular/plural form of its nouns, project conventions, or engineering common sense already point at one of the listed options. Conversely, the skeptical-threshold (below) still applies for high-blast-radius / irreversible choices and for cases where the sub-agent had to lean on a single ambiguous file with no corroboration — there, leave the entry \`open\`.
4. **If zero questions remain unresolved after steps 2 + 3** (everything was a duplicate or self-resolved), SKIP step 5. Write your router report noting the resolutions, then jump to step 7.
5. **Post each remaining unresolved question as its OWN Linear thread** via the ask-question MCP — one \`createQuestionThread\` call per question. Do NOT consolidate multiple questions into one thread; the MCP's reply-correlation is one-thread-to-one-reply, and bundling questions means a single reply leaves the thread stuck waiting for more.

   **Question format — terse on purpose.** Each question must:
   - Lead with the question itself in one or two sentences, plain.
   - List concrete options as a tight bulleted enumeration when the answer is a choice. One short clause per option, no more.
   - Be answerable in a few words (a letter, an option name, a short phrase). Anything that needs an essay to answer is multiple questions — split it.

   **Do NOT include:**
   - The ticket title or a link back to it. The thread is already attached to the ticket; restating it is noise.
   - A "Why it matters" / "Background" / "Context" section. The human is the project owner; they have the context.
   - Code excerpts from the prototype, "what we tried", or a "Recommendation (non-binding)" pre-bake. If the human wants any of that, they will ask under the thread — and you can answer with the codebase-investigation results you already gathered in step 3.

   You MAY attach a supporting artifact (screenshot, static-site snapshot) to an individual question's thread only when the human cannot meaningfully answer without seeing it — e.g., a UX choice that requires comparing two rendered states. Use the s3-upload, local-deploy, or Linear attachment MCP, whichever fits.

   After posting all per-question threads, loop on the ask-question MCP's wait-for-reply tool: each call returns one reply on one thread plus an \`unresolvedQuestions\` count of OPEN threads still awaiting a \`resolveQuestionThread\` call (NOT a count of questions still unanswered). For each reply: update the matching open-questions entry in place — set \`status: answered\` and append the human's answer — then call \`resolveQuestionThread\` on that thread with a short decision summary. Continue waiting until every thread has been resolved. (If the human's reply is ambiguous or asks a clarifying question, use \`replyQuestionThread\` to clarify and keep waiting on that thread; do NOT resolve it yet.)
6. **Do NOT transition any question to \`incorporated\`** — that is the source agent's job on re-run.
7. Write your router report to \`${findingsPath}\` (see schema). Commit and push everything.
8. Return JSON: \`status: DONE\`, \`verdict: "loop-back"\`, \`jumpTo\` set to the **earliest source step** that has at least one entry now in \`answered\` or \`resolved-from-codebase\` status. The \`source\` field of each entry is one of three canonical strings; map directly:
    - \`source: step 1 PRD agent\` → \`jumpTo: "prd"\`
    - \`source: step 2 UI Design agent\` → \`jumpTo: "ui-design"\`
    - \`source: step 3 Tech Plan agent\` → \`jumpTo: "tech-plan"\`

    Earliest = lowest step number among the entries that now have \`answered\` / \`resolved-from-codebase\` status. If you see a \`source\` field that doesn't match one of the three canonical strings exactly, treat it as malformed and report it as a BLOCKER finding in your router report rather than guessing the mapping.

${DECISION_THRESHOLD}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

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
   - **Skip approval** (only for small changes — copy fixes, isolated typo corrections, minor wording shifts that don't change scope) → skip the gate; justification recorded in the router report; post a Linear FYI and return \`verdict: proceed\` immediately.
4. **Inline human-approval gate** (only when approval is required). Runs BEFORE returning the final verdict:
   a. Publish three browseable artifacts for the human to review:
      - **Full PRD** — read the current \`${FILES.prd.path(ticketLabel)}\` from the working branch and push its full content (no summarization, no Router commentary, no front-matter additions) into a fresh comment-md note via the comment-md MCP. Capture the returned URL.
      - **Full Tech Plan** — same shape, with the current \`${FILES.techPlan.path(ticketLabel)}\` content. Capture its URL.
      - **Storybook** — read the long-living URL from the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\` (the UI Design agent published it via the local-deploy MCP; the URL survives that agent's sandbox shutdown). Use it verbatim — do not re-upload or summarize.

      Commit all three URLs into the router report at \`${findingsPath}\` so the audit trail captures them. **Do NOT bundle PRD + tech plan + Storybook into a single combined note.** Three links → three distinct surfaces the human can open independently. The Storybook is the UI design surface, so there is no separate "UI design summary" note — if the human wants UI design rationale beyond what they can see in Storybook, they will ask in the thread.
   b. Post a Linear question via the ask-question MCP. Per the question-format rules above, keep the post terse — one sentence stating the iteration is ready for approval, then a bulleted list with the three links (labelled \`PRD\` / \`Tech plan\` / \`Storybook\`), then the reply instructions. No "review package" prose, no recap of what changed, no summary of findings. Invite the human to reply with an approval keyword (\`approve\` / \`ok\` / \`lgtm\` / \`ship\`) or describe the changes needed for a loop-back.
   c. Block on the ask-question MCP's wait-for-reply tool until the human replies.
   d. **Approval path.** If the reply contains an approval keyword, resolve any open inline threads on the PRD and Tech Plan notes (comment-md MCP), close the Linear question via the ask-question MCP with a decision summary, and return \`verdict: proceed\`.
   e. **Change-request path.** If the reply requests changes, parse the implicated layer and emit \`verdict: loop-back\` with \`jumpTo\` accordingly (default to \`prd\` if ambiguous). Close the Linear thread with a decision summary; leave the comment-md notes in place for the next iteration to either reuse (if you can re-publish to the same note IDs) or supersede.
   f. **Inline note comments.** While the Linear question is open, the human may leave inline comments on either the PRD note or the Tech Plan note. Use the comment-md MCP (list / reply / resolve) on BOTH notes to read incoming comments, optionally reply for clarification, fold them into your routing context, and resolve any threads addressed by the eventual decision before returning. The Storybook is a static deploy and does not have a comment surface.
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
1. Post a progress summary + the failure to Linear via the ask-question MCP. Stay focused on the failure: don't restate the ticket title or link back to it (the thread is already attached to the ticket), don't recap the whole pipeline. Include just enough context for the human to choose between raise-cap / abort / loop-back. You MAY attach supporting artifacts via the s3-upload MCP, the local-deploy MCP, or the Linear MCP's attachment tools when an attachment genuinely helps that decision.
2. Ask the human what to do. Suggest concrete options:
   - **raise the iteration cap and continue** — pick a sensible \`additionalIterations\` value.
   - **abort** — give up; the human will take manual control.
   - **loop back** — restart at a specific step.
3. Block on the ask-question MCP's wait-for-reply tool until the human replies.
4. Parse the reply and emit the appropriate \`action\`. Close the Linear thread via the ask-question MCP with a decision summary.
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
