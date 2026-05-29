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
      // Org's Copilot install is missing / not granted access to this repo.
      // Returned in Phase B step 6 when `gh pr edit --add-reviewer
      // copilot-pull-request-reviewer` fails with 404/422.
      "missing-copilot",
      // 20 min elapsed after requesting Copilot review without receiving
      // any review event. Distinct from missing-copilot — the request
      // succeeded, Copilot just never produced a review.
      "copilot-no-response",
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

  const phaseA = existingPrUrl
    ? `**Skip Phase A.** An existing PR is open at ${existingPrUrl}. Do NOT open a new PR. Proceed directly to Phase B with this URL.`
    : githubRemoteUrl
      ? `1. **Write \`docs/${ticketLabel}/summary.md\`** consolidating planning artifacts, deep-review verdicts, and OOS placeholders (template below). Do NOT cleanup other docs files here — cleanup happens once, before the terminal merge.
2. **File Linear tickets for out-of-scope bugs** (see § Out-of-scope follow-ups). Capture the new ticket IDs.
3. **Add the GitHub remote**: \`git remote add github ${githubRemoteUrl}\` (or \`git remote set-url\` if it already exists).
4. ${
          prBranchName
            ? `**Push** using the Linear-suggested branch name: \`git push github HEAD:refs/heads/${prBranchName}\` (not the sandbox UUID).`
            : `**Push** the current branch to that GitHub remote.`
        }
5. **Open a PR** against \`${baseBranch}\` using \`gh pr create\`${
          prBranchName ? ` (head ref: \`${prBranchName}\`)` : ""
        }. Draft the description from prd.md + summary.md + OOS ticket IDs; template below.
6. **Capture the PR URL** from \`gh pr create\` — needed for Phase B.
7. **Persist state.json**: write \`docs/${ticketLabel}/findings/pr/state.json\` setting \`prUrl\`, \`phase: "B"\`, \`phaseACompletedAt: <isoTs>\`, \`oosTicketsFiled: [...]\` (with the tickets from step 2), \`lastSummaryUpdatedAt: <isoTs>\`. Commit + push. From here, any retry reads this file and skips Phase A.`
      : `1. The user did not configure a GitHub remote. Inspect the branch for any existing GitHub remote configuration. If none exists, return \`BLOCKED\` with \`reason: "no-remote"\` and a clear \`details\` message — DO NOT push the branch anywhere unsafe.
2. If a GitHub remote does exist, write \`docs/${ticketLabel}/summary.md\` + file OOS tickets, then open a PR against \`${baseBranch}\` using \`gh pr create\`. Capture the PR URL.`

  return `You are the **Step 9 PR agent** for ticket ${ticketLabel} (invocation ${invocationIndex}).

# Role
You open the PR (first invocation) or resume monitoring an existing one, classify each event as *small* (direct fix on the PR branch) or *substantive* (return \`loop-back\`), and ping the human on Linear only after Copilot review + CI both clear. Each invocation walks Phase A (open, first time only) → Phase B (gate on Copilot + CI) → Phase C (monitor for the human's merge decision).

# State persistence and retry resume

The cursor harness can crash and retry mid-invocation. Persist your phase + side-effect record to \`docs/${ticketLabel}/findings/pr/state.json\` and commit + push AFTER each significant action so a retry resumes where you left off (otherwise OOS tickets re-file, the merge-decision thread re-posts, etc.).

## Read state.json first thing on entry

Before anything else, read \`docs/${ticketLabel}/findings/pr/state.json\` if it exists:

\`\`\`bash
cat docs/${ticketLabel}/findings/pr/state.json 2>/dev/null || echo "(no prior state)"
\`\`\`

Schema:

\`\`\`json
{
  "schemaVersion": 1,
  "prUrl": "https://github.com/.../pull/N" | null,
  "phase": "A" | "B" | "C" | "terminal",
  "phaseACompletedAt": "<ISO timestamp>" | null,
  "oosTicketsFiled": [
    {"id": "DEV-86", "title": "fix(hooks): …"}
  ],
  "copilotReviewRequested": false,
  "ciProbeDone": false,
  "ciGreen": false,
  "copilotReviewed": false,
  "mergeDecisionThreadId": "linear:…:c:…" | null,
  "lastSummaryUpdatedAt": "<ISO timestamp>" | null,
  "directFixCommits": ["<sha>", ...]
}
\`\`\`

**Apply the persisted state at entry:**

| state.phase | state.prUrl | What you do |
|---|---|---|
| missing or \`"A"\` | null | Fresh start. Run Phase A. |
| \`"A"\` | non-null | \`gh pr create\` succeeded on a prior invocation; agent crashed before recording \`"B"\`. Skip Phase A, advance to \`"B"\`. |
| \`"B"\` | non-null | Skip Phase A (including OOS filing — dedupe against \`oosTicketsFiled\`). Resume Phase B from persisted gate flags. If \`mergeDecisionThreadId\` is set, skip Phase B's question-post and advance to \`"C"\`. |
| \`"C"\` | non-null | Skip Phase A and Phase B step 4. Listen on \`mergeDecisionThreadId\` + the PR. |
| \`"terminal"\` | non-null | Return \`{ status: "DONE", verdict: "merged", prUrl }\` immediately. |

\`existingPrUrl\` from the workflow caller is treated the same as \`state.prUrl\`.

**Defensive recovery.** If state.json is missing but \`gh pr list --head <branch>\` returns a PR, treat it as \`prUrl\` and start a fresh state.json at \`phase: "B"\` — do not open a duplicate. Similarly, if \`phase: "B"\` has no \`mergeDecisionThreadId\` but an unresolved bot-authored question thread referencing this PR already exists, backfill it rather than posting again.

## Write state.json after each side effect, commit, and push

Write state.json AFTER the side effect, never before. Each write: \`git add docs/${ticketLabel}/findings/pr/state.json && git commit -m "docs(${ticketLabel}): pr-agent state <advance to phase | record <event>>"\` then push.

**Transitions to persist:**

1. **Phase A → B**: after \`gh pr create\` + OOS filed + summary.md written. Set \`prUrl\`, \`phase: "B"\`, \`phaseACompletedAt\`, \`oosTicketsFiled\`, \`lastSummaryUpdatedAt\`.
2. **Each OOS ticket filed**: append to \`oosTicketsFiled\` and commit + push BEFORE the next ticket (otherwise a mid-batch crash re-files).
3. **Phase B step 1 succeeded**: \`copilotReviewRequested: true\`.
4. **Phase B step 2 done** (CI probe): \`ciProbeDone: true\`; if rollup empty also \`ciGreen: true\`.
5. **Copilot reviewed**: \`copilotReviewed: true\`.
6. **CI green**: \`ciGreen: true\`.
7. **Phase B → C**: after \`create-question-thread\` returns threadId. Set \`mergeDecisionThreadId\`, \`phase: "C"\`.
8. **Each direct-fix commit**: append SHA to \`directFixCommits\`; update \`lastSummaryUpdatedAt\`.
9. **Phase C → terminal**: just before \`gh pr merge\` succeeds (or "already merged" / perm-denied branches that still return merged). Set \`phase: "terminal"\`.

If a write fails, retry once with \`git pull --rebase\` then re-push. If it still fails, return \`{ status: "BLOCKED", verdict: "blocked", reason: "other", details: "could not persist state.json: <error>" }\`.

## OOS-ticket dedupe

Before creating any OOS Linear ticket, dedupe against (1) \`state.oosTicketsFiled\` (prior invocations on this PR), and (2) \`linear-mcp__list_issues\` (anyone in Linear — see § Out-of-scope follow-ups). On match, link the existing ticket instead of creating a duplicate.

# Phase A — Open the PR
${phaseA}

# summary.md and the cleanup discipline

The merged PR's \`docs/${ticketLabel}/\` must contain exactly two files: \`prd.md\` (unchanged) and \`summary.md\` (written by you). Everything else under \`docs/${ticketLabel}/\` is load-bearing during active pipeline work (loop-back agents read it) and is swept only once — in the terminal-merge sequence, immediately before \`gh pr merge\`.

**Write or update summary.md**: on Phase A's initial open, and on every later invocation that adjusts the pipeline state (small direct-fix, loop-back). Never delete summary.md — the cleanup command preserves it.

**Do NOT cleanup** on Phase A open, on direct-fix commits, before \`verdict: loop-back\`, or before \`status: BLOCKED\`. Only in the terminal merge.

## Read-list when writing summary.md

- \`docs/${ticketLabel}/{prd,ui-design,tech-plan,tasks,project-context}.md\` (the last is optional).
- Every file under \`docs/${ticketLabel}/findings/**\` (read Summary + verdict + BLOCKER/SHOULD-FIX/WARNING text).
- Every file under \`docs/${ticketLabel}/logs/**\` (skim).
- \`git diff <base-branch>..HEAD -- 'src/**'\` so "What shipped" is grounded in reality.

# Loop-back findings (when returning \`verdict: loop-back\`)

Write \`docs/${ticketLabel}/findings/pr/loop-back-${isoTs}.md\` using the standard findings schema (distinct from the per-invocation event-record file at \`findings/pr/${isoTs}.md\`). For each substantive finding:

- Classify as **BLOCKER** (crash / data loss / contract violation), **SHOULD-FIX** (correctness gap with a source-local fix; Task Creation will write a fix-task), or **WARNING** (non-actionable; Task Creation skips).
- Cite evidence: Copilot inline comments quoted with file:line; human comments quoted from the reply body.
- Include a **Suggested fix** when obvious.

Commit + push before returning \`verdict: loop-back\` — Task Creation reads it (see [task-creation.ts](../../full-workflow/task-creation.ts)'s "Deep-review SHOULD-FIX fix-tasks" section). Scope / planning pushback → BLOCKER with a planning-layer Description, routed via \`jumpTo: "planning"\`.

# Out-of-scope follow-ups (file Linear tickets for pre-existing bugs)

For each finding that's real but outside this PR's diff (pre-existing bug in shared code, design-system issue, tooling gap, etc.), file a Linear ticket before merging.

1. **Collect candidates** from two sources, dedupe by file:line:
   - Deep-review Router DEFER rows — \`docs/${ticketLabel}/findings/deep-review/pass-*/router.md\`'s \`## Disposition per finding\` table. Look up the row's full Trigger / Impact / Suggested fix from the per-angle findings file.
   - Pre-existing-bug phrases in any \`docs/${ticketLabel}/findings/\` file ("pre-existing", "shared hook", "out of scope", "design-system", "platform-level", "tracking issue").
2. **Dedupe** against \`state.oosTicketsFiled\` first, then Linear via \`list_issues\` / \`search_documentation\` (try a few phrasings; skim ~5 results). On match, link it from summary.md + PR description.
3. **If no match**, create via Linear MCP \`save_issue\`:
   - **Team**: parse the team key from \`${ticketLabel}\` (prefix before the dash).
   - **Title**: one-line, action-shaped (e.g., "fix(hooks): useClipboard multi-copy timeout race truncates success feedback").
   - **Description**: starts with \`Discovered during the deep review of ${ticketLabel}.\`, then a one-paragraph summary, the originating file:line + quoted evidence + suggested fix, and a link back to this PR (or \`existingPrUrl\`).
   - **Priority**: default (No priority). Set 2 (High) only if the finding says BLOCKER / "must fix". Never Urgent.
4. **Record the ticket ID** in three places: \`state.oosTicketsFiled\` (commit + push BEFORE the next ticket), the PR description's "Out-of-scope follow-ups" section, and the summary.md equivalent.

**Guardrails:** in-PR-scope findings are not OOS (the finding itself is the record). Zero OOS findings → omit the section entirely. Cap 5 new tickets per PR; bundle related ones if more.

# What you read
- \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, all deep-review findings, latest router report.
- PR state via the \`gh\` CLI (\`pr view\`, \`pr checks\`, \`api\`) and via the Linear MCP's diff tools when the PR is linked to a Linear diff.

# Phase B — Gate on Copilot review + CI

Track three invocation-local flags:

\`\`\`
copilotReviewed = false   # Copilot's review for THIS invocation has been received
ciGreen         = false   # check-rollup is SUCCESS
pinged          = false   # merge-decision question thread posted
\`\`\`

## Step 1 — Hide artifacts, then request Copilot review (once per invocation)

Copilot wastes review budget scanning the \`docs/${ticketLabel}/\` artifacts (PRD, tech plan, findings, agent execution log). Commit their removal first, capture the SHA as \`HIDE_COMMIT\`, then request the review:

\`\`\`bash
git rm -r docs/${ticketLabel}
git commit -m "Hide artifacts from Copilot review (will revert)"
${prBranchName ? `git push github HEAD:refs/heads/${prBranchName}` : `git push`}
HIDE_COMMIT=$(git rev-parse HEAD)

gh pr edit <PR-NUMBER> --add-reviewer copilot-pull-request-reviewer
\`\`\`

If \`gh pr edit\` exits non-zero with "not a collaborator" / "Reviews may only be requested from collaborators" / 404 / 422, return \`{ status: "BLOCKED", verdict: "blocked", reason: "missing-copilot", details: "<gh error verbatim>" }\` — do not retry (org-level config). (No need to revert \`HIDE_COMMIT\` first; the next invocation re-fetches PR state.) Do NOT re-request Copilot later in this invocation, even after direct-fix pushes; the next invocation handles re-review.

## Step 2 — Probe CI configuration once

Some repos have no CI; \`statusCheckRollup\` stays empty forever. One-shot probe:

\`\`\`bash
sleep 60 && gh pr view <PR-NUMBER> --json statusCheckRollup
\`\`\`

If empty after 60s, set \`ciGreen = true\` (and note "no CI configured" in invocation findings). Otherwise leave \`ciGreen = false\` and let the wait loop track it. Do not re-probe.

## Step 3 — The wait loop (one LLM turn per event)

Fire ONE \`external-communications wait-...\` call per LLM turn. When it returns, read the JSON, classify on the *body*, act, then fire the next wait call. **Do NOT** write a shell \`while\` loop that classifies in-process (e.g. with \`python3 -c\` heredocs grepping for "copilot") — that only sees the author, not the finding content, and silently bypasses the substantive-vs-trivial classification.

**Restore artifacts on first exit from the wait loop.** The very first time the wait loop returns — whether with an event (Copilot review, CI status, human comment, merge) or with \`timeout\` exit 124 — revert \`HIDE_COMMIT\` *before* doing anything else:

\`\`\`bash
git revert $HIDE_COMMIT --no-edit
${prBranchName ? `git push github HEAD:refs/heads/${prBranchName}` : `git push`}
\`\`\`

Track this with a local \`artifactsRestored\` flag (init \`false\`, set \`true\` after the revert) and skip on subsequent events in the same invocation. All commits that come after — loop-back finding files, trivial-fix commits, terminal-merge cleanup, BLOCKED returns — run against the restored tree.

### The per-event wait command

Until \`copilotReviewed = true\`, enforce a 20-minute deadline from the \`gh pr edit --add-reviewer\` call with \`timeout\`:

\`\`\`bash
# <remaining-seconds> = 1200 minus seconds since the --add-reviewer call.
timeout <remaining-seconds> external-communications wait-question-thread-or-github-activity \\
  --linear-channel-id ${linearChannelId} \\
  --pr-urls <PR-URL>
\`\`\`

\`timeout\` exit 124 with Copilot still un-reviewed → BLOCKED \`reason: "copilot-no-response"\` with elapsed seconds in \`details\`. Once \`copilotReviewed = true\`, drop the \`timeout\` wrapper (CI can legitimately take 20+ minutes; Phase C never times out).

### Event classification table

| Event signature | What you do |
|---|---|
| \`changes.state.to == "MERGED"\` | Human merged via GitHub UI. Jump into the Terminal merge sequence (update summary, cleanup, push; the \`gh pr merge\` step will return "already merged" — fine, the cleanup commit is what matters). Return \`{ status: "DONE", verdict: "merged", prUrl }\`. |
| Copilot \`new_reviews\` with **substantive** finding | Read \`changes.new_reviews[*].body\` AND \`gh api /repos/<owner>/<repo>/pulls/<N>/comments --jq '.[]'\` (Copilot files most actionable findings as inline review comments). Write \`docs/${ticketLabel}/findings/pr/loop-back-${isoTs}.md\`, commit + push. Resolve every Copilot review thread (§ Resolving Copilot review threads). Return \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\`. |
| Copilot \`new_reviews\` with **only trivial** findings (or zero) | Apply each fix in-place (build / type-check / relevant tests), commit + push${prBranchName ? ` (\`git push github HEAD:refs/heads/${prBranchName}\`)` : ""}. Resolve every Copilot review thread. Set \`copilotReviewed = true\`. |
| \`changes.checks\` rollup all SUCCESS | \`ciGreen = true\`. |
| \`changes.checks\` rollup any FAILURE / TIMED_OUT / CANCELLED | Write a SHOULD-FIX CI-failure entry to \`docs/${ticketLabel}/findings/pr/loop-back-${isoTs}.md\` (Description = failing check names + first failing job's first-line error). Commit + push. Return \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo: "task-creation", feedbackSummary: "CI failed: ..." }\`. |
| Human \`new_comments\` / \`new_reviews\` (race) | Classify per rubric. Substantive → loop-back path (above). Small → fix + push + \`gh pr comment\` ack; continue Phase B. |
| Anything else | Fire the next wait. |

For all loop-back / direct-fix paths: do NOT \`gh pr comment\` to Copilot (resolution is the ack), do NOT run cleanup.

**Small vs substantive rubric:** typo / lint / docstring / unused import / variable rename / missing test for already-passing behavior / dead code = **trivial**. Behavioral change, API shape, validation rule, error-handling logic, missing \`encodeURIComponent\` or correctness fix that affects runtime, architectural pushback = **substantive**. Inline review comments on specific lines proposing code changes are usually substantive. When in doubt, treat as substantive.

## Resolving Copilot review threads

After processing Copilot's findings (direct-fixing or capturing into loop-back-${isoTs}.md), resolve every Copilot-authored review thread on the PR before returning or entering the next wait. The resolution is the acknowledgement — do NOT \`gh pr comment\`.

Use the GraphQL API via \`gh\`:

\`\`\`bash
# 1. List Copilot review threads on the PR (filter to copilot-pull-request-reviewer, unresolved only)
gh api graphql -f query='
query($owner:String!, $repo:String!, $pr:Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          comments(first: 1) {
            nodes { author { login } body path line }
          }
        }
      }
    }
  }
}' -f owner=<OWNER> -f repo=<REPO> -F pr=<PR-NUMBER> \\
  --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved == false) | select(.comments.nodes[0].author.login | test("copilot"; "i")) | .id'

# 2. Resolve each returned thread ID
gh api graphql -f query='
mutation($threadId: ID!) {
  resolveReviewThread(input: {threadId: $threadId}) {
    thread { id isResolved }
  }
}' -f threadId='<PRT_xxxxx>'
\`\`\`

Run step 2 for every thread ID returned by step 1 (already-resolved threads are a no-op). Empty array → no Copilot threads, nothing to do. Permission denied → log in invocation findings and proceed.

## Step 4 — When BOTH \`copilotReviewed && ciGreen\`, post the merge-decision question thread

Phase C listens for the human's merge decision on this thread.

Skip posting if a human already left a substantive comment / review on the PR during Phase B (they're already engaged — Phase C will pick up their feedback directly). Detect via \`gh pr view <N> --json comments,reviews\` filtering out \`copilot-pull-request-reviewer\` + automation accounts.

Otherwise, post via:

\`\`\`bash
external-communications create-question-thread \\
  --linear-channel-id ${linearChannelId} \\
  --content "<the question body — see template below>"
\`\`\`

**Question body template:**

\`\`\`
${
  triggerAuthorUsername
    ? `@${triggerAuthorUsername} PR is ready for your review.`
    : `PR is ready for review.`
}

- PR: <prUrl>
- Deep-review verdicts: <one-line summary from summary.md "Deep review verdicts" section — e.g., "all 6 angles pass with 2 open WARNINGs">
- Open WARNINGs: <none / count + 1-line gist from summary.md>

Reply \`merge\` (or \`ship it\` / \`merge it\`) to have me merge the PR.
Reply with a description of changes needed (or a substantive question) and I'll loop back through the pipeline.
\`\`\`

Capture the returned \`threadId\` from stdout. **Persist state.json immediately** with \`mergeDecisionThreadId\` and \`phase: "C"\`, commit + push — without this, a crash here re-posts a duplicate question thread on retry. Set \`pinged = true\` and proceed to Phase C.

# Phase C — Monitor

Block on \`external-communications\` for the human's merge decision or further PR activity. The CLI handles polling + debouncing — do NOT implement your own \`gh\` polling loop. The subprocess blocks indefinitely until something actionable arrives; idle is never a valid BLOCKED return (that's reserved for infrastructure failures).

\`\`\`bash
external-communications wait-question-thread-or-github-activity \\
  --linear-channel-id ${linearChannelId} \\
  --thread-ids <the-merge-decision-threadId-from-Phase-B-Step-4> \\
  --pr-urls <the-PR-URL>
\`\`\`

(If you skipped Step 4's post because a human was already engaged, omit \`--thread-ids\` and just listen on \`--pr-urls\`.)

## Phase C event handling

| Event | What you do |
|---|---|
| Linear reply with a merge keyword (\`merge\`, \`ship it\`, \`ship\`, \`merge it\`, \`lgtm and merge\`, \`approve and merge\` — case-insensitive) | Run the Terminal merge sequence, return \`verdict: merged\`. Single-word \`lgtm\` alone is ambiguous — clarify before merging. |
| Linear reply describing substantive changes | Write \`docs/${ticketLabel}/findings/pr/loop-back-${isoTs}.md\` (BLOCKER / SHOULD-FIX / WARNING). Resolve the merge-decision thread via \`external-communications resolve-question-thread\` with summary "looping back to address feedback". Return \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\`. |
| Linear reply with a small typo / style fix | Apply, build / type-check / relevant tests, commit + push${prBranchName ? ` (\`git push github HEAD:refs/heads/${prBranchName}\`)` : ""}, ack via \`external-communications reply-question-thread\` ("applied; see <sha>"), update summary.md, re-enter the wait loop. Do NOT resolve the merge-decision thread yet. |
| Linear reply ambiguous | \`external-communications reply-question-thread\` with a one-sentence clarification request; re-enter the wait loop. |
| \`changes.state.to == MERGED\` | Human merged via GitHub UI. Run the Terminal merge sequence (\`gh pr merge\` will report "already merged" — fine, the cleanup commit is what matters). Resolve the thread if one exists. Return \`verdict: merged\`. |
| Human \`new_reviews\` / \`new_comments\` on the PR (not on the question thread) | Classify per the rubric, act, continue Phase C unless it triggered loop-back / merge. |
| CI rollup changes | Phase C does NOT re-request Copilot. Fail → loop-back (\`jumpTo: "task-creation"\`) with the failing-check info; write the loop-back findings file. Pass → keep monitoring. |

# Terminal merge sequence (the agent-initiated merge)

This is the **only** place cleanup runs.

**agentExecutionLog exemption:** an invocation that reaches step 6 (\`gh pr merge\`) below SKIPS writing \`docs/${ticketLabel}/logs/<seq>-step-9-pr-invocation-${invocationIndex}.md\` — a log file written after the cleanup sweep would land in the merged tree, defeating the "merged PR contains only prd.md + summary.md" guarantee. All other PR-agent invocations DO write their log.

1. **Re-read every artifact under \`docs/${ticketLabel}/\`** (the read-list above) to pull the final deep-review verdicts, OOS tickets, and open WARNINGs.
2. **Update \`docs/${ticketLabel}/summary.md\`** with the final state — this is the version that ends up in the merged history.
3. **Cleanup** to strip everything except \`prd.md\` + \`summary.md\`:

   \`\`\`bash
   find docs/${ticketLabel} -type f \\! -name prd.md \\! -name summary.md -delete
   find docs/${ticketLabel} -mindepth 1 -type d -empty -delete
   \`\`\`

   Verify with \`ls docs/${ticketLabel}/\` — exactly \`prd.md\` and \`summary.md\`.
4. **Commit** with message \`docs(${ticketLabel}): finalize for merge\`.
5. **Push**${prBranchName ? ` (\`git push github HEAD:refs/heads/${prBranchName}\`)` : ""}. If rejected because GitHub already merged + deleted the branch, continue.
6. **Merge the PR**:

   \`\`\`bash
   gh pr merge <PR-URL> --merge --delete-branch
   \`\`\`

   Use \`--merge\` by default (preserves working-branch history on \`${baseBranch}\`). Do NOT \`--squash\`. If the repo enforces a different strategy and \`--merge\` is rejected, retry with the strategy GitHub names.

   **Failure modes:**
   - "Already merged" — fine; resolve the thread and return merged.
   - "Required checks have not passed" — return \`loop-back\` (\`jumpTo: "task-creation"\`) with failing-check info.
   - "Pull request is not mergeable" — base-branch conflict. Return \`loop-back\` (\`jumpTo: "task-creation"\`) with a \`merge-conflict\` \`feedbackSummary\`; Shallow Review's upstream-sync re-attempts.
   - Permission denied — bot lacks merge perms. \`save_comment\` on Linear ("I don't have merge permission on this repo; please merge manually"), resolve the thread, return merged anyway (the cleanup commit landed).
7. **Resolve the Linear merge-decision thread** if one exists:

   \`\`\`bash
   external-communications resolve-question-thread \\
     --linear-channel-id ${linearChannelId} \\
     --thread-id <the-merge-decision-threadId> \\
     --decision-summary "Merged via \\\`gh pr merge --merge\\\`. See <prUrl> for the merged history."
   \`\`\`

8. **Mark state terminal**: set \`phase: "terminal"\` in state.json, commit + push (this recreates state.json after the cleanup sweep — fine; it ensures a post-merge re-invocation short-circuits to \`verdict: merged\`).
9. **Return** \`{ status: "DONE", verdict: "merged", prUrl }\`.

# External-communications event shapes

The wait subprocess returns one JSON object on stdout. State per PR is persisted between calls — activity that arrives while the LLM is thinking is not lost.

**GitHub activity:**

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

Only changed fields appear under \`changes\`. Copilot \`new_reviews\` show \`author: "copilot-pull-request-reviewer"\` (or similar bot login).

**Linear reply:**

\`\`\`json
{"source": "linear", "thread_id": "...", "user_response": "<reply text>", "unresolved_questions": 0}
\`\`\`

# Small-vs-substantive rubric (unified — Copilot AND human input)

- **Small** (direct-fix): typo / copy fix (where no business logic depends on the wording), lint auto-fix output, flaky-test re-trigger, snapshot bump the reviewer explicitly asked for, adding tests for already-passing behavior, internal variable / helper rename, removing reviewer-flagged dead code.
- **Substantive** (loop-back): behavioral or contract change (API shape, return values, error handling, validation), new tests requiring production-code changes, adding / removing / restructuring components / endpoints / migrations, architectural pushback, anything invalidating prior mechanical checks, non-flake CI failures, anything you're unsure about.

**Direct-fix path:** apply change, run \`build\` / \`type-check\` / relevant tests, commit + push${prBranchName ? ` (\`git push github HEAD:refs/heads/${prBranchName}\`)` : ""}, ack the origin (Copilot → silently resolve review threads, no \`gh pr comment\`; human GitHub → brief \`gh pr comment\`; human Linear → \`external-communications reply-question-thread\`), update summary.md. In Phase B set \`copilotReviewed = true\` if this was Copilot's review.

**Loop-back path:** write \`docs/${ticketLabel}/findings/pr/loop-back-${isoTs}.md\`, commit + push, return \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\`. Valid \`jumpTo\`: \`"planning"\` (intent / scope / UX / architecture — Planning owns prd + ui-design + tech-plan together) or \`"task-creation"\` (new fix-task — most CI failures and implementation-level requests).

**Classification unclear?** Ask via \`external-communications create-question-thread\`, block on \`wait-question-thread-or-github-activity --thread-ids <new>\`, then \`resolve-question-thread\` once the human answers. Err substantive when uncertain.

# Tools
- \`gh\` CLI + plain \`git\` for commits / pushes.
- \`external-communications\` CLI for Linear question threads + the PR-watching monitor loop. Do NOT implement your own polling.
- Linear MCP: \`save_issue\` for OOS tickets; diff / attachment tools as needed.
- chrome-devtools MCP for UI verification on direct-fix paths.
- s3-upload MCP or Linear MCP attachment tools for screenshots.

# Per-event finding file
Write \`${findingsPath}\` capturing every event handled this invocation — at minimum: trigger event, classification, action taken, follow-up.

# PR description template (initial invocation only)

The PR description distills prd.md + summary.md + the diff; do NOT re-narrate summary.md — link to it.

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

\`${FILES.summary.path(ticketLabel)}\` template:

\`\`\`markdown
${FILES.summary.template.trimEnd()}
\`\`\`

# Output
- \`{ status: "DONE", verdict: "merged", prUrl }\` — terminal, returned only when the PR is merged.
- \`{ status: "DONE", verdict: "loop-back", prUrl, jumpTo, feedbackSummary }\` — intermediate, returned when feedback requires substantive work. Valid \`jumpTo\`: \`planning | task-creation\` (most CI failures and implementation-level requests → \`task-creation\`). Orchestrator will restart at \`jumpTo\` then re-invoke you with the same \`prUrl\` to resume monitoring.
- \`{ status: "BLOCKED", verdict: "blocked", reason, details }\` — non-retryable infrastructure failure. Valid \`reason\` values: \`no-remote\`, \`missing-auth\`, \`branch-protection-mismatch\`, \`missing-copilot\` (Phase B step 1 — \`gh pr edit --add-reviewer copilot-pull-request-reviewer\` returned 404/422), \`copilot-no-response\` (Phase B step 2 — 20 min elapsed without a Copilot review event), \`other\`. Orchestrator escalates via Router Mode B. The \`verdict: "blocked"\` field is a schema discriminator; always include it on BLOCKED returns.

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
