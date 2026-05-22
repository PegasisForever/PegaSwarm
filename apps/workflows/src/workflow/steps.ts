import { type StartAgentRunRequest } from "@pegaswarm/contracts"
import { z } from "zod"
import {
  createGitDaemonRepo,
  setAgentRunStatusSuffix,
  startAgentRun,
} from "../clients/backend.ts"

// ============================================================
// Phase 1: Planning
// ============================================================

export const prdAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    commentMdShareUrl: z.string(),
    summary: z.string(),
  }),
  z.object({ status: z.literal("NO_OP") }),
])
export type PrdAgentResult = z.infer<typeof prdAgentResultSchema>

export const technicalPlanAgentResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("DONE"), summary: z.string() }),
  z.object({ status: z.literal("NO_OP") }),
])
export type TechnicalPlanAgentResult = z.infer<
  typeof technicalPlanAgentResultSchema
>

export const uiDesignAgentResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("DONE"), summary: z.string() }),
  z.object({ status: z.literal("NO_OP") }),
])
export type UiDesignAgentResult = z.infer<typeof uiDesignAgentResultSchema>

export const planningConsistencyCheckResultSchema = z.discriminatedUnion(
  "verdict",
  [
    z.object({
      verdict: z.literal("consistent"),
      reportPath: z.string(),
    }),
    z.object({
      verdict: z.literal("inconsistent"),
      jumpTo: z.enum(["prd", "technical-plan", "ui-design"]),
      reportPath: z.string(),
    }),
  ],
)
export type PlanningConsistencyCheckResult = z.infer<
  typeof planningConsistencyCheckResultSchema
>

// ============================================================
// Phase 2: Implementation
// ============================================================

export const taskCreationAgentResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("DONE"), taskCount: z.number() }),
  z.object({ status: z.literal("NO_OP") }),
])
export type TaskCreationAgentResult = z.infer<
  typeof taskCreationAgentResultSchema
>

export const taskAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    taskId: z.string(),
    discoveredTaskIds: z.array(z.string()),
  }),
  z.object({ status: z.literal("NO_OP") }),
  z.object({
    status: z.literal("BLOCKED"),
    taskId: z.string(),
    conflictPath: z.string(),
  }),
])
export type TaskAgentResult = z.infer<typeof taskAgentResultSchema>

export const shallowReviewAgentResultSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  findingsPath: z.string(),
  mechanicalChecks: z.record(
    z.string(),
    z.enum(["pass", "fail", "skip"]),
  ),
})
export type ShallowReviewAgentResult = z.infer<
  typeof shallowReviewAgentResultSchema
>

export const postImplConsistencyCheckResultSchema = z.discriminatedUnion(
  "verdict",
  [
    z.object({ verdict: z.literal("continue"), reportPath: z.string() }),
    z.object({
      verdict: z.literal("loop-back"),
      jumpTo: z.enum(["prd", "technical-plan", "ui-design", "task-creation"]),
      reportPath: z.string(),
    }),
  ],
)
export type PostImplConsistencyCheckResult = z.infer<
  typeof postImplConsistencyCheckResultSchema
>

// ============================================================
// Phase 3: Deep Review
// ============================================================

export const featureAreaCoordinatorResultSchema = z.object({
  featureAreas: z.array(z.string()),
  /** Subset of: "migration-safety", "api-surface", etc. */
  crossCuttingChecks: z.array(z.string()),
})
export type FeatureAreaCoordinatorResult = z.infer<
  typeof featureAreaCoordinatorResultSchema
>

export const deepReviewAgentResultSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  findingsPath: z.string(),
  mechanicalChecks: z.record(
    z.string(),
    z.enum(["pass", "fail", "skip"]),
  ),
})
export type DeepReviewAgentResult = z.infer<typeof deepReviewAgentResultSchema>

export const mergeFindingsAgentResultSchema = z.object({
  mergedBranches: z.array(z.string()),
  conflictsResolved: z.number(),
})
export type MergeFindingsAgentResult = z.infer<
  typeof mergeFindingsAgentResultSchema
>

export const postDeepConsistencyCheckResultSchema = z.discriminatedUnion(
  "verdict",
  [
    z.object({ verdict: z.literal("proceed"), reportPath: z.string() }),
    z.object({
      verdict: z.literal("loop-back"),
      jumpTo: z.enum(["prd", "technical-plan", "ui-design", "task-creation"]),
      reportPath: z.string(),
    }),
  ],
)
export type PostDeepConsistencyCheckResult = z.infer<
  typeof postDeepConsistencyCheckResultSchema
>

// ============================================================
// Phase 4: Finalize
// ============================================================

export const prAgentResultSchema = z.object({
  prUrl: z.string(),
})
export type PrAgentResult = z.infer<typeof prAgentResultSchema>

// ============================================================
// Steps
// ============================================================

export async function createGitDaemonRepoStep(): Promise<string> {
  "use step"
  return createGitDaemonRepo()
}
createGitDaemonRepoStep.maxRetries = 0

export async function runAgentStep(
  request: StartAgentRunRequest,
): Promise<void> {
  "use step"
  await startAgentRun(request)
}
runAgentStep.maxRetries = 0

export async function setAgentRunStatusSuffixStep(
  request: Parameters<typeof setAgentRunStatusSuffix>[0],
): Promise<void> {
  "use step"
  await setAgentRunStatusSuffix(request)
}
setAgentRunStatusSuffixStep.maxRetries = 0
