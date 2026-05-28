/**
 * Reusable prompt snippets shared across multiple agents in the full
 * workflow. Each snippet has a single, well-defined responsibility and is
 * meant to be dropped into a per-agent prompt builder with template-literal
 * interpolation.
 *
 * File-content templates (PRD body, findings schema, log schema, etc.) live
 * in `artifacts.ts`. These snippets are about *behavior* (rules, discipline,
 * lifecycle hints).
 */

import {
  AGENT_LOG_TEMPLATE,
  FILES,
  FINDINGS_TEMPLATE,
} from "./artifacts.ts"

/**
 * Brief map of the pipeline so an agent reading "Step 3 UI Reviewer" or
 * "Router Mode A" knows what the surrounding context is, without seeing
 * other agents' prompts.
 */
export const PIPELINE_OVERVIEW = `
# Pipeline overview

You are one agent in a multi-step pipeline. You only see your own prompt and the working branch's file system — never any other agent's prompt. For context:

- **Step 1 Planning agent** writes \`prd.md\`, \`ui-design.md\`, \`tech-plan.md\` (and \`project-context.md\` on a fresh project) in one session. It also publishes a long-living Storybook deploy and asks the human directly (via the \`external-communications\` CLI) for any uncertainty that survives the decision-threshold test.
- **Steps 2 + 3 Consistency Reviewer + UI Reviewer** review the prototype artifacts in parallel (pure reviewers).
- **Step 4 Router** routes after reviews (Mode A) and owns the inline human-approval gate. Mode B is error escalation triggered by the orchestrator.
- **Step 5 Task Creation** decomposes the work into \`tasks.md\` entries with cited \`context\` excerpts and mechanically-checkable \`acceptance\` criteria.
- **Step 6a Task agent + Step 6b Shallow Review** implement and review tasks in a tight loop. Shallow Review is the routing authority for that loop.
- **Step 7 Deep Review** runs a coordinator + parallel (angle × area) reviewers + parallel cross-cutting reviewers, then merges their findings back.
- **Step 8 Router** routes after deep review (no inline gate this time — the gate at step 4 has already passed).
- **Step 9 PR agent** opens the PR and stays alive until merge, classifying each PR event as a direct fix or a loop-back into the pipeline.

**Loop-back** happens when a downstream agent finds a problem rooted in an upstream layer; the orchestrator restarts at the indicated step. If you are re-entered after a loop-back, the prompt will tell you so and what to incorporate.

**Per-invocation prompt.** Any iteration / pass number, sequence number, or path embedded in your prompt is set fresh for THIS invocation. When you are re-entered later, you'll receive a new prompt with updated numbers — do not try to derive or increment them yourself.
`.trim()

/**
 * Note about tooling. Prompts point at MCP servers by purpose, not at
 * specific tool function names — the agent picks the right tool from the
 * named MCP for the job. Concrete MCP names may also vary in the runtime
 * inventory; use whichever serves the same purpose.
 */
export const TOOL_NAMING_NOTE = `
# Tooling

Where prompts say "use the X MCP", that means: explore the MCP's tool inventory and pick whichever functions accomplish the described task. Do NOT expect the prompt to enumerate exact function names. The MCPs you have access to, by purpose:

- **chrome-devtools MCP** — drive a real Chromium browser: navigate, click, fill, hover, type, snapshot the a11y tree, take screenshots, run Lighthouse (a11y / perf), record performance traces, take memory snapshots, list network requests and console messages, emulate viewports, evaluate scripts. Default browser-automation tool.
- **computer-use MCP** — fallback when the target can't be rendered in a browser (native apps, OS-level UI). Same capability shape as chrome-devtools but at the OS level: screenshot, click, type, key.
- **comment-md MCP** — create / read / update / reply-in / resolve threaded markdown notes hosted by the comment-md service. Used to package long-form review materials (PRD + tech plan + Storybook URL) for human approval.
- **local-deploy MCP** — allocate a UUID subpath and upload a static-site bundle. Used to publish Storybook builds and other static artifacts so reviewers and humans can browse them without the agent's sandbox staying alive.
- **s3-upload MCP** — upload an individual file and get back a public URL. Used to attach supporting evidence (screenshots, logs).
- **linear MCP** — read issues, projects, milestones, documents, comments, attachments. The Planning agent, Router, and PR agent may WRITE (post comments / create attachments); downstream reviewers and the Task agent get read-only access.
- **\`external-communications\` CLI** (NOT an MCP — a Python subprocess at \`~/.local/bin/external-communications\` baked into the worker image) — create / reply / resolve a Linear question thread, and block on the next reply OR new PR activity (via \`wait-question-thread-or-github-activity\`). Used by the Planning agent (direct human questions), the Router (approval gate at step 4, error escalation Mode B), and the PR agent (post-PR-open monitor loop + clarifying questions). The CLI handles long-blocking outside the cursor MCP transport's ~60s per-tool-call cap. Session ID is auto-managed via a cached file on the sandbox; only \`--linear-channel-id\` + per-call args are required from prompts.
- **context7 MCP** — resolve a library identifier and query versioned API / convention docs. Used to confirm framework behavior before claiming it in artifacts.

If a runtime tool has a different prefix or concrete name (e.g., \`mcp__claude_ai_*\`), use whichever one serves the same purpose — the contract is behavior, not the literal name.
`.trim()

/**
 * Note about local-deploy URL rewriting. The URL returned by
 * \`local-deploy_upload_website\` and committed to artifacts (\`ui-design.md\`,
 * comment-md notes, Linear threads) is the *public* address intended for the
 * human approver. From inside a worker container the public host is not
 * reachable; agents must rewrite to the docker-network alias before fetching.
 */
export const LOCAL_DEPLOY_HOST_REWRITE_NOTE = `
# Local-deploy URL rewriting (read before navigating to any \`localhost:11000/...\` link)

URLs returned by \`local-deploy_upload_website\` look like \`http://localhost:11000/<uuid>\`. That host is the **public address** for the human approver — keep it verbatim in committed artifacts (\`ui-design.md\`, comment-md notes, Linear comments, finding files, etc.).

But \`localhost:11000\` is **not reachable from inside your worker container**. Before you navigate, curl, or otherwise fetch one of these URLs from inside the sandbox, rewrite the host to the docker-network alias:

| Use in artifacts (verbatim) | Fetch from inside the sandbox |
|---|---|
| \`http://localhost:11000/<uuid>/...\` | \`http://local-deploy:11000/<uuid>/...\` |

Path, query, and UUID stay identical — only the hostname (and the implicit port stays \`11000\`) changes. The same rewrite applies to other compose-network services if you see \`localhost\` URLs returned by their MCP tools (e.g., \`comment-md\` at \`localhost:3210\` → \`comment-md:3210\`).

Never edit a stored URL in an artifact to use the docker hostname — the human won't be able to open \`http://local-deploy:11000/...\` from their browser. Rewrite only when fetching from inside the sandbox; persist the public form.
`.trim()

export const STATUS_RULES = `
# Status field & commit-and-push rule

Your response MUST conform to the JSON output schema provided to you by the runtime (separate from this prompt). The schema enumerates the exact \`status\` values you may return. Do not invent statuses outside that enum.

Common values (your schema picks a subset):
- \`DONE\` — work complete, all required files committed and pushed to the currently checked-out branch.
- \`NO_OP\` — after inspecting prior artifacts on the branch, you determined nothing in your area needs to change this iteration.
- \`BLOCKED\` — irreconcilable obstacle that requires the routing-authority agent to decide. Commit any flag files first, then return with the required \`reason\` field.
- \`FAILED\` — execution error you want the orchestrator to retry. Side-effect-free.

**Commit-and-push rule.** Before returning ANY non-\`FAILED\` status, you MUST commit and push your agent log file (see "Agent execution log" below) to the currently checked-out branch (\`git push origin HEAD\`). On \`DONE\`, also commit the artifact files you wrote. On \`NO_OP\` or \`BLOCKED\`, the log alone satisfies "commit and push" — no other files are required. Returning without pushing the log is a failure.

The sandbox started you on a fresh branch — push that branch directly; you do not need to create or name anything.

**Routing-authority status mapping.** If your output schema includes both a top-level \`status\` and a sub-field like \`verdict\` or \`action\` (Router, Shallow Review, PR agent, Router Mode B), the convention is: \`status: DONE\` for every successful routing decision (regardless of \`verdict\` value); use \`status: BLOCKED\` only when you cannot reach a decision and need orchestrator escalation. \`verdict\` / \`action\` carries the routing outcome (\`proceed\` / \`loop-back\` / \`raise-cap\` / \`abort\` / etc.).
`.trim()

/** Findings file header + severity schema used by every reviewer + routing-authority. */
export const FINDINGS_FILE_SCHEMA = `
# Findings file schema

Every reviewer and routing-authority agent commits findings to a markdown file using this exact schema. Use sequential IDs (\`F-001\`, \`F-002\`, …) that are stable per file.

\`\`\`markdown
${FINDINGS_TEMPLATE.trimEnd()}
\`\`\`

## Severity tiers

Every finding is one of three tiers. Use the one that matches the finding's actual disposition — undershooting on severity is how real bugs ship.

| Tier | Definition | What the Router does |
|---|---|---|
| \`BLOCKER\` | Don't ship without this fixed. Crashes, data loss, security holes, broken core functionality, accessibility floors violated, contract / spec violations. | Forces \`loop-back\` (jumpTo: planning or task-creation per root-cause layer). |
| \`SHOULD-FIX\` | The PR would technically work as-is, BUT there is a clear source-local fix the diff *should* incorporate before merging — and that fix doesn't require re-planning. Typical examples: missing \`encodeURIComponent\` on a path segment, missing null guard on an optional value, drift from a sibling helper's pattern that's runtime-observable, a missing test for a load-bearing acceptance criterion, a contract gap that didn't trip mechanical checks. **Used by deep-review reviewers only** (deep-review-angle + deep-review-cross-cutting). | Forces \`loop-back\` jumpTo: \`task-creation\` (the impl loop creates a fix-task and addresses it before the next deep-review pass). |
| \`WARNING\` | Should fix but non-blocking — captured in the merged PR's summary for future engineers but the pipeline proceeds. Style preferences, defensive-coding suggestions, opinion-y simplification ideas, "consider extracting", "performance probably fine but watch", documentation gaps that don't affect runtime. | No routing action. WARNINGs appear in summary.md after the PR-agent's cleanup commit. |

No neutral \`INFO\` classification — every finding is one of those three. A zero-findings review is allowed only with an explicit \`## Justification\` section explaining why a clean review is correct.

**Which tier does this finding belong to?** A useful three-question test:
1. *Would I be embarrassed if this shipped?* → BLOCKER.
2. *Could a Task agent fix this with a localized source-code change, no planning re-think?* → SHOULD-FIX.
3. *Would a future reader of the PR find this worth knowing but not worth re-opening the PR over?* → WARNING.

## Trigger and Impact fields — calibration

The \`Trigger\` and \`Impact\` lines are mandatory on every finding regardless of tier. They exist so the Router (post-deep-review) can independently judge whether each SHOULD-FIX / WARNING is worth fixing in this PR, deferring as an out-of-scope follow-up, or dropping. **Vague trigger language is the failure mode** — the Router treats unreproducible findings as DROP candidates, so write the trigger sharply or it gets discarded.

**Trigger calibration** (what makes a trigger "real"):
- Describe concrete user actions or system state, not abstract conditions. *"User clicks the copy button twice in succession within ~300 ms"* is real; *"a race condition where the second write resolves before the first"* is not (that's a description, not a trigger).
- Timing in absolute terms with realistic human / network anchors. A mouse double-click is typically 100-500 ms apart; keyboard Tab+Enter cycles min ~50 ms; a network round-trip is 10-500 ms; \`navigator.clipboard.writeText\` typically resolves in <10 ms locally. If your trigger requires two events to happen in <10 ms and both come from human input, the trigger is essentially unreachable — file as WARNING or skip entirely.
- Required preconditions explicitly stated: viewport size, browser/OS, feature flags, data shape (e.g. "order ID is a base64 string containing \`=\`"), connectivity.
- If you can't write a deterministic test that triggers the bug, the trigger probably doesn't exist as written — re-classify or drop.

**Impact calibration** (what makes an impact "observable"):
- Describe what the user sees or what the system records. *"User sees the wrong order URL in their clipboard when they paste"*, *"page shifts 200 px after data loads"*, *"the submit button stays disabled after a failed retry"* — all observable.
- *"State desync between hook and UI"*, *"memory not freed"*, *"event listener leaks"* — internal-state language; only an Impact if you can connect it to a user-observable effect (e.g. memory leak → eventually OOM → tab crashes after 30 min of use).
- "Cosmetic", "potential", "could theoretically" are red flags — if the impact is cosmetic or theoretical, that's a signal the finding might be WARNING-tier or DROP-able, and the Router will use that signal.
- Quantify when possible: how much of the page shifts, how many milliseconds the flicker lasts, how much memory leaks per click. Numbers beat adjectives.

**Worked examples** (BLOCKER, SHOULD-FIX, WARNING, and a finding that should be re-classified):

    F-001 [BLOCKER] Crash on render when order.id is undefined
    - Trigger: Navigating to the order details URL for an order whose query returns null (deleted order, permission-denied order, or stale link). Network round-trip latency 100-500 ms — page renders with order=undefined while the query is in flight.
    - Impact: Page shows React error boundary "Cannot read property 'id' of undefined" instead of the order details. User cannot view the page; must reload twice to see the proper "not found" state.

    F-002 [SHOULD-FIX] Re-click within 2 s feedback window flickers the check icon
    - Trigger: User clicks the copy button, then clicks it again within ~2000 ms (before the copied-feedback timer expires). Realistic for a frustrated double-click or a confirm-the-copy-took action.
    - Impact: Check icon briefly toggles off then on, looks broken. User may think the second click failed and click a third time. No data is lost — the clipboard always contains the latest copy.

    F-003 [WARNING] Useless useCallback wrapper on onCopy
    - Trigger: Always present in the component tree once the button renders.
    - Impact: One unnecessary function allocation per render; no observable user effect.

    F-XXX [SHOULD-FIX → should be WARNING or DROP] Out-of-order writeText resolutions can copy wrong bytes
    - Trigger: Two writeText calls fire within <10 ms of each other and resolve out of order.
    - Impact: System clipboard ends up with the older write's bytes.

*(why F-XXX is over-classified: the <10 ms window is faster than human input timing on the same button. The only way to reach it is automated clicks or pathological browser-extension behaviour. The finding is real but the trigger is not human-reachable; either WARN about it for the architect notes or DROP it.)*

The Router will reject Trigger / Impact lines that don't follow these rules — find the trigger sharply or the finding gets discarded downstream.

Prototype-loop reviewers (Consistency at step 2, UI Reviewer at step 3) use only BLOCKER and WARNING — there is no SHOULD-FIX tier in the prototype loop because the prototype loop's only loop-back target is Planning, which already takes "fix this design gap" tasks. SHOULD-FIX is structurally a deep-review concept (the Router's only non-Planning loop-back jumpTo is \`task-creation\`, which is what SHOULD-FIX needs).

Other rules:
- **Verdict subset per role.** The frontmatter \`verdict\` enum above is the union across all writers. Use ONLY the verdicts your prompt's "Verdict rule" section lists for YOUR role — typically \`pass | fail\` for pure reviewers; routing authorities use \`proceed | loop-back\` (and sometimes \`continue-with-fix\`). Other values are not valid for your role.
- Stable IDs (\`F-001\`, \`F-002\`) are scoped to this single file only. You do not need to coordinate IDs with prior iterations or sibling reviewers.
- \`input_branch\` is the SHA your agentRun was forked from. Resolve it before making any commits with \`git rev-parse HEAD\` (the value at the start of your run), or just record the current branch name from \`git rev-parse --abbrev-ref HEAD\`. Either is acceptable.
`.trim()

/**
 * Generic pattern for "one sub-agent per independent investigation, main
 * agent consolidates". Used by the Router (per-question codebase
 * self-resolution), the prototype + shallow + deep reviewers (per-check
 * audits), and PRD discovery (per-area repo mapping). Per-agent prompts
 * add a one-paragraph framing on top of this snippet explaining what an
 * "item" is for that agent.
 */
export const SUBAGENT_INVESTIGATION_DISCIPLINE = `
# Parallel investigation discipline

When this prompt asks you to investigate N independent items in parallel, spawn ONE dedicated sub-agent per item rather than running the N investigations sequentially in your own session. Sub-agents run concurrently where the harness supports it — same work, less wall-clock.

**Sub-agent boundaries (strict).** Sub-agents are pure investigators:

- They MAY read source files, run grep, drive read-only MCP tools (chrome-devtools snapshots / Lighthouse, context7 library lookups, file-only shell commands), and run shell commands that do not mutate the working tree (\`yarn lint\`, \`tsc --noEmit\`, \`git diff\`, \`gitleaks\`, etc.).
- They MUST NOT post to Linear, shell out to the \`external-communications\` CLI, edit planning artifacts, edit any committed file, push to git, mark statuses, or otherwise communicate with the human. Only YOU (the main agent) do those things.
- Each sub-agent returns a structured verdict for the one item it was given — a clear outcome (\`pass\`/\`fail\`/\`answer-found\`/etc. as appropriate for the item shape) plus the concrete evidence supporting it (file paths + line numbers, command output, screenshot paths). No essay; the verdict feeds your synthesis step.

**Skeptical threshold.** Sub-agents look authoritative; that's the trap. When a sub-agent returns a confident outcome, verify the evidence is concrete — explicit code that defines the behavior, a clear test that exercises it, a documented decision, a measured value. Thin evidence (a single ambiguous file, a comment without context, "by convention" hand-wave, a passing check whose probe doesn't actually exercise the thing under review) is NOT a confirmed outcome — treat the item as unresolved / flag it for closer review. The cost of an extra check is small; the cost of a confident wrong answer is high.

**Concurrency budget — chrome sub-agents are capped, everything else isn't.**

Spawning N parallel chromium processes is RAM-expensive — a worker container has a memory cap (\`DOCKER_SANDBOX_MAX_MEMORY_MB\`, default 12 GB), the cursor harness and the agent's own session take a chunk of that, and each chromium instance adds another GB+. Past runs have OOM-killed the worker by stacking 5–8 chrome sub-agents on top of \`pnpm build\` + \`pnpm test\`.

- **Non-chrome sub-agents** — file reads, grep, \`tsc --noEmit\`, lint, secrets scan, dependency manifest diff, \`git diff\`, gitleaks, context7 library lookups, plain shell work: **no concurrency limit.** Spawn one per item, all in parallel.
- **Chrome-using sub-agents** — anything that calls the chrome-devtools MCP at any point during its run (navigate, snapshot, screenshot, Lighthouse, evaluate_script, performance trace, etc.): **at most 2 in flight at any time.** A sub-agent that touches chrome counts as chrome-using for its whole lifetime; you can't "use chrome briefly then free it" within one sub-agent.

**Prefer batching over fan-out for chrome work.** Switching between states / stories / viewports / pages inside the SAME chrome session is cheap (one navigate call); spawning a new chromium process for each is expensive. When the prompt above asks you to investigate N chrome-using items (state walkthroughs, per-viewport Lighthouse runs, per-page a11y snapshots, multiple device emulations), prefer ONE sub-agent that walks all N sequentially in a single chrome session over N sub-agents with isolated contexts. The sub-agent still returns a structured per-item verdict (one entry per item) — only the chromium-process cost is batched, not the analysis. Split into 2 sub-agents only when there's a clear independence axis worth a second chromium (e.g., one for desktop viewport + one for mobile viewport).

**Fallback when sub-agent spawning isn't available.** If your harness does not expose a sub-agent or parallel-task mechanism, run each investigation as a distinct focused pass within your own session — one item at a time, with an explicit reset between items — so the independence property holds and conclusions from one item don't bleed into the next.
`.trim()

/**
 * Mechanical floor every artifact must pass. Source agents (PRD, UI Design,
 * Tech Plan, Task) apply these as a pre-commit gate before declaring DONE;
 * pure reviewers (Consistency, UI Reviewer, Shallow Review) apply them as
 * the FLOOR of their review — find these AND everything else.
 *
 * The list is intentionally limited to items where compliance can be
 * verified unambiguously by reading text / running grep. Quantitative
 * thresholds (contrast ratios, touch targets, performance budgets) and
 * subjective qualitative concerns stay reviewer-only — those are the kinds
 * of checks an author would optimise for the minimum-passing score on if
 * handed the rubric, so we keep them out of source-agent prompts.
 */
export const MECHANICAL_DEFINITION_OF_DONE = `
# Mechanical definition of done

A short, exhaustive list of checks every artifact must pass. If you are a **source agent**, walk this list before declaring DONE and fix anything that fails — do not file a floor failure as "for the reviewer to catch". If you are a **pure reviewer**, treat this list as the FLOOR of your review: every BLOCKER you find that violates one of these items is a regression that the source agent should have caught, and you must also find issues beyond this list per your adversarial discipline.

## Cross-artifact coherence (within the Planning agent's own output)
- **Scope agrees.** PRD § Scope + Acceptance criteria, UI Design § Storybook states + screens, and Tech Plan § Affected components describe the same feature shape. A scope divergence between artifacts (one says X is in scope; another doesn't acknowledge X) is a defect.
- **Affected-components list = commit diff.** Every file listed under \`tech-plan.md\` § Affected components has a change in the working branch since the base commit, and every changed source file (excluding \`docs/\` and your own agent log) is named in tech-plan. Drift where the diff touches files NOT in the plan is a defect; the inverse may be deferred / aspirational.
- **Don't cite auto-generated identifiers in prose.** Content-hashed message IDs (\`qE31Zp\`, \`iHl+Nm\`), codegen output filenames (\`*.generated.ts\`, GraphQL operation hashes), source-map hashes, build artifact names — these are *outputs*, not inputs. They regenerate whenever upstream content changes, so citing them in artifacts ties the docs to a snapshot that desyncs the moment the message text or schema changes. Cite the **source-of-truth name** instead: the JS symbol (\`messages.copyOrderLink\`), the input file (\`schema.graphql\`, \`messages.ts\`), the visible string, the public component name. If a reviewer needs to verify a claim, the symbol → ground-truth lookup is one grep away — the hash in prose adds zero information and costs an iteration when it drifts.

## State / story coverage
- **One story per declared state.** For every state declared in \`ui-design.md\` § States, there is a corresponding Storybook story export. The count of declared states equals the count of state-coverage stories — neither more nor less.
- **No story renders identical args to another story.** Two story exports that pass equivalent rendering args (e.g., both passing \`visualState: "copied"\` so they render identical visuals) is a coverage defect — the implementation does not exercise the distinct state the export name promises.

## Code hygiene in the diff
- **Story-only CSS does not enter production.** Any selector prefixed with the project's story-only convention (commonly \`.story*\`) stays in story-only modules; production component files do not import a module that colocates such selectors.
- **User-visible strings extracted.** Bare string literals in JSX text, \`title\`, \`aria-label\`, \`placeholder\`, or similar user-facing attributes belong in the project's i18n catalog, not inline in the component.
- **No dangerous primitives introduced.** No new \`dangerouslySetInnerHTML\`, no \`eval\`, no raw shell with concatenated user input, no \`as any\` introduced to silence a real type error.
- **No new top-level dependency without a tech-plan citation.** Every \`package.json\` / \`Cargo.toml\` / \`go.mod\` / equivalent manifest addition appears in \`tech-plan.md\` § Dependencies with a one-line rationale.
`.trim()

export const ADVERSARIAL_REVIEW_RULES = `
# Adversarial review rules

You are an adversarial reviewer. You MUST:
- Assume defects exist. Your default stance is "this is broken somewhere — find it".
- Classify every qualitative finding as either \`BLOCKER\` (must fix before merge) or \`WARNING\` (should fix but not blocking). No neutral "INFO" findings.
- If you find ZERO findings, write an explicit \`## Justification\` section in your findings file explaining why a clean review is correct (e.g., "the diff is trivial whitespace"). A zero-findings review without justification is itself a failure mode.
- Be specific: cite file paths and line numbers. Reference exact behaviors, not vague concerns.
`.trim()

/**
 * Independence rule for pure reviewers (steps 2, 3, every step 7 reviewer).
 * Routing authorities (Router, Shallow Review, PR agent) do NOT get this snippet.
 */
export const PURE_REVIEWER_DISCIPLINE = `
# Review independence rule

You are a **pure reviewer**. You MUST NOT read any of:
- Prior-iteration findings (your own or any other reviewer's)
- Sibling reviewers' findings from the current iteration
- Any router report
- Any files under \`logs/\` (agent execution logs from prior agentRuns)

Read only the primary artifacts under review. Oscillation detection lives in the routing authorities, not in you. Draft and commit your findings based purely on this independent assessment.
`.trim()

/**
 * Required-on-every-agent boilerplate for committing an execution log.
 * The orchestrator passes the sequence number; we pre-fill it into the
 * schema so the agent doesn't have to guess.
 */
export function agentExecutionLogRules(args: {
  ticketLabel: string
  seq: number
  agentName: string
}): string {
  const { ticketLabel, seq, agentName } = args
  const logPath = FILES.agentLog.path(ticketLabel, seq, agentName)
  // Pre-fill agent / sequence in the schema so the agent copies it verbatim.
  const filledTemplate = AGENT_LOG_TEMPLATE.replace(
    "agent: <step number + agent name>",
    `agent: ${agentName}`,
  ).replace("sequence: <N>", `sequence: ${seq}`)
  return `
# Agent execution log (mandatory)

Before returning, commit and push a log file at \`${logPath}\` capturing your process — what you did, what you were unsure about, what you almost flagged but didn't. This is distinct from any findings file (which documents what was wrong in the artifact under review).

This log file is mandatory on EVERY return path including \`NO_OP\` and \`BLOCKED\` — it's how the orchestrator knows you ran. The numeric prefix \`${seq.toString().padStart(3, "0")}\` in the filename matches the \`sequence\` frontmatter; both are provided to you — do not change them.

For \`input_branch\`, resolve and record the SHA (or branch name) BEFORE making any commits: \`git rev-parse HEAD\` for the SHA, or \`git rev-parse --abbrev-ref HEAD\` for the branch name.

Schema (the \`agent\` and \`sequence\` fields are already filled in for you; fill in \`input_branch\` and \`status\`, then the body):

\`\`\`markdown
${filledTemplate.trimEnd()}
\`\`\`

# Writing the log well

The log is read by humans iterating on the pipeline prompts — they need to see *how* you arrived at the output, not just the polished result. Three rules that have to fight your natural instinct to summarize:

1. **Don't polish your reasoning trail.** If your first instinct was wrong and you reversed it, that reversal is the single most valuable thing you can record. Put it under \`## Considered then dropped\` with the deciding evidence (which file you re-read, which assumption broke). A clean "I decided X" with no record of considering Y first is a worse log than an honest "I started toward Y, then re-read \`foo.ts\` and switched to X".

2. **Be concrete about what you inspected.** Under \`## Files / sections inspected\`, list real paths (with line ranges or section anchors where useful) and a one-line take from each. Don't write "I read the relevant files" — write \`src/orders/urls.ts:230-240: confirmed orderUrl applies encodeURIComponent\`. Skip your own output files and files you only opened to commit them — but include greps with concrete patterns when they were load-bearing.

3. **Record dead ends.** If something failed (a build, a publish, a tool call that returned the wrong thing, an accidental edit you reverted with \`git restore\`), put it under \`## Dead ends and retries\` with the failure mode and the fix. Five minutes you spent on a wrong path is exactly the kind of thing the prompt iteration will want to either prevent or shorten.

# Omitting sections

You may omit any body section whose content would be genuinely empty. **Don't pad** — an empty section is more useful than a fabricated one ("nothing reversed this run" is fine, "I confidently decided X" when you actually flipped is not). The Summary is mandatory; everything else follows the actual shape of your run.

If you are a routing-authority agent (Router, Shallow Review, PR agent), the \`## Considered then dropped\` section should especially capture *near-escalations* — moments you were about to post to Linear, mark BLOCKED, or loop back, and what reversed that decision. Routing decisions are high-stakes; near-misses are the highest-signal data for tuning a routing prompt.

If you are a pure reviewer (Consistency, UI Review, Deep Review), \`## Considered then dropped\` should capture findings you drafted and then retracted or reclassified, with the evidence that flipped you. A reviewer that never almost-misclassifies is suspect.
`.trim()
}

export const DECISION_THRESHOLD = `
# Decision threshold — defensible-default beats human-ping

Whenever you face a choice and feel tempted to escalate it (as an open question, as a routing-authority ping, as a sub-agent "unanswerable" verdict), apply this test first:

> **Can I write a one-sentence rationale supporting one option over the others, drawing on the ticket text, the existing artifacts, the codebase, project conventions, and competent engineering judgment combined?**

If yes → make the call, document the rationale in your primary artifact (often a one-line "Alternatives considered" note is enough), and move on. Do not escalate.

If no, OR if the choice is hard to reverse and high blast radius (schema migrations, breaking API changes, irreversible product positioning, security/permission boundaries) → escalate.

**Things that are NOT reasons to escalate:**
- "Multiple plausible options exist in the codebase / spec." → That is a choice with many candidates, not an absence of basis to choose. Pick one and justify.
- "The ticket / codebase doesn't say it literally." → Inference is part of the job. Adjectives ("shareable", "minimal", "existing"), singular nouns, project conventions, and engineering common sense are all valid sources of constraint.
- "It's a UX taste / naming / style choice." → Taste is part of competent engineering. Make the call; the next layer (reviewer or PR review) will flag genuinely bad taste.
- "I don't know which the user prefers." → Defaults exist precisely so you don't need that information for every micro-choice. A documented default with rationale lets a reviewer either confirm or correct in one shot.

The bias is asymmetric on purpose: a human ping costs a synchronous round-trip plus a pipeline loop-back. A documented-and-wrong default costs a one-line PR-review correction. Choose accordingly.
`.trim()

/**
 * Returns a markdown block describing how the agent should merge the listed
 * parallel branches into its current HEAD before doing its own work. Used by
 * the three "next agents" that fan in parallel work — Router Mode A at step 4
 * (after Consistency + UI reviewers), Router Mode A at step 8 (after
 * deep-review angles), and Shallow Review post-DONE (after a parallel Task
 * agent batch).
 *
 * Conflict strategy:
 * - `union` — findings files write to unique paths so real conflicts are rare;
 *   if any do occur, keep both halves. Use for the two Router invocations.
 * - `abort` — source-code branches can conflict in ways that union-concatenation
 *   would break syntax. On any conflict, `git merge --abort` and return
 *   `status: FAILED` so the orchestrator can route via loop-back. Use for the
 *   Shallow Review post-DONE invocation (parallel Task agents may touch the
 *   same files).
 *
 * Returns the empty string when `branches` is empty — caller should inline
 * unconditionally; the helper handles the zero-branch case.
 */
export function buildFanInMergeStep(args: {
  branches: string[]
  conflictStrategy: "union" | "abort"
}): string {
  const { branches, conflictStrategy } = args
  if (branches.length === 0) return ""
  const branchList = branches.map((b) => `- \`${b}\``).join("\n")
  const conflictBlock =
    conflictStrategy === "union"
      ? `**Conflicts.** By design, each upstream agent writes to a unique file path, so true conflicts should not occur. If git reports a conflict anyway, the default resolution is union: keep BOTH sides' content (drop the conflict markers, preserve every line between them, then \`git add\` and continue). When the same logical entry (e.g., a single finding ID, the same heading in a router report) was edited differently by two sides, manually reconcile so the result reads coherently — don't blindly stack two contradictory entries. Never \`git checkout --ours\` or \`--theirs\` — both would drop one side's work.`
      : `**Conflicts — try to resolve trivial ones, abort on semantic ones.** Source-code branches can produce broken syntax under blind concatenation, so you cannot just keep both sides. But many fan-in conflicts are mechanical and trivially resolvable — don't reflexively abort on every one. For each conflicted file, walk each hunk and classify:

  - **Trivial — resolve manually.** Examples:
    - Each side edited *different, non-interacting entries* in a shared list/table (one Task agent flipped \`Status: pending → done\` on its own task; the other did the same on a different task — keep both flips).
    - Whitespace / blank-line / formatting churn where both sides agree on the substantive content.
    - Both sides appended disjoint entries to an unordered list (changelog, imports list, exports list).
    - Both sides made the same edit independently (identical line on both sides — keep one).

    For trivial hunks: manually reconcile by editing the file to remove conflict markers and keep both sides' substantive edits, normalize whitespace, then \`git add\` the resolved file.

  - **Semantic — abort.** Examples:
    - Both sides modified the same function body / type signature / branch differently.
    - One side's edit logically invalidates the other (e.g., one renames a symbol the other side uses).
    - The same logical concept got two different new shapes.
    - You cannot describe the "correct" merge in one sentence.

    For semantic hunks: \`git merge --abort\` immediately and return \`status: FAILED\`. The orchestrator routes the un-merged branches through a loop-back at the planning layer. Do NOT guess a manual semantic resolution — that's the planning agent's job, not yours.

  **When in doubt, abort.** A false-trivial resolution ships broken code; aborting just costs one iteration. The most common trivial pattern in this pipeline is two parallel Task agents both touching \`tasks.md\` (each flipping their own \`Status:\` field, and often re-pretty-printing whitespace) — that one is safe to resolve manually. Anything in actual \`.ts\` / \`.tsx\` / \`.py\` / \`.go\` source code should bias hard toward abort unless the conflict is obviously formatting-only.

  After any manual resolution, run \`git diff --check\` to verify no leftover conflict markers, then \`git add <resolved-files>\` and continue the merge. \`git status\` should show no unmerged paths before you proceed to the next branch.`

  return `# Step 0 — Fan-in: merge parallel branches into your HEAD

The pipeline ran ${branches.length} agents in parallel before invoking you. Each forked from the same starting point and pushed its own branch. **Merge them into your current HEAD as your very first step, before reading any findings or doing your own work.** Otherwise you'll only see one upstream agent's output and the rest will be invisible.

Branches to merge:
${branchList}

1. \`git fetch origin ${branches.join(" ")}\`. If a fetch fails, retry once; if it still fails, return \`status: FAILED\` so the orchestrator can retry the whole agentRun.
2. For each branch in the list above, in order: \`git merge --no-ff --no-edit origin/<branch>\`. Use \`--no-ff\` so the merge commits are visible in history.
3. ${conflictBlock}
4. After all merges succeed, \`git push origin HEAD\` so downstream agents see the merged state. Then proceed with your normal task below.

Do NOT modify findings or source files during this fan-in step — your only job here is git plumbing. Do NOT skip a branch. Do NOT cherry-pick or squash.`
}

export const FILE_LIFECYCLE_NOTE = `
# File lifecycle reminder

- **Live artifacts** (\`prd.md\`, \`ui-design.md\`, \`tech-plan.md\`, \`project-context.md\`, \`tasks.md\`, component source): update in place. Git history preserves evolution.
- **Diagnostic artifacts** (findings under \`docs/<ticket>/findings/...\`, logs under \`docs/<ticket>/logs/...\`): per-iteration / per-invocation paths, never overwrite a prior one.
`.trim()
