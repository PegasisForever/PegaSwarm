import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"
import { FILES } from "./artifacts.ts"
import type { AgentRunContext } from "./context.ts"
import {
  agentExecutionLogRules,
  FILE_LIFECYCLE_NOTE,
  LOCAL_DEPLOY_HOST_REWRITE_NOTE,
  OPEN_QUESTIONS_SOURCE_AGENT_RULES,
  PIPELINE_OVERVIEW,
  STATUS_RULES,
  TOOL_NAMING_NOTE,
} from "./shared-prompts.ts"

// ============================================================
// Result schema
// ============================================================

export const uiDesignAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    summary: z.string(),
  }),
  z.object({ status: z.literal("NO_OP") }),
  z.object({
    status: z.literal("BLOCKED"),
    reason: z
      .string()
      .describe(
        'e.g., "missing-prerequisite: storybook" when the feature requires UI but no isolated-component renderer is available.',
      ),
  }),
])
export type UiDesignAgentResult = z.infer<typeof uiDesignAgentResultSchema>

// ============================================================
// Prompt builder
// ============================================================

export function buildUiDesignAgentPrompt(args: {
  ticketLabel: string
  iteration: number
  loopBackReason: string | null
  seq: number
}): string {
  const { ticketLabel, iteration, loopBackReason, seq } = args

  const initialContext = loopBackReason
    ? `Re-entry after loop-back. Reason: ${loopBackReason}\nYour primary job on this re-run is the incorporation duty.`
    : "Initial run for this prototype iteration."

  return `You are the **Step 2 UI Design agent** for ticket ${ticketLabel} (prototype iteration ${iteration}).

# Context
${initialContext}

# Your task
1. Read \`${FILES.prd.path(ticketLabel)}\`, \`AGENTS.md\` if present, design tokens, existing components, and \`${FILES.openQuestions.path(ticketLabel)}\`.
2. **NO_OP fast path.** If the feature has no UI surface (backend-only, infrastructure, data pipelines): return \`NO_OP\` immediately. Record a brief justification in your agent log.
3. **BLOCKED fast path.** If the feature requires UI but Storybook (or an equivalent isolated-component renderer) is not present on the branch: return \`BLOCKED\` with \`reason: "missing-prerequisite: storybook"\`. Do not attempt to set up Storybook yourself.
4. **Otherwise, design with real component code in two stages: iterate locally, then publish.**

   a. **Iterate locally.** Start Storybook in the sandbox — check the project's \`package.json\` \`scripts\` for the dev entry point (commonly \`yarn storybook\`, \`npm run storybook\`, or \`pnpm storybook\`). Run it in the background; wait for the announced URL (typically \`http://localhost:6006\`) before driving it. If the project uses a non-standard renderer (Histoire / Ladle / Playroom), the same flow applies — find the run script and the local URL.
   - Drive the browser via \`chrome-devtools_*\` — primarily \`new_page\`, \`navigate_page\`, \`take_screenshot\`, \`take_snapshot\`, \`click\`, \`fill\`, \`fill_form\`, \`hover\`, \`press_key\`, \`type_text\`, \`wait_for\`, \`evaluate_script\`, plus \`resize_page\` / \`emulate\` for viewport coverage.
   - Look up component-library / framework APIs via \`context7_resolve-library-id\` + \`context7_query-docs\`.
   - Fall back to \`computer-use_*\` (\`screenshot\`, \`left_click\`, \`type\`, \`key\`, \`scroll\`) only when the target cannot be rendered in a browser.

   b. **Publish a long-living Storybook deploy** once the design is settled. The Step 5 UI Reviewer and the Step 6 Router's human-approval gate need a URL that survives this agentRun's sandbox shutdown — a \`localhost:6006\` URL would die with you. Three steps:
      i. Allocate a stable subpath via \`local-deploy_allocate_subpath\` (e.g., suggest something like \`storybook/${ticketLabel}-iter-${iteration}\`). Capture the returned subpath.
      ii. Build the static Storybook bundle. Check \`package.json\` scripts — typically \`yarn build-storybook\` / \`npm run build-storybook\` / \`pnpm build-storybook\`. Default output directory is \`./storybook-static/\` (confirm in the script's output).
      iii. Upload the built bundle via \`local-deploy_upload_website\` pointing at the subpath you allocated. The tool returns a long-living URL of the form \`http://localhost:11000/<uuid>\`. **Save that URL to the \`## Storybook URL\` section of \`${FILES.uiDesign.path(ticketLabel)}\` verbatim** — \`localhost:11000\` is the public address for the human reviewer, so do not edit it in the artifact. If you sanity-check the upload from inside this sandbox (curl, fetch, chrome-devtools), rewrite the host to \`local-deploy:11000\` first (see the host-rewrite note below). If publishing fails, return \`BLOCKED\` with a clear reason; do not proceed without a published Storybook.

5. Write or update \`${FILES.uiDesign.path(ticketLabel)}\` (design notes only — actual UI lives in component source you also commit) using the template below. The \`## Storybook URL\` section MUST contain the URL from step 4.b.iii. For every interactive component touched, ship the required state stories: \`default\`, \`hover\`, \`focus\`, \`active\`, \`disabled\`, \`loading\`, \`error\`, \`empty\`. The Step 5 UI Reviewer will auto-fail if any are missing.
6. Run incorporation duty (below) for any of your own answered questions.
7. git commit and push every file you touched (\`ui-design.md\`, component source, \`*.stories.tsx\`). Do NOT commit \`storybook-static/\` — it's a build artifact, already uploaded to the long-living URL.

# UI Design template

\`\`\`markdown
${FILES.uiDesign.template.trimEnd()}
\`\`\`

${OPEN_QUESTIONS_SOURCE_AGENT_RULES}

${FILE_LIFECYCLE_NOTE}

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${LOCAL_DEPLOY_HOST_REWRITE_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: "step-2-ui-design" })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runUiDesignAgent(args: {
  ctx: AgentRunContext
  iteration: number
  loopBackReason: string | null
}): Promise<RunAgentWithHookResult<UiDesignAgentResult>> {
  "use workflow"

  const { ctx, iteration, loopBackReason } = args
  return runAgentWithHook<UiDesignAgentResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 2 UI Design (iter ${iteration})`,
    hookKey: ctx.hookKey,
    prompt: buildUiDesignAgentPrompt({
      ticketLabel: ctx.ticketLabel,
      iteration,
      loopBackReason,
      seq: ctx.logSeq,
    }),
    resultSchema: z.toJSONSchema(uiDesignAgentResultSchema),
  })
}
