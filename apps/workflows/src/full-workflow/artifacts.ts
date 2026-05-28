/**
 * Catalog of every file the full-workflow pipeline writes to the working
 * branch. Each entry pairs the file's path helper with the markdown / text
 * template for its content, so per-agent prompts reference a single source
 * of truth.
 *
 * Two categories per the spec's File Lifecycle rules:
 *   - **Live artifacts** (Category A): single path, updated in place.
 *     Git history preserves evolution.
 *   - **Diagnostic artifacts** (Category B): per-iteration / per-invocation
 *     paths, never overwritten.
 *
 * For files composed of repeated entries (`tasks.md`), `template` is the
 * per-entry template — agents APPEND new entries and update existing ones in
 * place; they do not overwrite the whole file.
 */

export function docsRoot(ticketLabel: string): string {
  return `./docs/${ticketLabel}`
}

// ============================================================
// Shared templates (used by multiple file paths)
// ============================================================

/**
 * Frontmatter + BLOCKER / WARNING findings schema. Used by every reviewer
 * and routing-authority report (steps 4, 5, 6, 8b, 9-angle, 9-cross, 10,
 * escalations, PR feedback).
 */
export const FINDINGS_TEMPLATE = `---
agent: <step number + name>
input_branch: <sha or branch name reviewed>
verdict: pass | fail | proceed | loop-back | continue-with-fix
jumpTo: <step name, only when relevant>
---

## Summary
<one-paragraph TL;DR>

## Findings

### F-001 [BLOCKER] <short title>
- Location: <file path / component / section reference>
- Description: <what the problem is>
- Trigger: <concrete user actions or system state that reproduce the bug. Sequence of clicks/taps/key presses; timing in absolute terms (e.g., "user double-taps within ~200 ms" — NOT "rapid re-click"); environmental preconditions (network state, viewport, etc.). Must be reproducible by a human or a deterministic test.>
- Impact: <one sentence describing what the user observes when the bug fires — wrong outcome, silent failure, data loss, cosmetic flicker. Observable behaviour, not internal state.>
- Evidence: <quoted code, screenshot path, test output, etc.>
- Suggested fix: <what to change>

### F-002 [SHOULD-FIX] <short title>
- Location: <file path / component / section reference>
- Description: <what the problem is>
- Trigger: <see BLOCKER above — same rules>
- Impact: <see BLOCKER above — same rules>
- Evidence: <quoted code, etc.>
- Suggested fix: <what to change — must be a concrete source-local change a Task agent can apply without re-planning>

### F-003 [WARNING] <short title>
- Location: <…>
- Description: <…>
- Trigger: <…>
- Impact: <…>
- Evidence: <…>
- Suggested fix: <…>

## Justification (only if zero findings)
<why a clean review is correct in this case>
`

/**
 * Routing-authority reports (Router at steps 6/10, Shallow Review at 8b)
 * may include this additional section when the authority detects a
 * position reversal across iterations.
 */
export const FINDINGS_POSITION_CHANGES_SECTION = `## Position changes vs. prior iterations
<one entry per reversed finding:
  - Prior finding ID and path (e.g., \`F-014\` in \`findings/prototype/iteration-2/consistency.md\`)
  - Prior verdict (BLOCKER / WARNING / pass)
  - Current verdict
  - New evidence or reasoning the routing authority infers from the latest reviewer findings
  - How this affects the routing decision (e.g., "third reversal on this point → routing to ui-design with explicit human escalation note")>
`

/** Per-agentRun execution log schema. */
export const AGENT_LOG_TEMPLATE = `---
agent: <step number + agent name>
sequence: <N>
input_branch: <sha or branch name>
status: <DONE | NO_OP | BLOCKED | FAILED>
---

## Summary
<one to three sentences: what the agent did this run>

## Decisions made independently
- <decision>: <brief reasoning>

## Files / sections inspected
<List the load-bearing files (and sections / line ranges where applicable) you actually read or grepped this run. Skip your own output files. Skip files you only opened to commit them. The goal: a future reader can tell which corners of the repo informed your decisions vs. which you inferred.>
- <path[#section] or path:Lstart-end>: <what you took from it>

## Considered then dropped
<Positions you took mid-run and then reversed, discarded, or downgraded. This is the highest-signal section for tuning the workflow — DO NOT compress it to look polished. Examples by role:
  • source agent: a decision you initially made and then reversed (e.g., "first I planned to use window.location.href, then re-read urls.ts and switched to canonical")
  • reviewer: a finding you drafted and then retracted or reclassified (e.g., "almost filed BLOCKER on double-encoding; re-read orderPath impl and confirmed safe")
  • routing authority: an escalation you nearly made (Linear post / loop-back / BLOCKED) and what reversed your mind
Omit only if you genuinely had no reversals.>
- <what was considered>: <what reversed it>

## Dead ends and retries
<Mechanical approaches that failed and had to be redone. Examples: a build that failed and needed config tweaks, a publish that hit a size cap and required trimming, a story-id that took several tries to resolve, an accidental file modification you reverted with git restore. Be specific about the failure mode and what fixed it. Omit only if everything worked first try.>
- <what failed>: <what fixed it>

## Ambiguities encountered
- <what was unclear>: <how resolved — figured out, best-guess assumption, asked the human, etc.>

## Concerns / warnings
- <anything that surprised you or felt off but wasn't blocking>

## Did not do (out of scope or deferred)
- <what>: <why>
`

// ============================================================
// File catalog
// ============================================================

export const FILES = {
  // ---- Category A: live artifacts (updated in place) ----

  projectContext: {
    path: (t: string) => `${docsRoot(t)}/project-context.md`,
    template: `# Project Context

## Tech stack
- <language / framework / runtime versions>

## Conventions
- <code style, naming, file structure, build tooling>

## Existing patterns
- <how this codebase solves common problems>

## Prior architectural decisions
- <decisions worth preserving / not re-litigating>

## Out of scope
- <things this codebase intentionally doesn't do>
`,
  },

  prd: {
    path: (t: string) => `${docsRoot(t)}/prd.md`,
    template: `# PRD: <feature name>

## Goal
One paragraph: what user problem this solves.

## Scope
- In scope: bullet list of capabilities included
- Out of scope: bullet list of things explicitly excluded

## User stories
- As a <role>, I want <capability> so that <outcome>.

## Acceptance criteria
- [ ] Observable, mechanically-checkable criterion 1
- [ ] Observable, mechanically-checkable criterion 2
`,
  },

  uiDesign: {
    path: (t: string) => `${docsRoot(t)}/ui-design.md`,
    template: `# UI Design: <feature name>

## Storybook URL
<long-living URL returned by the local-deploy MCP — the deployed static Storybook bundle. Downstream agents (UI Reviewer at step 3, Router's approval gate at step 4) read this URL from here.>

## Screens / surfaces
For each screen or surface touched:

### <Screen name>
- Purpose: one line
- Entry points: how the user arrives here
- Layout: ASCII mockup or description, plus a link to the Storybook story
- Components used: list (cite \`*.stories.tsx\` paths)
- Interactions: what each control does
- States covered: \`default\`, \`hover\`, \`focus\`, \`active\`, \`disabled\`, \`loading\`, \`error\`, \`empty\`

## Mobile considerations
- Responsive breakpoints
- Touch-target sizing (≥ 44×44 pt)

## Accessibility
- Keyboard nav order
- ARIA landmarks
- Screen-reader flow

## Design decisions
- <notable choices and the rationale behind them>
`,
  },

  techPlan: {
    path: (t: string) => `${docsRoot(t)}/tech-plan.md`,
    template: `# Tech Plan: <feature name>

## Architecture overview
- Diagram or prose describing components and their interactions.

## Data model
- Tables / types / schemas. Field-level changes vs. existing.

## API conventions
- Request / response shapes, error formats, auth model.

## Affected components
- File: ./path/to/file.ts — what changes
- File: ./path/to/other.ts — what changes

## Dependencies
- New packages required (and why)

## Risks
- Tech risks and mitigations
`,
  },

  /**
   * Written by the PR agent on its first invocation, immediately before
   * opening the PR. Consolidates every pipeline artifact (tech-plan, tasks,
   * findings, logs) into one human-readable summary that lives alongside
   * the PRD in the merged PR. After the PR agent's artifact-cleanup commit,
   * \`docs/<ticketLabel>/\` contains only \`prd.md\` + \`summary.md\` — every
   * other intermediate artifact is removed.
   */
  summary: {
    path: (t: string) => `${docsRoot(t)}/summary.md`,
    template: `# Summary: <ticket-id> — <feature name>

## What shipped
One short paragraph (3-5 sentences) distilling what the PR implements,
in product terms. Read like a release-notes entry, not a tech narrative.

## Architectural decisions (worth preserving)
The 2-5 decisions a future engineer reading this PR would want to understand:
- <decision>: <one-line rationale>
- <decision>: <one-line rationale>

(Omit "we used React" / "we used the existing useFoo hook" — keep only
non-obvious or counterintuitive choices.)

## Code changes
- \`path/to/new-file.ts\` (new, NN lines) — one-line description
- \`path/to/modified-file.ts\` (modified, +N/-M) — one-line description

## Deep review verdicts
- **Security**: pass / fail — one-line summary of substantive findings
- **Performance**: pass / fail — one-line summary
- **Correctness**: pass / fail — one-line summary
- **Desktop UX**: pass / fail — one-line summary
- **Mobile UX**: pass / fail — one-line summary
- **Simplify**: pass / fail — one-line summary
- **Migration safety** / **Public API surface** (cross-cutting, when run): pass / fail — one-line summary

## Open WARNINGs (non-blocking)
Brief list of WARNINGs from the deep review that did not block merge.
These are visible to the human approver at PR review time; documented here
so the merged history retains the context.

## Out-of-scope follow-ups
Linear tickets the PR agent filed for pre-existing or out-of-scope bugs
discovered during this run:
- [<TICKET-ID>](https://linear.app/...) — <one-line description, with link to the originating finding>

(Omit this section entirely if no follow-ups were filed.)

## Pipeline metadata
- Prototype iterations: N
- Implementation loop iterations: M
- Deep review passes: K
- Wall-clock: <trigger → PR open>
`,
  },

  /**
   * Composed of repeated entries. Task Creation authors / merges; later
   * Task agents mark entries done, append discovered tasks, and transition
   * \`supersedes\`. Hash-based IDs prevent collisions.
   */
  tasks: {
    path: (t: string) => `${docsRoot(t)}/tasks.md`,
    template: `## T-NNN: <one-line description>
- Status: pending | done | cancelled | superseded
- Priority: high | medium | low
- Blocked by: <comma-separated task IDs, or none>
- Discovered from: <task ID, or —>
- Supersedes: <task ID, or —>

### Context
<EXCERPTED content from the relevant planning artifacts — do NOT bare-reference. Inline the actual text the implementer needs.>
[Source: ./docs/<ticket>/tech-plan.md#<section>]

<More excerpts as needed>
[Source: ./docs/<ticket>/ui-design.md#<section>]

### Acceptance
- [ ] Observable, mechanically-checkable criterion 1
- [ ] Observable, mechanically-checkable criterion 2
`,
  },

  // ---- Category B: diagnostic artifacts (per-iteration / per-invocation) ----

  protoConsistencyFindings: {
    path: (t: string, n: number) =>
      `${docsRoot(t)}/findings/prototype/iteration-${pad(n)}/consistency.md`,
    template: FINDINGS_TEMPLATE,
  },

  protoUiReviewFindings: {
    path: (t: string, n: number) =>
      `${docsRoot(t)}/findings/prototype/iteration-${pad(n)}/ui-review.md`,
    template: FINDINGS_TEMPLATE,
  },

  protoRouterFindings: {
    path: (t: string, n: number) =>
      `${docsRoot(t)}/findings/prototype/iteration-${pad(n)}/router.md`,
    template: FINDINGS_TEMPLATE,
  },

  implShallowReviewFindings: {
    path: (t: string, m: number) =>
      `${docsRoot(t)}/findings/implementation/iteration-${pad(m)}/shallow-review.md`,
    template: FINDINGS_TEMPLATE,
  },

  /**
   * Written by Shallow Review (post-DONE mode) when its upstream-sync step
   * encountered conflicts that can't be auto-resolved. The next Task Creation
   * agent reads this to write a `T-merge-<short-sha>` resolution task; the
   * Task agent assigned to that task reads this to know what to do.
   */
  implMergeConflict: {
    path: (t: string, m: number) =>
      `${docsRoot(t)}/findings/implementation/iteration-${pad(m)}/merge-conflict.md`,
    template: `# Merge conflict: iter <M>

## Upstream
- Base branch: <baseBranch>
- Upstream SHA (full): <40-char sha of github/<baseBranch> tip at merge time>
- Upstream SHA (short): <first 7 chars — used in the resolution task id>

## Conflicted files
- <path/to/file.ext>
- <path/to/other.ext>

## Per-file detail

### <path/to/file.ext>
\`\`\`
<the conflict-marker block as it appeared after \`git merge\`>
\`\`\`

- What upstream changed: <one paragraph, with citations to upstream commit hashes if relevant>
- What this branch changed: <one paragraph, with citations to local commit hashes>
- Resolution sketch: <how to reconcile both intents; if you can't sketch one confidently, say so>

(Repeat per file.)

## Reproduction

\`\`\`bash
gh auth setup-git
git remote add github <githubRemoteUrl> 2>/dev/null || git remote set-url github <githubRemoteUrl>
git fetch github <baseBranch>
git merge github/<baseBranch>
# resolve conflicts referencing the per-file detail above
git add <files>
git commit --no-edit
git push origin HEAD
\`\`\`
`,
  },

  /**
   * Written by Task agent on BLOCKED. Routes the implementation loop via 8b.
   *
   * When the implementation loop dispatches multiple Task agents in parallel,
   * each agent gets its own taskId-suffixed flag path so concurrent BLOCKED
   * returns don't collide on the same file.
   */
  implTaskFlag: {
    path: (t: string, m: number, taskId?: string) =>
      taskId
        ? `${docsRoot(t)}/findings/implementation/iteration-${pad(m)}/task-flag-${slug(taskId)}.md`
        : `${docsRoot(t)}/findings/implementation/iteration-${pad(m)}/task-flag.md`,
    template: `# Task flag: iter <M> — <reason>

## Task ID
<TASK-ID>

## Reason
blocked_by-cycle | all-tasks-blocked-no-progress | ui-delta-out-of-scope | plan-contradiction | other

## Details
What specifically prevents progress?

## What I would need to proceed
One paragraph: which planning layer needs to change, or which task-graph problem needs resolving.
`,
  },

  deepReviewFindings: {
    path: (t: string, k: number, angle: string, area: string) =>
      `${docsRoot(t)}/findings/deep-review/pass-${pad(k)}/${slug(angle)}-${slug(area)}.md`,
    template: FINDINGS_TEMPLATE,
  },

  deepReviewCrossCuttingFindings: {
    path: (t: string, k: number, name: string) =>
      `${docsRoot(t)}/findings/deep-review/pass-${pad(k)}/cross-cutting-${slug(name)}.md`,
    template: FINDINGS_TEMPLATE,
  },

  deepReviewRouterFindings: {
    path: (t: string, k: number) =>
      `${docsRoot(t)}/findings/deep-review/pass-${pad(k)}/router.md`,
    template: FINDINGS_TEMPLATE,
  },

  /** One file per Router Mode B escalation. */
  escalationFindings: {
    path: (t: string, isoTs: string) =>
      `${docsRoot(t)}/findings/escalations/${isoTs}.md`,
    template: FINDINGS_TEMPLATE,
  },

  /** One file per PR-agent invocation, summarizing the event(s) it handled. */
  prFindings: {
    path: (t: string, isoTs: string) =>
      `${docsRoot(t)}/findings/pr/${isoTs}.md`,
    template: FINDINGS_TEMPLATE,
  },

  /**
   * Singleton state file the PR agent writes through Phases A→B→C so a
   * cursor-error retry can resume mid-flight instead of restarting from
   * scratch (which re-files OOS tickets, re-posts merge-decision question
   * threads, etc.). Schema and write-discipline are spelled out in the PR
   * agent prompt under § State persistence and retry resume. Cleared by the
   * Terminal merge sequence's `find … -delete` cleanup alongside every other
   * non-prd / non-summary file.
   */
  prState: {
    path: (t: string) => `${docsRoot(t)}/findings/pr/state.json`,
    template: `{
  "schemaVersion": 1,
  "prUrl": null,
  "phase": "A",
  "phaseACompletedAt": null,
  "oosTicketsFiled": [],
  "copilotReviewRequested": false,
  "ciProbeDone": false,
  "ciGreen": false,
  "copilotReviewed": false,
  "mergeDecisionThreadId": null,
  "lastSummaryUpdatedAt": null,
  "directFixCommits": []
}
`,
  },

  /**
   * Written by the PR agent on a `verdict: loop-back` return. Captures the
   * Copilot review (or human comment) that triggered the loop-back, structured
   * in the same BLOCKER/SHOULD-FIX/WARNING schema reviewers use. The next
   * Task Creation re-entry reads the latest file under this path to enumerate
   * fix-tasks — same machinery as the deep-review SHOULD-FIX flow.
   *
   * Distinct from `prFindings` above: `prFindings` is the per-invocation event
   * record (audit trail); `prLoopBackFindings` is the actionable input that
   * routes to Task Creation. They're written by the same agentRun but serve
   * different downstream consumers.
   */
  prLoopBackFindings: {
    path: (t: string, isoTs: string) =>
      `${docsRoot(t)}/findings/pr/loop-back-${isoTs}.md`,
    template: FINDINGS_TEMPLATE,
  },

  /** One per agentRun, globally numbered. */
  agentLog: {
    path: (t: string, seq: number, agentName: string) =>
      `${docsRoot(t)}/logs/${pad(seq)}-${slug(agentName)}.md`,
    template: AGENT_LOG_TEMPLATE,
  },
} as const

// ============================================================
// Helpers
// ============================================================

function pad(n: number): string {
  return n.toString().padStart(3, "0")
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
}
