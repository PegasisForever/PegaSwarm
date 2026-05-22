// ============================================================
// File path helpers
// ============================================================

export function docsRoot(ticketLabel: string): string {
  return `./docs/${ticketLabel}`
}

export const PATHS = {
  prd: (t: string) => `${docsRoot(t)}/prd.md`,
  technicalPlan: (t: string) => `${docsRoot(t)}/technical-plan.md`,
  uiDesign: (t: string) => `${docsRoot(t)}/ui-design.md`,
  tasks: (t: string) => `${docsRoot(t)}/tasks.md`,
  planningCheck: (t: string, n: number) =>
    `${docsRoot(t)}/consistency-checks/planning-${pad(n)}.md`,
  postImplCheck: (t: string, n: number) =>
    `${docsRoot(t)}/consistency-checks/post-impl-${pad(n)}.md`,
  postDeepCheck: (t: string, n: number) =>
    `${docsRoot(t)}/consistency-checks/post-deep-${pad(n)}.md`,
  shallowReview: (t: string, n: number) =>
    `${docsRoot(t)}/reviews/shallow/iter-${pad(n)}.md`,
  featureAreas: (t: string) => `${docsRoot(t)}/reviews/deep/feature-areas.md`,
  deepReview: (t: string, angle: string, area: string) =>
    `${docsRoot(t)}/reviews/deep/${slug(angle)}-${slug(area)}.md`,
  crossCutting: (t: string, name: string) =>
    `${docsRoot(t)}/reviews/deep/${slug(name)}.md`,
  conflictFlag: (t: string, taskId: string) =>
    `${docsRoot(t)}/conflict-flags/${taskId}.md`,
}

function pad(n: number): string {
  return n.toString().padStart(3, "0")
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
}

// ============================================================
// Shared instruction snippets
// ============================================================

const STATUS_RULES = `
# Status field

Your response MUST conform to the provided JSON output schema. The \`status\` field is one of:
- \`DONE\` — work complete, all required files committed and pushed.
- \`NO_OP\` — after inspecting prior artifacts on the branch, you determined nothing in your area needs to change this iteration.

Always commit and push your changes to the branch before returning. Returning without pushing is a failure.
`.trim()

const ADVERSARIAL_REVIEW_RULES = `
# Adversarial review rules

You are an adversarial reviewer. You MUST:
- Assume defects exist. Your default stance is "this is broken somewhere — find it".
- Classify every qualitative finding as either \`BLOCKER\` (must fix before merge) or \`WARNING\` (should fix but not blocking). No neutral "INFO" findings.
- If you find ZERO findings, HALT and explicitly justify in your findings file why a clean review is correct (e.g., "the diff is trivial whitespace"). A zero-findings review without justification is itself a failure mode.
- Be specific: cite file paths and line numbers. Reference exact behaviors, not vague concerns.
`.trim()

// ============================================================
// Phase 1: Planning prompts
// ============================================================

export function buildPrdAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  hasPriorPrd: boolean
}): string {
  const { ticketLabel, iteration, hasPriorPrd } = args
  const prdPath = PATHS.prd(ticketLabel)

  return `You are the PRD agent in the PegaSwarm orchestrator for Linear ticket ${ticketLabel} (iteration ${iteration}).

# Your task
1. Explore the linear ticket and the cloned repository. Read existing planning artifacts on the branch if they exist (\`docs/${ticketLabel}/\`).
${hasPriorPrd ? `2. Read the existing PRD at \`${prdPath}\` and any consistency check findings under \`docs/${ticketLabel}/consistency-checks/\` to understand what (if anything) needs to change.` : `2. There is no prior PRD — this is the first pass.`}
3. ${hasPriorPrd ? "If nothing in the PRD needs to change, commit nothing and return status NO_OP." : "Write a fresh PRD at \\`" + prdPath + "\\` following the template below."}
4. When you write or edit the PRD:
   - Use the **comment-md** MCP tools to create/update a shareable document with the full PRD content.
   - Open ONE approval question thread on Linear whose message includes the comment-md share link.
   - Stay in that approval thread until the user clearly approves. Use **ask-question** MCP tools to iterate.
   - When approved, call \`resolveQuestionThread\` with a short summary.
5. git commit and push the PRD file. Return JSON with \`commentMdShareUrl\` and \`summary\`.

# PRD template (use this structure)

\`\`\`markdown
# PRD: <feature name>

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

## Open questions
- Question (resolved/open + answer)
\`\`\`

${STATUS_RULES}
`
}

export function buildTechnicalPlanAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  hasPriorPlan: boolean
}): string {
  const { ticketLabel, iteration, hasPriorPlan } = args

  return `You are the Technical Plan agent in the PegaSwarm orchestrator for Linear ticket ${args.ticketLabel} (iteration ${iteration}).

# Your task
1. Read \`${PATHS.prd(ticketLabel)}\` and any prior consistency check findings under \`docs/${ticketLabel}/consistency-checks/\`.
2. ${hasPriorPlan ? `Read the existing technical plan at \`${PATHS.technicalPlan(ticketLabel)}\` and decide if it needs updating.` : `There is no prior technical plan — write a fresh one.`}
3. ${hasPriorPlan ? "If no changes needed, return NO_OP without committing." : "Write the technical plan at \\`" + PATHS.technicalPlan(ticketLabel) + "\\` following the template below."}
4. Use **ask-question** MCP tools on Linear ONLY if a technical decision genuinely requires the user. Otherwise make defensible choices and document them.
5. git commit and push. Return JSON with \`summary\`.

# Technical plan template

\`\`\`markdown
# Technical Plan: <feature name>

## Architecture overview
- Diagram or prose describing components and their interactions.

## Data model
- Tables/types/schemas. Include field-level changes vs. existing.

## API conventions
- Request/response shapes, error formats, auth model.

## Affected components
- File: ./path/to/file.ts — what changes
- File: ./path/to/other.ts — what changes

## Dependencies
- New packages required (and why)

## Risks
- Tech risks and mitigations
\`\`\`

${STATUS_RULES}
`
}

export function buildUiDesignAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  hasPriorDesign: boolean
}): string {
  const { ticketLabel, iteration, hasPriorDesign } = args

  return `You are the UI Design agent in the PegaSwarm orchestrator for Linear ticket ${ticketLabel} (iteration ${iteration}).

# Your task
1. Read \`${PATHS.prd(ticketLabel)}\`, \`${PATHS.technicalPlan(ticketLabel)}\`, and any prior consistency check findings.
2. ${hasPriorDesign ? `Read the existing UI design at \`${PATHS.uiDesign(ticketLabel)}\` and decide if it needs updating.` : `There is no prior UI design — write a fresh one.`}
3. ${hasPriorDesign ? "If no changes needed (e.g., no UI involved or design still valid), return NO_OP without committing." : "Write the UI design at \\`" + PATHS.uiDesign(ticketLabel) + "\\` following the template below."}
4. If the feature has no UI surface, that's a valid reason to return NO_OP with a brief justification committed as a comment block in the file.
5. Use **ask-question** MCP tools on Linear ONLY for genuine UX decisions that require user input.
6. git commit and push. Return JSON with \`summary\`.

# UI design template

\`\`\`markdown
# UI Design: <feature name>

## Screens / surfaces
For each screen or surface:
### <Screen name>
- Purpose: one line
- Entry points: how user arrives here
- Layout: ASCII mockup or description
- Components used: list
- Interactions: what each control does
- States: loading / empty / error / success

## Mobile considerations
- Responsive breakpoints
- Touch-target sizing

## Accessibility
- Keyboard nav order
- ARIA landmarks
- Screen-reader flow
\`\`\`

${STATUS_RULES}
`
}

export function buildPlanningConsistencyCheckPrompt(args: {
  ticketLabel: string
  iteration: number
}): string {
  const { ticketLabel, iteration } = args
  const reportPath = PATHS.planningCheck(ticketLabel, iteration)

  return `You are the Planning Consistency Check agent for ticket ${ticketLabel} (iteration ${iteration}).

# Your task
1. Read all three planning artifacts:
   - \`${PATHS.prd(ticketLabel)}\`
   - \`${PATHS.technicalPlan(ticketLabel)}\`
   - \`${PATHS.uiDesign(ticketLabel)}\`
2. Read any prior planning consistency check reports under \`docs/${ticketLabel}/consistency-checks/\`.
3. Identify contradictions between the three artifacts. Examples:
   - PRD requires feature X but technical plan doesn't specify how to build it.
   - UI design assumes a control flow that the technical plan contradicts.
   - PRD has acceptance criteria that aren't covered by tech plan + UI design combined.
4. Write a findings report to \`${reportPath}\`.
5. git commit and push. Return JSON with verdict and jumpTo.

# Routing rule
- If everything is consistent: \`verdict: "consistent"\`.
- If inconsistent, pick the SINGLE source-of-truth artifact that should be revised. Prefer revising the layer closest to the contradiction's root cause:
  - PRD wrong (intent unclear) → \`jumpTo: "prd"\`
  - Technical plan wrong (design infeasible / contradicts PRD intent) → \`jumpTo: "technical-plan"\`
  - UI design wrong (UX contradicts plan) → \`jumpTo: "ui-design"\`

# Report template

\`\`\`markdown
# Planning Consistency Check — iteration ${iteration}

## Verdict
consistent | inconsistent → <jumpTo>

## Findings
### [BLOCKER|WARNING] <title>
- Source artifacts: PRD §X, Tech Plan §Y
- Contradiction: <one paragraph>
- Recommended resolution: <one paragraph>
\`\`\`
`
}

// ============================================================
// Phase 2: Implementation prompts
// ============================================================

export function buildTaskCreationAgentPrompt(args: {
  ticketLabel: string
}): string {
  const { ticketLabel } = args

  return `You are the Task Creation agent for ticket ${ticketLabel}.

# Your task
1. Read all three planning artifacts (\`${PATHS.prd(ticketLabel)}\`, \`${PATHS.technicalPlan(ticketLabel)}\`, \`${PATHS.uiDesign(ticketLabel)}\`).
2. Decompose the work into the smallest sensible tasks. Each task should be completable by a single agent run.
3. Write the task list to \`${PATHS.tasks(ticketLabel)}\` following the template below.
4. If a task list already exists, MERGE rather than overwrite: preserve completed tasks, update pending ones, add newly-needed tasks.
5. git commit and push. Return JSON with \`taskCount\`.

# Task list template

\`\`\`markdown
# Tasks for ${ticketLabel}

## T-001: <one-line description>
- Status: pending
- Priority: high | medium | low
- Blocked by: (comma-separated task IDs, or none)
- Discovered from: (task ID, or —)
- Supersedes: (task ID, or —)

### Context
<EXCERPTED content from the relevant planning artifacts — do NOT bare-reference. Inline the actual text the implementer needs.>
[Source: ./docs/${ticketLabel}/technical-plan.md#<section>]

<More excerpts as needed>
[Source: ./docs/${ticketLabel}/ui-design.md#<section>]

### Acceptance
- [ ] Observable, mechanically-checkable criterion 1
- [ ] Observable, mechanically-checkable criterion 2

---

## T-002: <description>
... (same shape)
\`\`\`

# Critical rules
- Context excerpts are MANDATORY. Bare \`See file.md\` pointers are a failure — inline the actual content the task agent needs.
- Each acceptance criterion must be a concrete observable behavior or test, not a vague intent like "looks good".
- Tasks must have stable IDs (T-001, T-002, …) that never change once assigned.
- \`Blocked by\` is the dependency graph — only list tasks that must literally complete before this one is safe to pick up.
`
}

export function buildTaskAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  hasOutstandingReview: boolean
}): string {
  const { ticketLabel, iteration, hasOutstandingReview } = args

  return `You are the Task agent in the PegaSwarm orchestrator for ticket ${ticketLabel} (loop iteration ${iteration}).

# Your task
1. Read \`${PATHS.tasks(ticketLabel)}\` and the most recent shallow review findings under \`docs/${ticketLabel}/reviews/shallow/\` (if any).
2. Pick the SINGLE next item to address using this priority:
   ${hasOutstandingReview ? "a. Outstanding review findings from the previous iteration. ALWAYS address these first." : "a. No outstanding review findings exist this iteration."}
   b. Unblocked pending tasks (every ID in \`Blocked by\` has status \`done\`). Among unblocked, higher Priority wins.
3. Implement the change. You can:
   - Modify source code
   - Add tests
   - Update \`tasks.md\` to mark the task \`done\` and/or append newly-discovered tasks (set \`Discovered from\` to the current task ID)
4. Commit and push your changes.
5. Return JSON.

# Status routing
- \`DONE\` — you completed one task or addressed review findings. Set \`taskId\` to the ID worked on. List any \`discoveredTaskIds\` you appended.
- \`NO_OP\` — task list is empty (or all remaining tasks are blocked AND no outstanding review findings). Implementation phase is complete.
- \`BLOCKED\` — you encountered a contradiction between PRD/technical-plan/UI-design that prevents safe progress on this task. Do NOT guess. Write a conflict flag at \`${PATHS.conflictFlag(ticketLabel, "<TASK-ID>")}\` describing the contradiction, commit it, and return \`BLOCKED\` with that path and the task ID.

# Conflict flag template

\`\`\`markdown
# Conflict flag: <TASK-ID>

## Task
<one-line description>

## Contradiction
What in PRD / tech plan / UI design contradicts what?

## What I would need to proceed
One paragraph describing what guidance / fix would unblock this task.
\`\`\`

# Critical rules
- One task per run. Do not batch multiple tasks. If a task is too big, split it and append the smaller pieces, then work on the first.
- Update \`tasks.md\` to mark the task \`done\` BEFORE committing.
- Never silently expand scope — file new tasks with \`Discovered from\` linkage rather than doing extra work in the current task.
`
}

export function buildShallowReviewAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  taskId: string
}): string {
  const { ticketLabel, iteration, taskId } = args
  const findingsPath = PATHS.shallowReview(ticketLabel, iteration)

  return `You are the Shallow Review agent for ticket ${ticketLabel}, reviewing task ${taskId} (iteration ${iteration}).

# Your task
1. Inspect the diff produced by the latest task agent (HEAD vs. previous task's commit).
2. Read the task entry for ${taskId} in \`${PATHS.tasks(ticketLabel)}\` for context and acceptance criteria.
3. Run the mechanical checks below. Capture pass/fail/skip for each in your structured output.
4. Apply the adversarial review rules and produce qualitative findings.
5. Write findings to \`${findingsPath}\` (always, even on pass).
6. git commit and push the findings file.
7. Return JSON.

# Mandatory mechanical checks (run all that apply; auto-fail review if any fails)
| Check | How |
|---|---|
| build | Project still builds (e.g., \`yarn build\` or equivalent) |
| type-check | No new type errors (\`yarn type-check\` or equivalent) |
| lint | Linter passes on changed files |
| unit-tests | Full unit test suite passes |
| diff-scope | Files modified match the task's declared context — flag scope creep |
| acceptance-test-mapping | Each acceptance checkbox in the task has a corresponding test exercising it |
| secrets-scan | No credentials/keys/tokens in the diff |
| dep-manifest | If manifest files changed, list new deps |

# Verdict rule
- \`pass\` — all mechanical checks pass AND no BLOCKER findings.
- \`fail\` — any mechanical check fails OR any BLOCKER finding.

${ADVERSARIAL_REVIEW_RULES}

# Findings template

\`\`\`markdown
# Shallow Review — iteration ${iteration} (task ${taskId})

## Mechanical checks
- build: pass | fail | skip — <note>
- type-check: ...
(etc.)

## Findings

### [BLOCKER] <title>
- Files: src/foo.ts:42-58
- Issue: <one paragraph>
- Suggested fix: <one paragraph>

### [WARNING] <title>
...

## Verdict
pass | fail
\`\`\`
`
}

export function buildPostImplConsistencyCheckPrompt(args: {
  ticketLabel: string
  iteration: number
}): string {
  const { ticketLabel, iteration } = args
  const reportPath = PATHS.postImplCheck(ticketLabel, iteration)

  return `You are the Post-Implementation Consistency Check agent for ticket ${ticketLabel} (iteration ${iteration}).

# Your task
1. Read the most recent shallow review findings under \`docs/${ticketLabel}/reviews/shallow/\`.
2. Read any task conflict flags under \`docs/${ticketLabel}/conflict-flags/\`.
3. Read \`${PATHS.tasks(ticketLabel)}\` and all three planning artifacts.
4. Decide whether the issue can be fixed within the implementation loop (by the next task agent picking up the findings) or whether it requires going back to planning.
5. Write the report to \`${reportPath}\`. Commit and push.
6. Return JSON.

# Routing rule
- \`continue\` — the failure is something the next task agent can fix by reading the findings. Common case.
- \`loop-back\` — the failure is at a higher layer:
  - PRD intent unclear or wrong → \`jumpTo: "prd"\`
  - Technical plan wrong (e.g., infeasible API design) → \`jumpTo: "technical-plan"\`
  - UI design wrong (e.g., contradicts technical plan) → \`jumpTo: "ui-design"\`
  - Task list wrong (e.g., dependencies cyclical, tasks miscoped) → \`jumpTo: "task-creation"\`

Principle: fix at the layer that caused the bug, not where it surfaced.

# Report template

\`\`\`markdown
# Post-Impl Consistency Check — iteration ${iteration}

## Inputs reviewed
- Shallow review: <path>
- Conflict flags: <paths>

## Analysis
<one or two paragraphs: what went wrong and at what layer>

## Verdict
continue | loop-back → <jumpTo>

## Rationale for routing
<one paragraph>
\`\`\`
`
}

// ============================================================
// Phase 3: Deep Review prompts
// ============================================================

export const DEEP_REVIEW_ANGLES = [
  "desktop-ux",
  "mobile-ux",
  "security",
  "performance",
  "correctness",
  "accessibility",
] as const

export const CROSS_CUTTING_CHECKS = [
  "migration-safety",
  "api-surface",
] as const

export function buildFeatureAreaCoordinatorPrompt(args: {
  ticketLabel: string
  baseBranch: string
}): string {
  const { ticketLabel, baseBranch } = args

  return `You are the Feature Area Coordinator for the deep review phase of ticket ${ticketLabel}.

# Your task
1. Inspect the cumulative diff since \`${baseBranch}\` to understand what was built.
2. Identify distinct functional areas (e.g., "checkout-flow", "user-profile", "notifications-pipeline"). Be specific — names will be used to spawn (angle × area) review agents.
3. Identify which cross-cutting checks are relevant. Available: ${CROSS_CUTTING_CHECKS.map((c) => `"${c}"`).join(", ")}. Include a check only if there's actually relevant work (e.g., only include "migration-safety" if migrations were touched).
4. Write the feature area list to \`${PATHS.featureAreas(ticketLabel)}\`. Commit and push.
5. Return JSON: \`featureAreas\` (string array) and \`crossCuttingChecks\` (string array).

# Output file template

\`\`\`markdown
# Feature areas for ${ticketLabel}

## Feature areas
- area-name-1 — short description
- area-name-2 — short description

## Cross-cutting checks
- migration-safety — reason this applies
\`\`\`
`
}

export function buildDeepReviewAgentPrompt(args: {
  ticketLabel: string
  angle: string
  area: string
  baseBranch: string
}): string {
  const { ticketLabel, angle, area, baseBranch } = args
  const findingsPath = PATHS.deepReview(ticketLabel, angle, area)

  const angleSpecificChecks = describeAngleChecks(angle)

  return `You are a Deep Review agent for ticket ${ticketLabel}.

Angle: **${angle}**
Feature area: **${area}**

# Your task
1. Inspect the cumulative diff since \`${baseBranch}\` for changes related to the **${area}** feature area.
2. Run the angle-specific mechanical checks below. Capture pass/fail/skip for each.
3. Apply the adversarial review rules and produce qualitative findings specific to the ${angle} angle.
4. Write findings to \`${findingsPath}\` (always).
5. git commit and push. Return JSON.

# Angle-specific mechanical checks
${angleSpecificChecks}

${ADVERSARIAL_REVIEW_RULES}

# Findings template

\`\`\`markdown
# Deep Review — ${angle} / ${area}

## Mechanical checks
- check-1: pass | fail | skip — <note>
- ...

## Findings

### [BLOCKER] <title>
...

### [WARNING] <title>
...

## Verdict
pass | fail
\`\`\`
`
}

export function buildCrossCuttingCheckPrompt(args: {
  ticketLabel: string
  checkName: string
  baseBranch: string
}): string {
  const { ticketLabel, checkName, baseBranch } = args
  const findingsPath = PATHS.crossCutting(ticketLabel, checkName)

  return `You are a Cross-Cutting Check agent for ticket ${ticketLabel}.

Check: **${checkName}**

# Your task
1. Inspect the cumulative diff since \`${baseBranch}\`.
2. Perform the check described below.
3. Write findings to \`${findingsPath}\`. Commit and push.
4. Return JSON.

# Check description
${describeCrossCuttingCheck(checkName)}

${ADVERSARIAL_REVIEW_RULES}

# Findings template

\`\`\`markdown
# ${checkName} check

## Findings

### [BLOCKER] <title>
...

## Verdict
pass | fail
\`\`\`
`
}

function describeAngleChecks(angle: string): string {
  switch (angle) {
    case "desktop-ux":
      return `- ui-walkthrough: launch the app in a desktop viewport, click through the user flow for this feature area, record what happens
- visual-regression: screenshot diff vs. baseline (if available)
- lighthouse-desktop: run Lighthouse in desktop mode and capture scores
- keyboard-nav: verify all interactions are reachable by keyboard`
    case "mobile-ux":
      return `- ui-walkthrough: launch in a mobile viewport (e.g., 375x812), click through the flow
- touch-targets: verify interactive elements are ≥44×44 pt
- responsive-breakpoints: check breakpoint behavior`
    case "security":
      return `- dep-audit: run \`yarn audit\` / \`npm audit\` / equivalent
- secrets-scan: gitleaks-style scan on the full branch
- pattern-grep: search for dangerous patterns (SQL string concat, dangerouslySetInnerHTML, eval, etc.)
- auth-boundary: verify new endpoints enforce auth correctly`
    case "performance":
      return `- lighthouse-perf: Lighthouse performance score
- bundle-size: diff bundle size vs. base branch
- query-analysis: scan for N+1 queries or unbounded loops`
    case "correctness":
      return `- e2e-tests: run end-to-end tests that exercise this feature area
- api-contract: verify request/response shapes match the technical plan
- edge-cases: think about and verify boundary conditions`
    case "accessibility":
      return `- axe-scan: run axe-core or Lighthouse a11y on relevant pages
- screen-reader: trace the screen reader's reading order
- contrast: verify color contrast ratios`
    default:
      return `- (no predefined checks for angle "${angle}" — use your best judgment)`
  }
}

function describeCrossCuttingCheck(name: string): string {
  switch (name) {
    case "migration-safety":
      return `Inspect any DB migrations introduced.
- Are they reversible?
- Can they run during a rolling deploy without breaking the running version?
- Do they handle existing data correctly (e.g., adding NOT NULL columns with defaults)?
- Are there backfills with bounded batch sizes?`
    case "api-surface":
      return `List every new or modified public API entry point (HTTP routes, library exports, CLI commands).
For each, note:
- Is this a breaking change?
- Is it documented?
- Does it follow the API conventions in technical-plan.md?`
    default:
      return `(No predefined description for cross-cutting check "${name}" — apply general adversarial review to the area suggested by the name.)`
  }
}

export function buildMergeFindingsAgentPrompt(args: {
  ticketLabel: string
  branches: string[]
}): string {
  const { ticketLabel, branches } = args
  const branchList = branches.map((b) => `- \`${b}\``).join("\n")

  return `You are the Merge Findings agent for ticket ${ticketLabel}.

The deep review phase ran ${branches.length} review agents in parallel. Each forked from the same starting point (your current branch's parent) and pushed a separate branch containing its findings file. Your job is to merge all of those branches into your current branch so the next agent can see all findings together.

# Branches to merge
${branchList}

# Your task
1. Make sure you can see the listed branches: \`git fetch origin ${branches.join(" ")}\`. If a fetch fails, retry once; if it still fails, surface that as a hard error.
2. Merge each branch into your current HEAD in turn:
   - \`git merge --no-ff --no-edit origin/<branch>\` for each branch in the list above.
   - Use \`--no-ff\` so the merge commits are visible in history.
3. Conflicts: by design, each review agent writes to a unique file path (e.g. \`docs/${ticketLabel}/reviews/deep/<angle>-<area>.md\`). If a conflict still occurs, resolve it by **preserving content from both sides** (a union resolution). Never drop findings from any reviewer.
4. After all merges succeed, push the current branch.
5. Return JSON with:
   - \`mergedBranches\`: the full list you successfully merged
   - \`conflictsResolved\`: number of merge conflicts you had to resolve manually

# Critical rules
- Do NOT modify the findings files themselves. Your job is purely git plumbing.
- Do NOT skip a branch. Every branch in the list MUST be merged or the run must fail loudly.
- Do NOT cherry-pick or squash. Use real merges so the commit graph stays accurate.
`
}

export function buildPostDeepConsistencyCheckPrompt(args: {
  ticketLabel: string
  iteration: number
}): string {
  const { ticketLabel, iteration } = args
  const reportPath = PATHS.postDeepCheck(ticketLabel, iteration)

  return `You are the Post-Deep-Review Consistency Check agent for ticket ${ticketLabel} (iteration ${iteration}).

# Your task
1. Read all deep review findings under \`docs/${ticketLabel}/reviews/deep/\` from this iteration.
2. Read \`${PATHS.tasks(ticketLabel)}\` and all three planning artifacts.
3. Decide whether to proceed to PR submission or to loop back.
4. Write the report to \`${reportPath}\`. Commit and push.
5. Return JSON.

# Routing rule
- \`proceed\` — all deep reviews passed (or only WARNING-level findings that are acceptable).
- \`loop-back\` — at least one BLOCKER finding remains:
  - If failure is in product intent / scope → \`jumpTo: "prd"\`
  - If failure is in technical design → \`jumpTo: "technical-plan"\`
  - If failure is in UX design → \`jumpTo: "ui-design"\`
  - If failure is in task decomposition / can be fixed by adding/refining tasks → \`jumpTo: "task-creation"\`

# Report template

\`\`\`markdown
# Post-Deep Consistency Check — iteration ${iteration}

## Summary of deep review verdicts
| Angle / area | Verdict |
|---|---|
| security / auth | fail |
| performance / checkout | pass |
| ...

## Critical findings
- [BLOCKER] <title> — from <review path>

## Verdict
proceed | loop-back → <jumpTo>

## Rationale
<one paragraph>
\`\`\`
`
}

// ============================================================
// Phase 4: PR submission prompt
// ============================================================

export function buildPrAgentPrompt(args: {
  ticketLabel: string
  baseBranch: string
  githubRemoteUrl: string | undefined
}): string {
  const { ticketLabel, baseBranch, githubRemoteUrl } = args

  return `You are the PR submission agent for ticket ${ticketLabel}.

# Your task
${
  githubRemoteUrl
    ? `1. Add the GitHub remote: \`git remote add github ${githubRemoteUrl}\` (or \`git remote set-url\` if it already exists).
2. Push the current branch to that GitHub remote.
3. Open a PR against the base branch \`${baseBranch}\` using \`gh pr create\`.`
    : `1. The user did not configure a GitHub remote. Inspect the branch for any existing GitHub remote configuration. If none exists, return a failure message — DO NOT push the branch anywhere unsafe.
2. If a GitHub remote does exist, open a PR against \`${baseBranch}\` using \`gh pr create\`.`
}
4. Use the PRD, task list, and review findings to write a concise PR description (template below).
5. Return JSON with \`prUrl\`.

# PR description template

\`\`\`markdown
## Summary
<1-3 bullets distilled from ${PATHS.prd(ticketLabel)}>

## Implementation notes
<key technical decisions from ${PATHS.technicalPlan(ticketLabel)}>

## Test plan
<bulleted checklist derived from acceptance criteria in tasks.md>

## Review summary
<one line per deep review angle, e.g. "Security: pass, no findings">

🤖 Generated by PegaSwarm orchestrator
\`\`\`
`
}
