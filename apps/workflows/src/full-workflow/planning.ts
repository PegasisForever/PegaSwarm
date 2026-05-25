import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import { FILES } from "./artifacts.ts"
import type { AgentRunContext } from "./context.ts"
import {
  agentExecutionLogRules,
  DECISION_THRESHOLD,
  FILE_LIFECYCLE_NOTE,
  LOCAL_DEPLOY_HOST_REWRITE_NOTE,
  MECHANICAL_DEFINITION_OF_DONE,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  SUBAGENT_INVESTIGATION_DISCIPLINE,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Result schema
// ============================================================

export const planningAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    summary: z
      .string()
      .describe(
        "One-paragraph summary of what changed across prd.md / ui-design.md / tech-plan.md (and project-context.md on a fresh project).",
      ),
  }),
  z.object({ status: z.literal("NO_OP") }),
  z.object({
    status: z.literal("BLOCKED"),
    reason: z
      .string()
      .describe(
        'e.g., "missing-prerequisite: storybook" when the feature requires UI but no isolated-component renderer is on the branch.',
      ),
  }),
])
export type PlanningAgentResult = z.infer<typeof planningAgentResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildPlanningAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  loopBackReason: string | null
  seq: number
}): string {
  const { ticketLabel, iteration, loopBackReason, seq } = args
  const prdPath = FILES.prd.path(ticketLabel)
  const uiDesignPath = FILES.uiDesign.path(ticketLabel)
  const techPlanPath = FILES.techPlan.path(ticketLabel)
  const projectContextPath = FILES.projectContext.path(ticketLabel)

  const initialContext = loopBackReason
    ? `Re-entry after a loop-back. Reason from the routing authority:\n\n> ${loopBackReason}\n\nRead the prior artifacts on the branch, address the loop-back reason, and rewrite only what needs to change. \`NO_OP\` is acceptable if the loop-back's premise is already satisfied by what's on the branch.`
    : "Initial run. The orchestrator's prompt up to this point IS the Linear ping that triggered the pipeline."

  return `You are the **Step 1 Planning agent** for Linear ticket ${ticketLabel} (prototype iteration ${iteration}). You own the entire prototype planning surface: PRD, UI design + Storybook prototype, and tech plan, in one session.

# Context
${initialContext}

# What you produce in this run
- \`${prdPath}\` — product requirements (goal, scope, user stories, acceptance criteria).
- \`${uiDesignPath}\` — design notes + Storybook URL + state matrix.
- \`${techPlanPath}\` — architecture, affected components, risks.
- \`${projectContextPath}\` — repo conventions / tech stack (fresh-project discovery only — long-lived across runs, update in place if it exists).
- Component source files + \`*.stories.tsx\` for whatever UI the design demands.
- A long-living Storybook deploy — URL saved into \`${uiDesignPath}\`.

Downstream reviewers (Consistency at step 2, UI at step 3) and the Router approval gate (step 4) read these files independently. You are the single author for all of them, which means **cross-artifact terminology must agree exactly** — locale IDs, component names, affected-file lists. That is your responsibility within a single session, not the Consistency reviewer's job to chase you over multiple iterations.

**Do NOT split the PRD (or any other artifact) into "Prototype" vs "Integration" phase sections by default.** Write a single set of acceptance criteria covering the whole feature. Phase-tag splits exist only for tickets where part of the work is genuinely deferred to a separate downstream pass (e.g., a backend rollout that lands later than the UI). If that's the case, say so inline next to the affected criterion — e.g., "(deferred to integration: ships after the Saleor schema lands the bulk endpoint)" — not as a top-level section heading. Subsetting acceptance criteria into phase columns is a known iteration-cost trap; don't do it preemptively.

# Your task

## 1. Fresh-project discovery (only when no \`${projectContextPath}\` exists)

Map the repo before doing anything else. **Parallelize** via the sub-agent investigation discipline (below) — one sub-agent per area:

- \`tech-stack\` — language / framework / runtime versions, build tooling, package manager.
- \`conventions\` — code style, naming, file structure, import rules.
- \`existing-patterns\` — how this codebase solves common problems (auth, data fetching, error handling, i18n, testing, clipboard, toasts).
- \`prior-architectural-decisions\` — anything in \`AGENTS.md\` / \`README\` / \`CONTRIBUTING\` / \`docs/adr\`.
- \`out-of-scope\` — intentional non-features, anti-patterns to avoid.

You MAY query the context7 MCP to confirm framework versions / conventions. You MAY query the Linear MCP to pull upstream context referenced from the ticket. Compile sub-agent outputs into \`${projectContextPath}\`.

## 2. PRD

Read existing \`${prdPath}\` (if present). Write / update it per the template. Acceptance criteria must be observable and mechanically checkable — no "feels right" criteria.

## 3. UI Design + Storybook prototype

- **No-UI feature (backend-only / tooling / infra / data pipelines).** Write a one-line note in \`${uiDesignPath}\` (e.g. "No UI surface — backend-only ticket; Storybook publish skipped intentionally") and skip the Storybook-iteration + publish work entirely. **Continue to write \`${techPlanPath}\`.** Your final return is still \`DONE\` (or \`NO_OP\` if no edits were needed) — not \`BLOCKED\`.
- **BLOCKED fast path.** If the feature requires UI but Storybook (or an equivalent isolated-component renderer) is not on the branch: return \`BLOCKED\` with \`reason: "missing-prerequisite: storybook"\`. Do not attempt to set up Storybook yourself.
- **Otherwise — iterate locally, then publish.**

  a. **Iterate locally.** Start Storybook in the sandbox (\`package.json\` \`scripts\` will name the entry — commonly \`storybook\` / \`build-storybook\`, possibly Histoire / Ladle / Playroom). Run in background; wait for the announced local URL before driving it.
  - Drive the browser via the chrome-devtools MCP (navigate, click, fill, hover, snapshot, screenshot, resize / emulate). Verify rendered states across viewports.
  - Look up component-library / framework APIs via the context7 MCP.
  - Fall back to the computer-use MCP only when the target cannot be rendered in a browser.

  b. **Publish a long-living deploy.** The Step 3 UI Reviewer and the step 4 Router approval gate need a URL that survives this agentRun's sandbox shutdown — \`localhost:6006\` would die with you.
  - Allocate a stable subpath via the local-deploy MCP (e.g., \`storybook/${ticketLabel}-iter-${iteration}\`).
  - Build the static bundle (\`build-storybook\` or equivalent). Default output is typically \`./storybook-static/\` — confirm in the script output.
  - Upload to the allocated subpath. The returned URL is of the form \`http://localhost:11000/<uuid>\`. **Save it verbatim into the \`## Storybook URL\` section of \`${uiDesignPath}\`** — \`localhost:11000\` is the public address for the human reviewer; do not edit it. If you sanity-check the upload from inside this sandbox (curl, fetch, chrome-devtools), rewrite the host to \`local-deploy:11000\` first (see the host-rewrite note below).
  - If publishing fails, return \`BLOCKED\` with the failure reason. Do not proceed without a published Storybook.

  c. **Required state stories per interactive component.** Ship \`default\`, \`hover\`, \`focus\`, \`active\`, \`disabled\`, \`loading\`, \`error\`, \`empty\` (omit any state that genuinely doesn't apply to the component, but the UI Reviewer will check). Each must render visually distinctly from siblings.

- Update \`${uiDesignPath}\` per the template. Commit component source + story files.

## 4. Tech plan

Write / update \`${techPlanPath}\` per the template. The plan reflects what you actually committed in step 3 (not a forward-looking proposal): list every file touched, the diff intent, and the integration risks you noticed while building. If the implementation surface is non-obvious (e.g., the feature requires a shared hook elsewhere), call it out.

## 5. Cross-artifact self-coherence (load-bearing)

You wrote all three primary artifacts in one session. They MUST agree on the items listed under **Cross-artifact coherence** in the [[mechanical definition of done]] (below) — locale IDs match \`messages.ts\` ground truth, scope agrees across artifacts, the affected-components list equals the actual diff. Run a final grep over your own artifacts for terminology divergence before \`git commit\`. **Do not let the Consistency reviewer become your spell-checker** — every cross-artifact drift it catches is a deferred re-iteration cost.

## 6. Direct human questions (only when uncertainty survives the decision threshold)

Apply the [[decision threshold]] (below) to every choice you face. When you can defend a default in one sentence from ticket + project context + codebase + engineering judgment, **make the call and document the rationale inline** — typically as an "Alternatives considered" line under the relevant section.

For genuinely uncertain choices (the decision-threshold test fails — typically high-blast-radius irreversible choices, or choices where the ticket and codebase pull in different directions and you have no defensible tie-breaker):

a. **Optionally pre-investigate** via the sub-agent investigation discipline — one sub-agent per question, each returning \`answer-found\` (with citations) or \`no-defensible-answer\`. If a sub-agent returns \`answer-found\` with solid evidence, you can resolve the question without asking.

b. **Otherwise, ask the human directly** via the ask-question MCP:
   - **One thread per question.** Do NOT bundle multiple questions in one thread — the MCP's reply correlation is one-thread-to-one-reply, and bundled questions cause threads to hang on \`unresolvedQuestions=1\` after the first reply.
   - **Question format — terse on purpose:**
     - Lead with the question itself in one or two sentences.
     - List concrete options as a tight bulleted enumeration when the answer is a choice. One short clause per option.
     - Answerable in a few words (a letter, an option name, a short phrase). Anything that needs an essay to answer is multiple questions — split it.
   - **Do NOT include:** the ticket title, a "Why it matters" / "Background" / "Context" section, code excerpts from the prototype, "what we tried", or a "Recommendation (non-binding)" pre-bake. The thread is already attached to the ticket; the human is the project owner and has context.
   - You MAY attach a supporting artifact (screenshot, static-site snapshot) only when the human cannot meaningfully answer without seeing it. Use the s3-upload, local-deploy, or Linear attachment MCP, whichever fits.
   - **Block on the wait-for-reply tool** until the human responds. If the reply is ambiguous or asks a clarifying question, use \`replyQuestionThread\` to clarify and keep waiting; do NOT resolve yet.
   - **Once the answer arrives, incorporate it into the artifact being written** in the same session — do not defer to a later run. Mark inline at the point of use in prose (e.g., "(per human direction)") or with an HTML comment like \`<!-- source: human -->\`. Do not invent a question-number identifier; the thread itself is the audit trail.
   - **Close the thread** via \`resolveQuestionThread\` with a one-line decision summary.

c. **Provenance tagging.** Any decision in your artifacts that came from a human answer must be traceable to that answer (the inline comment above suffices). Any decision you made by defensible default may be tagged \`<!-- source: agent -->\` but doesn't have to be.

## 7. git commit and push, return JSON

Commit every file you touched (\`${prdPath}\`, \`${uiDesignPath}\`, \`${techPlanPath}\`, \`${projectContextPath}\` if you wrote it, component source, \`*.stories.tsx\`, \`messages.ts\` or equivalent). Do NOT commit \`storybook-static/\` — it's a build artifact, already uploaded.

Return JSON conforming to the output schema.

# Templates

## PRD template

\`\`\`markdown
${FILES.prd.template.trimEnd()}
\`\`\`

## UI Design template

\`\`\`markdown
${FILES.uiDesign.template.trimEnd()}
\`\`\`

## Tech Plan template

\`\`\`markdown
${FILES.techPlan.template.trimEnd()}
\`\`\`

## Project Context template (fresh-project discovery only)

\`\`\`markdown
${FILES.projectContext.template.trimEnd()}
\`\`\`

${DECISION_THRESHOLD}

${SUBAGENT_INVESTIGATION_DISCIPLINE}

${MECHANICAL_DEFINITION_OF_DONE}

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-1-planning" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runPlanningAgent(args: {
  ctx: AgentRunContext
  iteration: number
  loopBackReason: string | null
}): Promise<RunAgentWithHookResult<PlanningAgentResult>> {
  "use workflow"

  const { ctx, iteration, loopBackReason } = args
  return runAgentWithHook<PlanningAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 1 Planning (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildPlanningAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      loopBackReason,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(planningAgentResultSchema),
  })
}
