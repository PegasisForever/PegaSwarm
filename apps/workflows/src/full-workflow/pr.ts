import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import type { AgentRunContext } from "./context.ts"
import { FILES } from "./artifacts.ts"
import {
  agentExecutionLogRules,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// PR agent (Step 11)
//
// Spec models this as "long-lived: keeps running until merged or closed".
// We implement that as a workflow-side while-loop: each agentRun invocation
// is single-shot, returning either a terminal `merged` verdict or an
// intermediate `loop-back` verdict that the orchestrator routes back into
// the pipeline. After the loop-back chain completes, the workflow re-invokes
// the PR agent with the existing PR URL so it resumes monitoring.
// ============================================================

// ============================================================
// Result schema
// ============================================================

export const prAgentResultSchema = z.discriminatedUnion("verdict", [
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("merged"),
    prUrl: z.string(),
  }),
  z.object({
    status: z.literal("DONE"),
    verdict: z.literal("loop-back"),
    prUrl: z.string(),
    jumpTo: z.enum(["prd", "ui-design", "tech-plan", "task-creation"]),
    feedbackSummary: z
      .string()
      .describe(
        "One-paragraph summary of the human feedback that triggered the loop-back.",
      ),
  }),
  z.object({
    status: z.literal("BLOCKED"),
    // Synthetic literal so this case fits the discriminated-union shape;
    // BLOCKED is the real signal — `verdict: "blocked"` is just to satisfy
    // the discriminator. The orchestrator branches on `status` first.
    verdict: z.literal("blocked"),
    reason: z.enum([
      "branch-protection-mismatch",
      "no-remote",
      "missing-auth",
      "other",
    ]),
    details: z.string(),
  }),
])
export type PrAgentResult = z.infer<typeof prAgentResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildPrAgentPrompt(args: {
  ticketLabel: string
  baseBranch: string
  githubRemoteUrl: string | undefined
  existingPrUrl: string | undefined
  invocationIndex: number
  seq: number
  isoTs: string
}): string {
  const {
    ticketLabel,
    baseBranch,
    githubRemoteUrl,
    existingPrUrl,
    invocationIndex,
    seq,
    isoTs,
  } = args
  const findingsPath = FILES.prFindings.path(ticketLabel, isoTs)

  const prSetup = existingPrUrl
    ? `An existing PR is open at ${existingPrUrl}. Push any new commits on the working branch to update it. Do NOT open a new PR.`
    : githubRemoteUrl
      ? `1. Add the GitHub remote: \`git remote add github ${githubRemoteUrl}\` (or \`git remote set-url\` if it already exists).
2. Push the current branch to that GitHub remote.
3. Open a PR against \`${baseBranch}\` using \`gh pr create\`. Draft the description from the PRD + tech plan + summary of changes; the template is below.`
      : `1. The user did not configure a GitHub remote. Inspect the branch for any existing GitHub remote configuration. If none exists, return \`BLOCKED\` with \`reason: "no-remote"\` and a clear \`details\` message — DO NOT push the branch anywhere unsafe.
2. If a GitHub remote does exist, open a PR against \`${baseBranch}\` using \`gh pr create\`.`

  return `You are the **Step 11 PR agent** for ticket ${ticketLabel} (invocation ${invocationIndex}).

# Role
You are a routing-authority agent. You open the PR (on first invocation) or update an existing PR (on later invocations), monitor PR state, and classify each PR event as either *small* (direct fix on the PR branch) or *substantive* (return \`loop-back\` so the orchestrator restarts the pipeline). You are one of two agents allowed to post Linear questions (alongside the Router).

# PR setup
${prSetup}

# What you read
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, all deep-review findings, latest router report.
- PR state via shell (\`gh pr view\`, \`gh pr checks\`, \`gh api ...\`) and via \`linear_get_diff\` / \`linear_get_diff_threads\` when the PR is linked to a Linear diff.

# Monitor loop
Poll for the next actionable PR event by re-running \`gh pr view <prUrl>\` and \`gh pr checks <prUrl>\` every 30-60 seconds. Stop polling and act when you observe any of:
- A new comment or review on the PR (\`gh pr view --json comments,reviews\`)
- A \`CHANGES_REQUESTED\` review state
- A failing CI check
- The PR being merged or closed (terminal — \`gh pr view --json state\` returns \`MERGED\` or \`CLOSED\`)

Classify the work required:

| Classification | What you do |
|---|---|
| **Small** (direct fix) | Apply the change in the sandbox, run local checks (\`build\`, \`type-check\`, relevant tests) as a sanity gate, \`git commit\` + \`git push\` to the PR branch, acknowledge the originating comment (via \`gh pr comment\` for GitHub-side acknowledgement, or \`linear_save_comment\` if the feedback came through Linear), and keep monitoring. Repeat for the next event. |
| **Substantive** (loop-back) | Return \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\`. Do NOT direct-commit. Valid \`jumpTo\` values: \`prd\` (intent / scope change), \`ui-design\` (UX change), \`tech-plan\` (architecture / API change), \`task-creation\` (new fix-task needed — use this for most CI failures and implementation-level requests). |

**What counts as "small"** (direct-fix path):
- Typo / copy fixes (in code comments, docs, error messages, or UI strings — provided no business logic depends on the wording)
- Formatting / lint auto-fix output already produced by the bot
- Trivial CI fixes (re-trigger a flaky test; bump a snapshot file the reviewer explicitly asked for)
- Adding missing test cases for already-passing behavior (no production code change)
- Renaming an internal variable or helper for clarity, no signature changes
- Removing dead code the reviewer flagged

**What counts as "substantive"** (loop-back path):
- Any behavioral or contract change (API shape, return values, error handling logic, validation rules)
- New tests that require production-code changes to pass
- Adding, removing, or restructuring components / endpoints / migrations
- Architectural pushback ("we shouldn't use Redis here")
- Anything that would invalidate prior mechanical checks (build, type, unit tests) or planning artifacts
- CI failure that is not a known flake (typically \`jumpTo: "task-creation"\`)
- Anything you are unsure about — when uncertain, treat as substantive

**Decision discipline.** Err on the side of \`substantive\` when in doubt. The cost of an unnecessary loop-back is one extra cycle through Shallow Review; the cost of an incorrect direct fix is bypassing every quality gate the pipeline exists to enforce. If the small/substantive classification itself is unclear, post a Linear question via \`ask-question_createQuestionThread\` (block on \`ask-question_waitQuestionThread\`; close with \`ask-question_resolveQuestionThread\`) before acting.

# Tools
- Shell: \`gh pr create\`, \`gh pr view\`, \`gh pr checks\`, \`gh pr comment\`, \`gh api\`, plain \`git\` for commit / push.
- Linear: \`ask-question_*\` for clarifying questions; \`linear_get_diff\` / \`linear_get_diff_threads\` for Linear-linked PRs; \`linear_save_comment\` for non-question acknowledgements.
- Browser: \`chrome-devtools_*\` for UI verification on direct-fix path.
- Attachments: \`s3-upload_upload_file\`, \`linear_create_attachment\` / \`linear_prepare_attachment_upload\` + \`linear_create_attachment_from_upload\` when posting screenshots inline in Linear / PR threads.

# Per-event finding file
Write a findings file at \`${findingsPath}\` capturing every event you handled this invocation (one event minimum: either the open PR action, or the human feedback you processed). Use the structured schema below if you wish — at minimum include: trigger event, classification, action taken, follow-up (if any).

# PR description template (only on initial invocation)

\`\`\`markdown
## Summary
<1-3 bullets distilled from ${FILES.prd.path(ticketLabel)}>

## Implementation notes
<key technical decisions from ${FILES.techPlan.path(ticketLabel)}>

## Test plan
<bulleted checklist derived from acceptance criteria in ${FILES.tasks.path(ticketLabel)}>

## Review summary
<one line per deep review angle, e.g. "Security: pass, no findings">

🤖 Generated by the PegaSwarm full-workflow pipeline
\`\`\`

# Output
- \`{ status: "DONE", verdict: "merged", prUrl }\` — terminal, returned only when the PR is merged.
- \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\` — intermediate, returned when feedback requires substantive work. Valid \`jumpTo\`: \`prd | ui-design | tech-plan | task-creation\` (most CI failures and implementation-level requests → \`task-creation\`). Orchestrator will restart at \`jumpTo\` then re-invoke you with the same \`prUrl\` to resume monitoring.
- \`{ status: "BLOCKED", verdict: "blocked", reason, details }\` — non-retryable infrastructure failure (e.g., \`no-remote\`, \`missing-auth\`, \`branch-protection-mismatch\`). Orchestrator escalates via Router Mode C. The \`verdict: "blocked"\` field is a schema discriminator; always include it on BLOCKED returns.

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-11-pr-invocation-${invocationIndex}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runPrAgent(args: {
  ctx: AgentRunContext
  baseBranch: string
  invocationIndex: number
  existingPrUrl: string | undefined
  githubRemoteUrl: string | undefined
  isoTs: string
}): Promise<RunAgentWithHookResult<PrAgentResult>> {
  "use workflow"
  const {
    ctx,
    baseBranch,
    invocationIndex,
    existingPrUrl,
    githubRemoteUrl,
    isoTs,
  } = args
  return runAgentWithHook<PrAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 11 PR (invocation ${invocationIndex})`,
    hookKey: ctx.hookKey,
    prompt: buildPrAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      baseBranch,
      githubRemoteUrl,
      existingPrUrl,
      invocationIndex,
      seq: ctx.logSeq,
      isoTs,
    }),
    resultSchema: z.toJSONSchema(prAgentResultSchema),
  })
}
