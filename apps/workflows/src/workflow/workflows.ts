import type { StartPegaSwarmWorkflowRequest } from "@pegaswarm/contracts"
import { FatalError } from "workflow"
import { z } from "zod"
import { agentModelID, agentProviderID, agentVariant } from "../config.ts"
import {
  buildCrossCuttingCheckPrompt,
  buildDeepReviewAgentPrompt,
  buildFeatureAreaCoordinatorPrompt,
  buildMergeFindingsAgentPrompt,
  buildPlanningConsistencyCheckPrompt,
  buildPostDeepConsistencyCheckPrompt,
  buildPostImplConsistencyCheckPrompt,
  buildPrAgentPrompt,
  buildPrdAgentPrompt,
  buildShallowReviewAgentPrompt,
  buildTaskAgentPrompt,
  buildTaskCreationAgentPrompt,
  buildTechnicalPlanAgentPrompt,
  buildUiDesignAgentPrompt,
  DEEP_REVIEW_ANGLES,
} from "./prompts.ts"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "./run-agent-with-hook.ts"
import {
  createGitDaemonRepoStep,
  deepReviewAgentResultSchema,
  featureAreaCoordinatorResultSchema,
  mergeFindingsAgentResultSchema,
  planningConsistencyCheckResultSchema,
  postDeepConsistencyCheckResultSchema,
  postImplConsistencyCheckResultSchema,
  prAgentResultSchema,
  prdAgentResultSchema,
  setAgentRunStatusSuffixStep,
  shallowReviewAgentResultSchema,
  taskAgentResultSchema,
  taskCreationAgentResultSchema,
  technicalPlanAgentResultSchema,
  uiDesignAgentResultSchema,
  type DeepReviewAgentResult,
  type FeatureAreaCoordinatorResult,
  type MergeFindingsAgentResult,
  type PlanningConsistencyCheckResult,
  type PostDeepConsistencyCheckResult,
  type PostImplConsistencyCheckResult,
  type PrAgentResult,
  type PrdAgentResult,
  type ShallowReviewAgentResult,
  type TaskAgentResult,
  type TaskCreationAgentResult,
  type TechnicalPlanAgentResult,
  type UiDesignAgentResult,
} from "./steps.ts"

export type PegaSwarmWorkflowInput = StartPegaSwarmWorkflowRequest

const MAX_ITERATIONS = 10

type PlanningStep = "prd" | "technical-plan" | "ui-design"
type ImplStep = PlanningStep | "task-creation"

/**
 * Top-level orchestrator: drives the full Phase 1 → Phase 4 feedback loop.
 *
 * State is persisted on the branch as files (see docs/${ticketLabel}/). The
 * orchestrator itself is stateless — local variables only track which step
 * to run next. The workflow framework replays deterministically, so plain
 * `let` counters and switch state are safe across suspensions.
 */
export async function pegaSwarmWorkflow(
  input: PegaSwarmWorkflowInput,
): Promise<void> {
  "use workflow"

  const repoId = await createGitDaemonRepoStep()
  const ticketLabel = input.ticketLabel
  const baseBranch = input.baseBranch ?? "main"
  const githubRemoteUrl = input.githubRemoteUrl

  // Branch the next agent should fork from. Starts undefined (harness picks
  // the daemon's default); each agent's returned branch becomes the next
  // agent's initBranch, chaining all work on a single linear history.
  let initBranch: string | undefined = undefined

  // Deterministic counter for hook tokens. Pure workflow-scope increments
  // are replay-safe.
  let hookCounter = 0
  const nextHookKey = (label: string): string =>
    `${(++hookCounter).toString().padStart(3, "0")}-${label}`

  const linearEnabledParams = {
    repoId,
    modelID: agentModelID,
    providerID: agentProviderID,
    variant: agentVariant,
    doubleCheck: false,
    linearChannelId: input.linearChannelId,
  }
  const linearDisabledParams = {
    repoId,
    modelID: agentModelID,
    providerID: agentProviderID,
    variant: agentVariant,
    doubleCheck: false,
    // Only PRD / Technical Plan / UI Design agents may post Linear questions.
    linearChannelId: undefined,
  }

  // Track which planning step to (re-)enter the planning loop at. Default
  // is "prd" on the first pass; loop-back from a consistency check may
  // override this.
  let nextPlanningStep: PlanningStep = "prd"
  let planningIteration = 0
  let implIteration = 0
  let deepIteration = 0

  // Whether the next iteration of the implementation loop has outstanding
  // review findings to address first.
  let outstandingReview = false

  let globalIteration = 0

  // Top-level pipeline state machine.
  type Phase =
    | { kind: "planning"; entry: PlanningStep }
    | { kind: "task-creation" }
    | { kind: "implementation" }
    | { kind: "deep-review" }
    | { kind: "pr" }
    | { kind: "done"; prUrl: string }

  let phase: Phase = { kind: "planning", entry: "prd" }

  while (phase.kind !== "done") {
    if (globalIteration >= MAX_ITERATIONS) {
      throw new FatalError(
        `Pipeline exceeded ${MAX_ITERATIONS} iterations without completing — aborting.`,
      )
    }
    globalIteration++

    if (phase.kind === "planning") {
      nextPlanningStep = phase.entry
      const result = await runPlanningPhase()
      if (result === "done") {
        phase = { kind: "task-creation" }
      } else {
        // Planning consistency check kept looping inside itself; that's
        // a separate inner counter (still capped by MAX_ITERATIONS).
        throw new FatalError(
          "Planning consistency check failed to converge within bounds.",
        )
      }
      continue
    }

    if (phase.kind === "task-creation") {
      await runTaskCreation()
      outstandingReview = false
      phase = { kind: "implementation" }
      continue
    }

    if (phase.kind === "implementation") {
      const result = await runImplementationLoop()
      if (result.kind === "complete") {
        phase = { kind: "deep-review" }
      } else {
        // loop-back: re-enter at the indicated step
        phase = mapJumpToPhase(result.jumpTo)
      }
      continue
    }

    if (phase.kind === "deep-review") {
      const result = await runDeepReviewPhase()
      if (result.kind === "proceed") {
        phase = { kind: "pr" }
      } else {
        phase = mapJumpToPhase(result.jumpTo)
      }
      continue
    }

    if (phase.kind === "pr") {
      const prUrl = await runPrSubmission()
      phase = { kind: "done", prUrl }
      continue
    }
  }

  // Note: `phase.kind === "done"` here, but TypeScript can't narrow it post-loop.

  // ============================================================
  // Helpers (closures over the workflow's local state)
  // ============================================================

  function mapJumpToPhase(
    jumpTo: PlanningStep | "task-creation",
  ): Phase {
    if (jumpTo === "task-creation") return { kind: "task-creation" }
    return { kind: "planning", entry: jumpTo }
  }

  async function runPlanningPhase(): Promise<"done"> {
    let innerIter = 0
    while (innerIter < MAX_ITERATIONS) {
      innerIter++
      planningIteration++

      // Execute the planning chain starting at nextPlanningStep. Steps after
      // it are also re-executed (they read updated upstream artifacts; each
      // agent decides to NO_OP if no change is needed).
      const order: PlanningStep[] = ["prd", "technical-plan", "ui-design"]
      const startIdx = order.indexOf(nextPlanningStep)

      let hasPriorPrd = planningIteration > 1
      let hasPriorPlan = planningIteration > 1
      let hasPriorDesign = planningIteration > 1
      // If we're not entering at PRD, then prior artifacts of earlier steps
      // necessarily exist already.
      if (startIdx >= 1) hasPriorPrd = true
      if (startIdx >= 2) hasPriorPlan = true

      for (let i = startIdx; i < order.length; i++) {
        const step = order[i]!
        if (step === "prd") {
          const out = await runPrdAgent(hasPriorPrd)
          // If user has not yet approved, the agent blocks internally — by
          // the time it returns DONE, approval has happened.
          if (out.result.status === "DONE") {
            await setAgentRunStatusSuffixStep({
              hookToken: out.hookToken,
              text: `[PRD](${out.result.commentMdShareUrl})`,
            })
          }
          hasPriorPrd = true
        } else if (step === "technical-plan") {
          await runTechnicalPlanAgent(hasPriorPlan)
          hasPriorPlan = true
        } else if (step === "ui-design") {
          await runUiDesignAgent(hasPriorDesign)
          hasPriorDesign = true
        }
      }

      // Run consistency check
      const cc = await runPlanningConsistencyCheck()
      if (cc.result.verdict === "consistent") {
        return "done"
      }
      // Re-enter at the indicated step on the next iteration
      nextPlanningStep = cc.result.jumpTo
    }
    throw new FatalError(
      `Planning phase failed to converge after ${MAX_ITERATIONS} sub-iterations.`,
    )
  }

  async function runPrdAgent(hasPriorPrd: boolean) {
    const out = await runAgentWithHook<PrdAgentResult>({
      ...linearEnabledParams,
      name: `Write PRD (iter ${planningIteration})`,
      prompt: buildPrdAgentPrompt({
        ticketLabel,
        iteration: planningIteration,
        hasPriorPrd,
      }),
      resultSchema: z.toJSONSchema(prdAgentResultSchema),
      initBranch,
      hookKey: nextHookKey("prd"),
    })
    initBranch = out.branch
    return out
  }

  async function runTechnicalPlanAgent(hasPriorPlan: boolean) {
    const out = await runAgentWithHook<TechnicalPlanAgentResult>({
      ...linearEnabledParams,
      name: `Technical Plan (iter ${planningIteration})`,
      prompt: buildTechnicalPlanAgentPrompt({
        ticketLabel,
        iteration: planningIteration,
        hasPriorPlan,
      }),
      resultSchema: z.toJSONSchema(technicalPlanAgentResultSchema),
      initBranch,
      hookKey: nextHookKey("technical-plan"),
    })
    initBranch = out.branch
    return out
  }

  async function runUiDesignAgent(hasPriorDesign: boolean) {
    const out = await runAgentWithHook<UiDesignAgentResult>({
      ...linearEnabledParams,
      name: `UI Design (iter ${planningIteration})`,
      prompt: buildUiDesignAgentPrompt({
        ticketLabel,
        iteration: planningIteration,
        hasPriorDesign,
      }),
      resultSchema: z.toJSONSchema(uiDesignAgentResultSchema),
      initBranch,
      hookKey: nextHookKey("ui-design"),
    })
    initBranch = out.branch
    return out
  }

  async function runPlanningConsistencyCheck() {
    const out = await runAgentWithHook<PlanningConsistencyCheckResult>({
      ...linearDisabledParams,
      name: `Planning CC (iter ${planningIteration})`,
      prompt: buildPlanningConsistencyCheckPrompt({
        ticketLabel,
        iteration: planningIteration,
      }),
      resultSchema: z.toJSONSchema(planningConsistencyCheckResultSchema),
      initBranch,
      hookKey: nextHookKey("planning-cc"),
    })
    initBranch = out.branch
    return out
  }

  async function runTaskCreation(): Promise<void> {
    const out = await runAgentWithHook<TaskCreationAgentResult>({
      ...linearDisabledParams,
      name: `Task Creation`,
      prompt: buildTaskCreationAgentPrompt({ ticketLabel }),
      resultSchema: z.toJSONSchema(taskCreationAgentResultSchema),
      initBranch,
      hookKey: nextHookKey("task-creation"),
    })
    initBranch = out.branch
  }

  async function runImplementationLoop(): Promise<
    { kind: "complete" } | { kind: "loop-back"; jumpTo: ImplStep }
  > {
    let innerIter = 0
    while (innerIter < MAX_ITERATIONS) {
      innerIter++
      implIteration++

      // 2b-i: Task agent
      const taskOut = await runAgentWithHook<TaskAgentResult>({
        ...linearDisabledParams,
        name: `Task (iter ${implIteration})`,
        prompt: buildTaskAgentPrompt({
          ticketLabel,
          iteration: implIteration,
          hasOutstandingReview: outstandingReview,
        }),
        resultSchema: z.toJSONSchema(taskAgentResultSchema),
        initBranch,
        hookKey: nextHookKey("task"),
      })
      initBranch = taskOut.branch

      if (taskOut.result.status === "NO_OP") {
        return { kind: "complete" }
      }

      if (taskOut.result.status === "BLOCKED") {
        // Go straight to consistency check
        const cc = await runPostImplConsistencyCheck()
        if (cc.result.verdict === "loop-back") {
          return { kind: "loop-back", jumpTo: cc.result.jumpTo }
        }
        outstandingReview = false
        continue
      }

      // status === "DONE": run shallow review
      const reviewOut = await runAgentWithHook<ShallowReviewAgentResult>({
        ...linearDisabledParams,
        name: `Shallow Review (iter ${implIteration})`,
        prompt: buildShallowReviewAgentPrompt({
          ticketLabel,
          iteration: implIteration,
          taskId: taskOut.result.taskId,
        }),
        resultSchema: z.toJSONSchema(shallowReviewAgentResultSchema),
        initBranch,
        hookKey: nextHookKey("shallow-review"),
      })
      initBranch = reviewOut.branch

      if (reviewOut.result.verdict === "pass") {
        outstandingReview = false
        continue
      }

      // Shallow review failed: consistency check decides routing
      const cc = await runPostImplConsistencyCheck()
      if (cc.result.verdict === "loop-back") {
        return { kind: "loop-back", jumpTo: cc.result.jumpTo }
      }
      // continue: next task agent picks up the findings
      outstandingReview = true
    }
    throw new FatalError(
      `Implementation loop exceeded ${MAX_ITERATIONS} sub-iterations.`,
    )
  }

  async function runPostImplConsistencyCheck() {
    const out = await runAgentWithHook<PostImplConsistencyCheckResult>({
      ...linearDisabledParams,
      name: `Post-Impl CC (iter ${implIteration})`,
      prompt: buildPostImplConsistencyCheckPrompt({
        ticketLabel,
        iteration: implIteration,
      }),
      resultSchema: z.toJSONSchema(postImplConsistencyCheckResultSchema),
      initBranch,
      hookKey: nextHookKey("post-impl-cc"),
    })
    initBranch = out.branch
    return out
  }

  async function runDeepReviewPhase(): Promise<
    { kind: "proceed" } | { kind: "loop-back"; jumpTo: ImplStep }
  > {
    deepIteration++

    // 3a-coord: Feature area coordinator
    const coord = await runAgentWithHook<FeatureAreaCoordinatorResult>({
      ...linearDisabledParams,
      name: `Feature Area Coordinator (iter ${deepIteration})`,
      prompt: buildFeatureAreaCoordinatorPrompt({ ticketLabel, baseBranch }),
      resultSchema: z.toJSONSchema(featureAreaCoordinatorResultSchema),
      initBranch,
      hookKey: nextHookKey("coord"),
    })
    initBranch = coord.branch

    // 3a: Deep review agents run in parallel.
    // Each forks from the coordinator's branch (the common ancestor below)
    // and pushes its own branch with findings on a unique file path.
    // After all parallel agents complete, a merge agent fetches every
    // resulting branch and merges them back into a single branch.
    const branchBeforeParallel = initBranch
    const reviewPromises: Promise<
      RunAgentWithHookResult<DeepReviewAgentResult>
    >[] = []

    for (const area of coord.result.featureAreas) {
      for (const angle of DEEP_REVIEW_ANGLES) {
        reviewPromises.push(
          runAgentWithHook<DeepReviewAgentResult>({
            ...linearDisabledParams,
            name: `Deep Review ${angle}/${area}`,
            prompt: buildDeepReviewAgentPrompt({
              ticketLabel,
              angle,
              area,
              baseBranch,
            }),
            resultSchema: z.toJSONSchema(deepReviewAgentResultSchema),
            initBranch: branchBeforeParallel,
            hookKey: nextHookKey(`deep-${angle}-${area}`),
          }),
        )
      }
    }

    for (const checkName of coord.result.crossCuttingChecks) {
      reviewPromises.push(
        runAgentWithHook<DeepReviewAgentResult>({
          ...linearDisabledParams,
          name: `Cross-cutting: ${checkName}`,
          prompt: buildCrossCuttingCheckPrompt({
            ticketLabel,
            checkName,
            baseBranch,
          }),
          resultSchema: z.toJSONSchema(deepReviewAgentResultSchema),
          initBranch: branchBeforeParallel,
          hookKey: nextHookKey(`cross-${checkName}`),
        }),
      )
    }

    const reviewOutcomes = await Promise.all(reviewPromises)
    const branchesToMerge = reviewOutcomes.map((r) => r.branch)

    // Fan-in merge: only needed when at least one parallel review ran.
    if (branchesToMerge.length > 0) {
      const mergeOut: RunAgentWithHookResult<MergeFindingsAgentResult> =
        await runAgentWithHook<MergeFindingsAgentResult>({
          ...linearDisabledParams,
          name: `Merge Deep Review Findings (iter ${deepIteration})`,
          prompt: buildMergeFindingsAgentPrompt({
            ticketLabel,
            branches: branchesToMerge,
          }),
          resultSchema: z.toJSONSchema(mergeFindingsAgentResultSchema),
          initBranch: branchBeforeParallel,
          hookKey: nextHookKey("merge-findings"),
        })
      initBranch = mergeOut.branch
    }

    // 3b: Post-deep consistency check
    const cc = await runAgentWithHook<PostDeepConsistencyCheckResult>({
      ...linearDisabledParams,
      name: `Post-Deep CC (iter ${deepIteration})`,
      prompt: buildPostDeepConsistencyCheckPrompt({
        ticketLabel,
        iteration: deepIteration,
      }),
      resultSchema: z.toJSONSchema(postDeepConsistencyCheckResultSchema),
      initBranch,
      hookKey: nextHookKey("post-deep-cc"),
    })
    initBranch = cc.branch

    if (cc.result.verdict === "proceed") {
      return { kind: "proceed" }
    }
    return { kind: "loop-back", jumpTo: cc.result.jumpTo }
  }

  async function runPrSubmission(): Promise<string> {
    const out = await runAgentWithHook<PrAgentResult>({
      ...linearDisabledParams,
      name: `Submit PR`,
      prompt: buildPrAgentPrompt({
        ticketLabel,
        baseBranch,
        githubRemoteUrl,
      }),
      resultSchema: z.toJSONSchema(prAgentResultSchema),
      initBranch,
      hookKey: nextHookKey("pr"),
    })
    initBranch = out.branch
    return out.result.prUrl
  }
}
