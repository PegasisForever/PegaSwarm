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

Shallow Review (6b) already merged upstream (\`${baseBranch}\` on \`${githubRemoteUrl}\`) into HEAD; do not merge again. Compute the anchor so downstream reviewers' \`git diff $ANCHOR..HEAD\` shows only the agent's net contribution:

\`\`\`
gh auth setup-git
git remote add github ${githubRemoteUrl} 2>/dev/null || git remote set-url github ${githubRemoteUrl}
git fetch github ${baseBranch}
ANCHOR=$(git merge-base HEAD github/${baseBranch})
\`\`\`

Return \`$ANCHOR\` as \`deepReviewAnchorSha\`. If the fetch fails, fall back to \`ANCHOR=${baseCommitSha}\`.

`
    : `# Step 0 — Compute the diff anchor

No GitHub remote configured. Set \`deepReviewAnchorSha = ${baseCommitSha}\` and use \`git diff ${baseCommitSha}..HEAD\` below.

`

  return `You are the **Step 7 Feature Area Coordinator** for ticket ${ticketLabel} (deep-review pass ${pass}).

${anchorBlock}# What you read
- Cumulative diff via \`git diff $ANCHOR..HEAD\`. If \`$ANCHOR\` isn't reachable (shallow clone), deepen with \`git fetch --depth=100 origin $ANCHOR\` (or \`--unshallow\`).
- Planning artifacts: \`${FILES.prd.path(ticketLabel)}\`, \`${FILES.uiDesign.path(ticketLabel)}\`, \`${FILES.techPlan.path(ticketLabel)}\`, \`${FILES.tasks.path(ticketLabel)}\`, \`${FILES.projectContext.path(ticketLabel)}\` (if present).

# Behavior
1. Identify distinct functional **areas** in the diff (e.g. \`checkout-flow\`, \`user-profile\`, \`notifications-pipeline\`). For each, give an \`id\` (kebab-case, used as the area filename slug), a one-line \`description\`, and \`touchedFiles\` (relative paths). The orchestrator injects each area's \`touchedFiles\` directly into the downstream angle reviewer's per-invocation prompt args — no file artifact is needed.
2. Identify which **cross-cutting checks** are relevant. Available: ${CROSS_CUTTING_CHECKS.map((c) => `\`${c}\``).join(", ")}. Include only ones with actual work to evaluate (concrete include-triggers below).
3. Return JSON matching the schema below. Do not write any files — the orchestrator routes reviewers and forwards \`touchedFiles\` straight from your return value.

# Expected return shape (inline schema)

\`\`\`ts
{
  status: "DONE" | "BLOCKED" | "FAILED",
  deepReviewAnchorSha: string,
  areas: Array<{ id: string; description: string; touchedFiles: string[] }>,
  crossCuttingChecks: Array<${CROSS_CUTTING_CHECKS.map((c) => `"${c}"`).join(" | ")}>,
}
\`\`\`

\`NO_OP\` is NOT a valid status for the coordinator — the shared common-values list mentions it ("inspected prior artifacts, nothing in your area needs to change") but that semantic doesn't apply here. When the diff has no reviewable areas AND no cross-cutting checks apply, return \`status: "DONE"\` with \`areas: []\` and \`crossCuttingChecks: []\`. Never return \`NO_OP\`.

# Cross-cutting check include-triggers (apply literally)

- \`migration-safety\` — include iff \`git diff $ANCHOR..HEAD\` touches any migration file. Glob patterns: \`*/migrations/*\`, \`prisma/migrations/**\`, Knex \`*.up.{js,ts}\` / \`*.down.{js,ts}\` pairs, Django \`*/migrations/*.py\`, Rails \`db/migrate/*.rb\`, Flyway/Liquibase \`V*__*.sql\`.
- \`public-api-surface\` — include iff the diff changes any exported symbol (TS/JS \`export\` additions, removals, signature changes) OR modifies \`package.json#exports\` / \`package.json#main\` / \`package.json#bin\` / a public OpenAPI / GraphQL schema file.

# Area sizing
**Each area ≈ one day of senior-engineer review work.** A small single-component feature (~few hundred LOC, one folder) is **one area** — don't split a coherent feature by sub-folder or file. A change genuinely spanning multiple concerns (new UI + new endpoint + migration; or refactor touching auth + routing + theming) is **multiple areas**, sized ~1 day each. Under a few hours → fold in or drop; multiple days → split along a real seam (module / concern / code-owner).

The matrix multiplies: each area spawns 6 angle reviewers (\`desktop-ux\`, \`mobile-ux\`, \`security\`, \`performance\`, \`correctness\`, \`simplify\`). Spend areas like a budget.

# Notes
- Empty \`areas\` is allowed; only cross-cutting reviewers run then.
- Shared files between areas are fine — note it in the description.
- Don't pre-prune angles — every (angle × area) pair is spawned and irrelevant ones \`skip\` themselves. Your job is sizing **areas**, not selecting **angles**.

${PIPELINE_OVERVIEW}

${TOOL_NAMING_NOTE}

${STATUS_RULES}

**Coordinator override of the commit-and-push rule.** The Coordinator has no artifact files (the entire output is the JSON return). On \`DONE\`, commit and push the agent log only — there is nothing else to commit. \`NO_OP\` is never a valid status here (see "Expected return shape" above).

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
