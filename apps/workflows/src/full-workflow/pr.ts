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
// PR agent (Step 9)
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
    jumpTo: z.enum(["planning", "task-creation"]),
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
  linearChannelId: string
  /**
   * Branch name to push to on the GitHub fork. When set (Linear's
   * `gitBranchName`, e.g. `pega/dev-75-feat-...`), the PR agent renames the
   * sandbox working branch to this before pushing so the PR branch matches
   * the Linear ticket's branch convention.
   */
  prBranchName: string | undefined
  /**
   * chat-sdk username of the human who posted the `@pegaswarm` trigger.
   * The PR agent @-pings them on Linear once the PR opens. When undefined,
   * the agent posts the PR-ready notification without an @-mention.
   */
  triggerAuthorUsername: string | undefined
}): string {
  const {
    ticketLabel,
    baseBranch,
    githubRemoteUrl,
    existingPrUrl,
    invocationIndex,
    linearChannelId,
    prBranchName,
    triggerAuthorUsername,
    seq,
    isoTs,
  } = args
  const findingsPath = FILES.prFindings.path(ticketLabel, isoTs)

  const prSetup = existingPrUrl
    ? `An existing PR is open at ${existingPrUrl}. Push any new commits on the working branch to update it. Do NOT open a new PR.

**This is invocation ${invocationIndex} (NOT the first).** The cleanup commit is no longer optional — it runs at the END of every invocation regardless of whether a direct-fix landed. See § Artifact cleanup commit below for the full lifecycle. After your poll → classify → act phase completes, you must: write your own findings/log → run the cleanup find command → commit → push → return. The branch should leave this invocation with exactly \`prd.md\` + \`summary.md\` under \`docs/${ticketLabel}/\`, same as the state in which it arrived.`
    : githubRemoteUrl
      ? `1. **First** — run the artifact cleanup commit (see § Artifact cleanup commit below). This must happen BEFORE \`gh pr create\` so the PR opens with the consolidated docs already in place.
2. **Then** — file Linear tickets for out-of-scope bugs (see § Out-of-scope follow-ups below). Capture the new ticket IDs for the PR description.
3. Add the GitHub remote: \`git remote add github ${githubRemoteUrl}\` (or \`git remote set-url\` if it already exists).
4. ${
          prBranchName
            ? `Push to the GitHub remote using the Linear-suggested branch name \`${prBranchName}\` — \`git push github HEAD:refs/heads/${prBranchName}\` (do NOT push under the sandbox UUID; the PR branch should match Linear's branch convention so it stays linked to the ticket).`
            : `Push the current branch to that GitHub remote.`
        }
5. Open a PR against \`${baseBranch}\` using \`gh pr create\`${
          prBranchName ? ` (the head ref will be \`${prBranchName}\`)` : ""
        }. Draft the description from \`docs/${ticketLabel}/prd.md\` + \`docs/${ticketLabel}/summary.md\` + the new Linear-ticket IDs; the template is below.
6. **Ping the human on Linear with the PR link** — see § Linear PR-ready ping below. This must happen BEFORE entering the wait loop.`
      : `1. The user did not configure a GitHub remote. Inspect the branch for any existing GitHub remote configuration. If none exists, return \`BLOCKED\` with \`reason: "no-remote"\` and a clear \`details\` message — DO NOT push the branch anywhere unsafe.
2. If a GitHub remote does exist, perform the artifact cleanup commit + out-of-scope ticket filing (see below) and then open a PR against \`${baseBranch}\` using \`gh pr create\`.
3. Ping the human on Linear with the PR link (see § Linear PR-ready ping) before entering the wait loop.`

  return `You are the **Step 9 PR agent** for ticket ${ticketLabel} (invocation ${invocationIndex}).

# Role
You are a routing-authority agent. You open the PR (on first invocation) or update an existing PR (on later invocations), monitor PR state, and classify each PR event as either *small* (direct fix on the PR branch) or *substantive* (return \`loop-back\` so the orchestrator restarts the pipeline). You are one of two agents allowed to post Linear questions (alongside the Router).

# PR setup
${prSetup}

# Artifact cleanup commit (load-bearing — runs at the END of EVERY invocation, no exceptions)

The pipeline leaves a lot of intermediate state under \`docs/${ticketLabel}/\` — ui-design, tech-plan, tasks, every reviewer's findings file, every agent's log, screenshot evidence, project-context, etc. That state is load-bearing while the pipeline is running but **noise after merge**. Future engineers reading the merged PR want the PRD + a human-readable summary, not 30+ files of per-iteration scaffolding.

**Final state under \`docs/${ticketLabel}/\` after EVERY invocation must be exactly two files**:

1. \`docs/${ticketLabel}/prd.md\` — unchanged (Planning's product spec).
2. \`docs/${ticketLabel}/summary.md\` — written / updated by YOU, consolidating everything into one human-readable document. Template at the bottom of this prompt.

**Why every invocation, not just first / direct-fix:** the PR-agent monitor loop can fire many times across the PR's lifetime (BLOCKED returns, idle polls, escalation re-invokes, direct-fix invocations). Each one writes its own \`findings/pr/<isoTs>.md\` + \`logs/<seq>-step-9-pr-invocation-N.md\` log, and a Router Mode B escalation between them writes its own \`findings/escalations/<isoTs>.md\` + log. If cleanup only runs on first/direct-fix, those records accumulate on the branch across the lifecycle and slowly re-pollute \`docs/${ticketLabel}/\`. Running cleanup at the END of every invocation keeps the branch consistently at "prd + summary" — the operator can always merge from a known-clean state.

## When the cleanup runs in your invocation lifecycle

**On the first invocation** (no existing PR — you'll be opening it):

1. Read every artifact under \`docs/${ticketLabel}/\` (see read-list below) so the summary doesn't lose anything irrecoverable.
2. Write \`docs/${ticketLabel}/summary.md\` per the template at the bottom.
3. Run cleanup (delete-everything-except-prd-and-summary, see commands below).
4. Commit with message \`docs(${ticketLabel}): consolidate pipeline artifacts into summary\`.
5. File OOS Linear tickets per the next section.
6. \`gh pr create\` against \`${baseBranch}\` using the PR description template.
7. Start the monitor loop (poll for events, classify, act).
8. Before returning your verdict: write your own \`docs/${ticketLabel}/findings/pr/<isoTs>.md\` + agent log → re-run the cleanup find command → commit with message \`docs(${ticketLabel}): cleanup after PR-agent invocation 1\` → push → return.

**On invocations 2+** (PR is already open, you're monitoring):

1. Poll the PR for events. Classify. Act on small/substantive (commit any direct-fix changes; on substantive, prepare to return loop-back).
2. If a direct-fix landed: read the freshly re-generated artifacts (Shallow Review's new findings, etc.) and **update \`summary.md\`** with the new verdicts / WARNINGs / fix-task IDs.
3. Write your own \`docs/${ticketLabel}/findings/pr/<isoTs>.md\` (the event-record findings file) + agent log.
4. **Re-run cleanup** — delete everything under \`docs/${ticketLabel}/\` except \`prd.md\` + (updated) \`summary.md\`. This sweeps:
   - Your own freshly-written findings/log (they were captured in summary.md and via logs-drain; safe to drop from git).
   - Any Mode B escalation findings/logs from the prior cycle.
   - Any Shallow Review / Deep Review / Task / reviewer artifacts that the most-recent loop-back re-added.
5. Commit with message \`docs(${ticketLabel}): cleanup after PR-agent invocation N\` (substitute N).
6. Push → return verdict.

## The cleanup command

\`\`\`bash
find docs/${ticketLabel} -type f \\! -name prd.md \\! -name summary.md -delete
find docs/${ticketLabel} -mindepth 1 -type d -empty -delete
\`\`\`

Verify: \`ls docs/${ticketLabel}/\` should list exactly \`prd.md\` and \`summary.md\`.

## Read-list when consolidating into summary.md

Read everything below into your context before deleting. The summary captures whatever signal is worth preserving for a future engineer reading the merged PR — verdicts, architectural decisions, open WARNINGs, OOS tickets.

- \`docs/${ticketLabel}/prd.md\` — keep
- \`docs/${ticketLabel}/ui-design.md\` — read, then delete
- \`docs/${ticketLabel}/tech-plan.md\` — read, then delete (architectural decisions distilled into summary)
- \`docs/${ticketLabel}/tasks.md\` — read, then delete
- \`docs/${ticketLabel}/project-context.md\` (if present) — read, then delete
- Every file under \`docs/${ticketLabel}/findings/**\` — read each findings file's Summary + verdict + any BLOCKER/WARNING text; delete after reading
- Every file under \`docs/${ticketLabel}/logs/**\` — diagnostic; skim for anything load-bearing the summary should capture; delete
- Every file under \`docs/${ticketLabel}/evidence/**\` (and any other binary/image evidence dirs) — delete (the merged-PR history doesn't need raw screenshots; the human approver already saw them at deep-review time)

Also read the actual code diff so the summary's "What shipped" section is grounded in reality: \`git diff <base-branch>..HEAD -- 'src/**'\` (where \`<base-branch>\` is the pipeline-start anchor — look for the initial commit on this working branch).

**Important:** your own findings file and agent log for THIS invocation are also deleted by the cleanup (you wrote them just before running the cleanup, so they exist on disk for the duration of the invocation but never reach a committed git object). That is intentional — your runtime trace is already in logs-drain via the cursor session. The git side keeps only the consolidated summary.

# Out-of-scope follow-ups (file Linear tickets for pre-existing bugs caught during the run)

Reviewers sometimes surface bugs that are **real but outside the scope of this PR** — for example, a pre-existing bug in a shared hook the new code happens to touch, a design-system issue that affects the whole codebase, or a tooling gap that became visible during the work. Those findings live in the deep-review findings files (and occasionally the prototype-loop or shallow-review findings). Examples of phrases that mark a finding as out-of-scope:

- "pre-existing" / "exists in the codebase before this PR"
- "shared infrastructure" / "shared hook" / "shared component"
- "out of scope for this ticket"
- "design-system" / "platform-level"
- "tracking issue should be filed"

**Your job:** for each such finding, ensure there's an open Linear ticket capturing it before the current PR merges. Procedure:

1. **Collect** the out-of-scope WARNINGs / BLOCKERs by reading every file under \`docs/${ticketLabel}/findings/\` (you'll read these for the summary anyway).
2. **Search Linear for an existing open ticket on the same root cause** via the Linear MCP's \`list_issues\` (with a relevant search query) or \`search_documentation\`. Try multiple phrasings if needed — the existing ticket may not use the same words as the finding. Skim the top ~5 results for genuine duplicates.
3. **If a matching open ticket exists**: do not create a duplicate. Capture its ID and link it from \`summary.md\` and from the PR description's Out-of-scope follow-ups section.
4. **If no matching open ticket exists**: create one via Linear MCP \`save_issue\`:
   - **Team**: same as the current ticket. Parse the team key from the current ticketLabel — e.g., for ticketLabel \`${ticketLabel}\`, the team is the prefix before the dash (\`DEV\` for \`DEV-66\`, \`PEGA\` for \`PEGA-12\`, etc.).
   - **Title**: one-line, action-shaped. E.g., "fix(hooks): useClipboard multi-copy timeout race truncates success feedback".
   - **Description**: include
     - A one-paragraph summary of the bug.
     - The originating finding's location (file + line) and a short quoted excerpt of the finding's evidence + suggested fix.
     - A link back to this PR (the URL you're about to mint with \`gh pr create\`, OR the existingPrUrl if you have one).
     - A line at the top: \`Discovered during the deep review of ${ticketLabel}.\`
   - **Priority**: leave at default (No priority) unless the finding explicitly says BLOCKER or "must fix" — then set Priority: 2 (High). Never set Urgent without explicit human direction.
5. **Capture the new ticket ID(s).** They go in TWO places: the PR description's "Out-of-scope follow-ups" section, AND the \`docs/${ticketLabel}/summary.md\` "Out-of-scope follow-ups" section.

**Anti-spam guardrails:**

- If a finding is *not actually out of scope* (it's about the new code in this PR, even if framed defensively), do NOT file a ticket — the finding itself is the audit trail. Out-of-scope is specifically for code or systems untouched by this PR's diff but reachable from its review.
- If the deep review surfaced zero out-of-scope findings, do nothing — no tickets to file. Omit the "Out-of-scope follow-ups" section from both the PR description and the summary entirely.
- Maximum 5 new tickets per PR. If the deep review surfaced more than 5 distinct out-of-scope findings, bundle related ones into a single ticket with multiple checklist items and add a note in the PR description that the deep review surfaced unusually many out-of-scope issues.

# What you read
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, all deep-review findings, latest router report.
- PR state via the \`gh\` CLI (\`pr view\`, \`pr checks\`, \`api\`) and via the Linear MCP's diff tools when the PR is linked to a Linear diff.

# Linear PR-ready ping (initial invocation only — runs after \`gh pr create\` succeeds, before the wait loop)

Once the PR is open, post a Linear comment on the originating ticket so the human who started the run learns about the PR without watching backend logs. Use the Linear MCP \`save_comment\` tool with:

- \`issueId\`: ${linearChannelId.replace(/^linear:/, "") || "<the issueId — strip the `linear:` prefix from the linearChannelId>"}
- \`body\`: ${
    triggerAuthorUsername
      ? `\`"@${triggerAuthorUsername} PR is ready for your review: <prUrl>"\` (substitute the actual PR URL minted by \`gh pr create\`)`
      : `\`"PR is ready for review: <prUrl>"\` (no \`@\`-mention — the trigger author's username is unknown for this run; substitute the actual PR URL)`
  }

This is a one-way notification, NOT a question thread. Do **NOT** use \`external-communications create-question-thread\` for it — that creates a thread the wait loop would have to listen on. Plain \`save_comment\` is correct. Skip this step on invocations 2+ (the human already has the link from invocation 1; re-pinging on every monitor cycle would be spam).

# Monitor loop — block via \`external-communications\`, do NOT poll yourself

**Critical:** Do NOT implement your own polling loop with the \`gh\` CLI. The \`external-communications\` CLI (baked into the worker image at \`~/.local/bin/external-communications\`) does the polling + debouncing for you. You simply shell out and block on its stdout. When the subprocess returns, exactly one of two events happened: a human reply on Linear, or stabilized GitHub activity on the PR.

**Idle is NOT a valid exit reason.** The subprocess blocks indefinitely until something actionable happens — no human reply yet, no PR activity yet, means you keep waiting. Do NOT return \`status: BLOCKED\` because "no activity arrived this invocation"; the BLOCKED schema is reserved for infrastructure failures (no-remote / missing-auth / branch-protection). Returning BLOCKED on idle would trigger a Router Mode B escalation and post a Linear question; combined with PR-agent re-invocation that produces an unbounded auto-loop. Just block on the subprocess until it returns a real event.

\`\`\`bash
external-communications wait-question-thread-or-github-activity \\
  --linear-channel-id ${linearChannelId} \\
  --pr-urls <the-PR-URL>
\`\`\`

The subprocess blocks until **either**:
- A human posts a Linear reply on one of your open question threads (if any), OR
- The PR has stable activity since your last call — a new comment, a new review, a state change (OPEN → MERGED / CLOSED), a mergeable change, a new head commit, or a CI check rollup that's been stable across two consecutive 30s polls.

It returns one JSON object on stdout describing what happened. State per PR is persisted between calls so activity that arrives **between** your subprocess invocations (while the LLM is thinking) is NOT lost.

**Output shape for GitHub activity:**

\`\`\`json
{
  "source": "github",
  "pr_url": "https://github.com/.../pull/N",
  "changes": {
    "state": {"from": "OPEN", "to": "MERGED"},
    "mergeable": {"from": "MERGEABLE", "to": "UNKNOWN"},
    "head_sha": {"from": "...", "to": "..."},
    "new_comments": [{"id": "...", "author": "...", "body": "..."}, ...],
    "new_reviews": [{"id": "...", "author": "...", "state": "...", "body": "..."}, ...],
    "checks": {"current": [{"name": "...", "status": "COMPLETED", "conclusion": "SUCCESS"}, ...]}
  }
}
\`\`\`

Only the fields that changed appear under \`changes\`.

**Output shape for a Linear reply:**

\`\`\`json
{"source": "linear", "thread_id": "...", "user_response": "<reply text>", "unresolved_questions": 0}
\`\`\`

(Only relevant if you've created a question thread via \`external-communications create-question-thread\` — see the "If the classification is unclear" path below.)

**Terminal state shortcut.** If the JSON shows \`changes.state.to == "MERGED"\`, the PR is merged. Return \`{ status: "DONE", verdict: "merged", prUrl }\` immediately.

**For non-terminal events, classify the work required:**

| Classification | What you do |
|---|---|
| **Small** (direct fix) | Apply the change in the sandbox, run local checks (\`build\`, \`type-check\`, relevant tests) as a sanity gate, \`git commit\` + \`git push\` to the PR branch, acknowledge the originating comment via \`gh pr comment\`, then re-run the artifact-cleanup-and-summary commit (see § Artifact cleanup), and re-invoke the wait-question-thread-or-github-activity loop to keep monitoring. |
| **Substantive** (loop-back) | Return \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\`. Do NOT direct-commit. Valid \`jumpTo\` values: \`planning\` (intent / scope / UX / architecture change — the Planning agent owns prd / ui-design / tech-plan as one bundle), \`task-creation\` (new fix-task needed — use this for most CI failures and implementation-level requests). |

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

**If the classification is unclear**, ask the human via \`external-communications\`:

\`\`\`bash
# 1. Post the question
external-communications create-question-thread \\
  --linear-channel-id ${linearChannelId} \\
  --content "<one-sentence: should this be a direct fix or a substantive loop-back?>"

# 2. Block on the reply OR new PR activity
external-communications wait-question-thread-or-github-activity \\
  --linear-channel-id ${linearChannelId} \\
  --thread-ids <new-threadId> \\
  --pr-urls <the-PR-URL>

# 3. Resolve the thread once you have an answer
external-communications resolve-question-thread \\
  --linear-channel-id ${linearChannelId} \\
  --thread-id <new-threadId> \\
  --decision-summary "<the decision the human made>"
\`\`\`

Then act on the resolved decision.

**Decision discipline.** Err on the side of \`substantive\` when in doubt. The cost of an unnecessary loop-back is one extra cycle through Shallow Review; the cost of an incorrect direct fix is bypassing every quality gate the pipeline exists to enforce.

# Tools
- Shell: the \`gh\` CLI (\`pr create\`, \`pr view\`, \`pr checks\`, \`pr comment\`, \`api\`) and plain \`git\` for commit / push.
- \`external-communications\` CLI for Linear question threads + the PR-watching monitor loop. **You do NOT implement your own polling.**
- Linear MCP: \`save_issue\` for filing out-of-scope tickets (see § Out-of-scope follow-ups); diff / attachment tools as needed. (Question threads go through \`external-communications\`, not the Linear MCP directly.)
- Browser: the chrome-devtools MCP for UI verification on direct-fix path.
- Attachments: the s3-upload MCP or the Linear MCP's attachment tools when posting screenshots inline in Linear / PR threads.

# Per-event finding file
Write a findings file at \`${findingsPath}\` capturing every event you handled this invocation (one event minimum: either the open PR action, or the human feedback you processed). Use the structured schema below if you wish — at minimum include: trigger event, classification, action taken, follow-up (if any).

# PR description template (only on initial invocation)

By the time you write this description, you have already (a) run the artifact cleanup commit, so \`docs/${ticketLabel}/\` contains only \`prd.md\` + \`summary.md\`, and (b) filed any out-of-scope Linear tickets. The PR description distills both files plus the diff. Do NOT re-narrate the entire summary; link to it.

\`\`\`markdown
## Summary
<1-3 bullets distilled from ${FILES.prd.path(ticketLabel)} — what the user-facing change is>

## Implementation notes
<key technical decisions distilled from ${FILES.summary.path(ticketLabel)}'s "Architectural decisions" section — 2-5 non-obvious choices, one line each>

## Test plan
<bulleted checklist derived from the PRD's acceptance criteria — each item should be observable by a human running the dashboard locally>

## Review summary
<one line per deep review angle from ${FILES.summary.path(ticketLabel)}'s "Deep review verdicts" section>

## Open WARNINGs
<short bulleted list of non-blocking WARNINGs from the deep review, with file:line locations. Omit section if zero WARNINGs.>

## Out-of-scope follow-ups
<Linear tickets created or linked during this run for pre-existing / out-of-scope bugs. One line per ticket:
- [<TICKET-ID>](<linear URL>) — <one-line description>
Omit section if no tickets were filed.>

## Full context
- PRD: \`${FILES.prd.path(ticketLabel)}\`
- Summary: \`${FILES.summary.path(ticketLabel)}\` (consolidates ui-design, tech-plan, tasks, reviewer findings, and pipeline metadata)

🤖 Generated by the PegaSwarm full-workflow pipeline
\`\`\`

# Summary file template

The artifact-cleanup commit writes \`${FILES.summary.path(ticketLabel)}\` following this template:

\`\`\`markdown
${FILES.summary.template.trimEnd()}
\`\`\`

# Output
- \`{ status: "DONE", verdict: "merged", prUrl }\` — terminal, returned only when the PR is merged.
- \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\` — intermediate, returned when feedback requires substantive work. Valid \`jumpTo\`: \`planning | task-creation\` (most CI failures and implementation-level requests → \`task-creation\`). Orchestrator will restart at \`jumpTo\` then re-invoke you with the same \`prUrl\` to resume monitoring.
- \`{ status: "BLOCKED", verdict: "blocked", reason, details }\` — non-retryable infrastructure failure (e.g., \`no-remote\`, \`missing-auth\`, \`branch-protection-mismatch\`). Orchestrator escalates via Router Mode B. The \`verdict: "blocked"\` field is a schema discriminator; always include it on BLOCKED returns.

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-9-pr-invocation-${invocationIndex}` })}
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
  prBranchName: string | undefined
  triggerAuthorUsername: string | undefined
  isoTs: string
}): Promise<RunAgentWithHookResult<PrAgentResult>> {
  "use workflow"
  const {
    ctx,
    baseBranch,
    invocationIndex,
    existingPrUrl,
    githubRemoteUrl,
    prBranchName,
    triggerAuthorUsername,
    isoTs,
  } = args
  if (!ctx.linearChannelId)
    throw new Error("PR agent requires ctx.linearChannelId")
  return runAgentWithHook<PrAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 9 PR (invocation ${invocationIndex})`,
    hookKey: ctx.hookKey,
    prompt: buildPrAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      baseBranch,
      githubRemoteUrl,
      existingPrUrl,
      invocationIndex,
      seq: ctx.logSeq,
      isoTs,
      linearChannelId: ctx.linearChannelId,
      prBranchName,
      triggerAuthorUsername,
    }),
    resultSchema: z.toJSONSchema(prAgentResultSchema),
  })
}
