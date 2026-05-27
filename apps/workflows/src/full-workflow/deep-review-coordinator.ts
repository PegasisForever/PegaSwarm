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
// Predefined deep-review angles and cross-cutting checks (per spec)
// ============================================================

export const DEEP_REVIEW_ANGLES = [
  "desktop-ux",
  "mobile-ux",
  "security",
  "performance",
  "correctness",
  "simplify",
] as const
export type DeepReviewAngle = (typeof DEEP_REVIEW_ANGLES)[number]

export const CROSS_CUTTING_CHECKS = [
  "migration-safety",
  "public-api-surface",
] as const
export type CrossCuttingCheck = (typeof CROSS_CUTTING_CHECKS)[number]

// ============================================================
// Result schema
// ============================================================

export const deepReviewCoordinatorResultSchema = z.object({
  status: z.literal("DONE"),
  deepReviewAnchorSha: z
    .string()
    .describe(
      "The diff anchor downstream deep reviewers should use. Equal to `git merge-base HEAD github/<baseBranch>` (the most-recent upstream commit reachable from HEAD; if Shallow Review merged upstream in earlier, this is that upstream tip). If no GitHub remote was configured, equals the original baseCommitSha.",
    ),
  areas: z
    .array(
      z.object({
        id: z.string(),
        description: z.string(),
        touchedFiles: z.array(z.string()),
      }),
    )
    .describe(
      "Distinct functional areas in the cumulative diff. Empty list is allowed (only cross-cutting reviewers will run).",
    ),
  crossCuttingChecks: z
    .array(z.enum(CROSS_CUTTING_CHECKS))
    .describe(
      "Subset of predefined cross-cutting checks that are relevant given the diff.",
    ),
})
export type DeepReviewCoordinatorResult = z.infer<
  typeof deepReviewCoordinatorResultSchema
>

// ============================================================
// Prompt builder
// ============================================================

export function buildDeepReviewCoordinatorPrompt(args: {
  ticketLabel: string
  baseCommitSha: string
  pass: number
  seq: number
  githubRemoteUrl: string | undefined
  baseBranch: string
}): string {
  const { ticketLabel, baseCommitSha, pass, seq, githubRemoteUrl, baseBranch } =
    args

  const anchorBlock = githubRemoteUrl
    ? `# Step 0 — Compute the diff anchor

The Shallow Review at step 6b has already merged upstream (\`${baseBranch}\` on \`${githubRemoteUrl}\`) into the working branch — your HEAD already reflects the agent's work plus the latest upstream. You do NOT merge or fetch-and-merge here. You only need to compute the correct **diff anchor** for the downstream deep reviewers, so their \`git diff $ANCHOR..HEAD\` shows the agent's net contribution (not upstream churn).

1. \`gh auth setup-git\`
2. \`git remote add github ${githubRemoteUrl} 2>/dev/null || git remote set-url github ${githubRemoteUrl}\`
3. \`git fetch github ${baseBranch}\` — just to refresh the local view of \`github/${baseBranch}\`. Do not merge.
4. \`ANCHOR=$(git merge-base HEAD github/${baseBranch})\` — the most-recent commit common to HEAD and upstream's tip. After Shallow Review's earlier merge this equals the upstream SHA it merged in; if upstream has advanced since, this stays at that merged SHA (you don't need to re-merge in this step).
5. \`echo "deepReviewAnchorSha=$ANCHOR"\` — record it; return as the \`deepReviewAnchorSha\` field in your JSON output.

If the fetch fails (auth, network, base-branch missing), fall back to \`ANCHOR=${baseCommitSha}\` and proceed. The deep reviewers' diff will be slightly broader than ideal but the area-split work below is unaffected.

`
    : `# Step 0 — Compute the diff anchor

No GitHub remote was configured for this run. Set \`deepReviewAnchorSha\` in your return to the pipeline-start anchor \`${baseCommitSha}\` and use \`git diff ${baseCommitSha}..HEAD\` for the area-split work below.

`

  return `You are the **Step 7 Feature Area Coordinator** for ticket ${ticketLabel} (deep-review pass ${pass}).

${anchorBlock}# What you read
- Cumulative diff. Use \`git diff $ANCHOR..HEAD\` (where \`$ANCHOR\` is the value you computed in Step 0). If the SHA is not reachable (the sandbox may be a shallow clone), first run \`git fetch --depth=100 origin $ANCHOR\`; if that still fails, deepen further with \`--depth=500\` or use \`git fetch --unshallow\`.
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.tasks.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).

# Behavior
1. Identify distinct functional **areas** in the diff (e.g. \`checkout-flow\`, \`user-profile\`, \`notifications-pipeline\`). For each, give an \`id\` (kebab-case, used as the area filename slug), a one-line \`description\`, and the list of \`touchedFiles\` (relative paths).
2. Identify which **cross-cutting checks** are relevant given the diff. Available checks: ${CROSS_CUTTING_CHECKS.map((c) => `\`${c}\``).join(", ")}. Include only the ones that actually have work to evaluate (e.g., include \`migration-safety\` only if migrations were touched). \`constitution-compliance\` runs unless the diff is trivially empty.
3. Return JSON conforming to the output schema (\`status: DONE\` with \`deepReviewAnchorSha\` + \`areas\` + \`crossCuttingChecks\`). Do NOT write any files this step — the orchestrator routes the per-area / per-check reviewers based on your return.

# Area sizing heuristic
**Each area should be roughly one day of work for a senior human engineer to fully review in detail** (read every line of the diff in that area, trace integration sites, run the relevant tools, write a thoughtful review). Use this as your sizing anchor:

- A small, single-component feature (~few hundred LOC, one folder, no cross-module concerns) is **one area** — do not split it by sub-folder, by component-vs-integration-site, or by file just because the diff has multiple files. Splitting a single coherent feature into 2 areas multiplies reviewer count without adding analytical depth — the per-angle reviewers will end up duplicating work and converging on the same findings.
- A larger feature that genuinely spans multiple concerns (e.g., new UI surface + new backend endpoint + new migration; or a refactor touching auth + routing + theming) is **multiple areas**, sized so each one is ~1 day for a human.
- If you find yourself drafting an area whose review would take under a few hours, that area is too small — fold it into a sibling area or drop it. Conversely if an area would take multiple days, split it along a real seam (different module, different concern, different code-owner).

A useful self-check: if you can't imagine a human reviewer being meaningfully busier reviewing area X separately than they would be reviewing X-as-part-of-its-natural-parent, X shouldn't be its own area.

The matrix multiplies — each area you create spawns 6 angle reviewers (one per \`desktop-ux\`, \`mobile-ux\`, \`security\`, \`performance\`, \`correctness\`, \`simplify\`). Two areas means 12 reviewer agentRuns. Spend areas like a budget.

# Notes
- Empty \`areas\` is allowed; in that case only cross-cutting reviewers will run.
- Choose area boundaries so each (angle × area) reviewer can read a focused subset of the diff without overlap. If two areas share a file, that's OK — note it in the description.
- It is the **reviewer's** job to detect when its angle has nothing meaningful to evaluate (no auth touched → \`security\` will \`skip\` all its checks; no new chunks / no SQL → \`performance\` will \`skip\` likewise). Do NOT pre-prune the angle list to "save reviewer time" — every angle × area pair is spawned regardless, and reviewers who have nothing to review return \`pass\` quickly via \`skip\`. Your job here is sizing **areas**, not selecting **angles**.

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

${agentExecutionLogRules({ ticketLabel, seq, agentName: `step-7-coordinator-pass-${pass}` })}
`
}

// ============================================================
// Runner
// ============================================================

export async function runDeepReviewCoordinator(args: {
  ctx: AgentRunContext
  pass: number
  baseCommitSha: string
  githubRemoteUrl: string | undefined
  baseBranch: string
}): Promise<RunAgentWithHookResult<DeepReviewCoordinatorResult>> {
  "use workflow"
  const { ctx, pass, baseCommitSha, githubRemoteUrl, baseBranch } = args
  return runAgentWithHook<DeepReviewCoordinatorResult>({
    repoId: ctx.repoId,
    initBranch: ctx.initBranch,
    linearChannelId: ctx.linearChannelId,
    name: `Step 7 Coordinator (pass ${pass})`,
    hookKey: ctx.hookKey,
    prompt: buildDeepReviewCoordinatorPrompt({
      ticketLabel: ctx.ticketLabel,
      baseCommitSha,
      pass,
      seq: ctx.logSeq,
      githubRemoteUrl,
      baseBranch,
    }),
    resultSchema: z.toJSONSchema(deepReviewCoordinatorResultSchema),
  })
}
