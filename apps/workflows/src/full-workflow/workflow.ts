import type { StartPegaSwarmWorkflowRequest } from "@pegaswarm/contracts"
import { FatalError, getWorkflowMetadata } from "workflow"
import { createGitDaemonRepoStep } from "../common/steps.ts"
import type { AgentRunContext } from "./context.ts"
import { runConsistencyReviewerAgent } from "./consistency-reviewer.ts"
import {
  DEEP_REVIEW_ANGLES,
  runDeepReviewCoordinator,
} from "./deep-review-coordinator.ts"
import { runDeepReviewAngleAgent } from "./deep-review-angle.ts"
import { runDeepReviewCrossCuttingAgent } from "./deep-review-cross-cutting.ts"
import { runMergeFindingsAgent } from "./merge-findings.ts"
import { runPrAgent } from "./pr.ts"
import { runPrdAgent } from "./prd.ts"
import {
  runRouterModeA,
  runRouterModeBDeep,
  runRouterModeBPrototype,
  runRouterModeC,
} from "./router.ts"
import {
  runShallowReviewPostBlocked,
  runShallowReviewPostDone,
} from "./shallow-review.ts"
import { runTaskAgent } from "./task.ts"
import {
  runTaskCreationAgent,
  type TaskEntry,
} from "./task-creation.ts"
import { runTechPlanAgent } from "./tech-plan.ts"
import { runUiDesignAgent } from "./ui-design.ts"
import { runUiReviewerAgent } from "./ui-reviewer.ts"

export type FullWorkflowInput = StartPegaSwarmWorkflowRequest

const DEFAULT_GLOBAL_ITERATION_CAP = 100

/**
 * Maximum Task agents dispatched concurrently in a single batch of the
 * implementation loop. Matches the backend's concurrent-agentRun cap — going
 * wider just queues; going narrower wastes the slot. Update both in lockstep.
 */
const IMPL_LOOP_BATCH_SIZE = 2

type PlanningStep = "prd" | "ui-design" | "tech-plan"
type ReentryStep = PlanningStep | "task-creation"

/**
 * Top-level orchestrator for the full-workflow pipeline. Implements:
 *   - Prototype loop (steps 1-6) with open-questions short-circuit
 *   - Task creation (step 7)
 *   - Implementation loop (steps 8a/8b)
 *   - Deep review (step 9) + post-deep-review Router (step 10)
 *   - Long-lived PR (step 11)
 *
 * State (branch chain, iteration counters, gate state) lives as plain
 * mutable locals; the workflow framework replays deterministically.
 */
export async function fullWorkflow(input: FullWorkflowInput): Promise<void> {
  "use workflow"

  // --------------------------------------------------------------
  // Setup
  // --------------------------------------------------------------
  const { repoId, headSha: baseCommitSha } = await createGitDaemonRepoStep()
  const ticketLabel = input.ticketLabel
  const baseBranch = input.baseBranch ?? "main"
  const githubRemoteUrl = input.githubRemoteUrl
  const linearChannelId = input.linearChannelId
  const { workflowRunId } = getWorkflowMetadata()

  let initBranch: string | undefined = undefined

  // Deterministic counters
  let hookCounter = 0
  const nextHookKey = (label: string): string =>
    `${(++hookCounter).toString().padStart(4, "0")}-${label}`

  let logSeq = 0
  const nextLogSeq = (): number => ++logSeq

  // Iteration counters (spec § Iteration counters)
  let N = 0 // prototype validation attempt
  let M = 0 // implementation-loop iteration
  let K = 0 // deep-review pass
  let globalIter = 0
  let globalIterCap = DEFAULT_GLOBAL_ITERATION_CAP

  // Pipeline state
  let prUrl: string | undefined = undefined
  let prInvocationIndex = 0
  let entry: {
    proto: PlanningStep | null
    needsTaskCreation: boolean
    needsImpl: boolean
    needsDeepReview: boolean
  } = {
    proto: "prd",
    needsTaskCreation: true,
    needsImpl: true,
    needsDeepReview: true,
  }
  let loopBackReason: string | null = null

  // --------------------------------------------------------------
  // Helpers
  // --------------------------------------------------------------

  /**
   * Builds the per-agent run context. Picks linearChannelId based on
   * spec rules — only PRD (for context reads), Router, and PR agent get it;
   * everyone else has Linear MCP tools locked down via undefined.
   */
  const makeCtx = (args: {
    label: string
    linearAccess: "enabled" | "disabled"
  }): AgentRunContext => ({
    repoId,
    ticketLabel,
    initBranch,
    linearChannelId:
      args.linearAccess === "enabled" ? linearChannelId : undefined,
    hookKey: nextHookKey(args.label),
    logSeq: nextLogSeq(),
  })

  /** Increment the global iteration counter and escalate via Mode C if capped. */
  const tickGlobalIteration = async (): Promise<void> => {
    if (globalIter < globalIterCap) {
      globalIter++
      return
    }
    // Cap exceeded — invoke Router Mode C
    const isoTs = `${workflowRunId}-${globalIter}-cap`
    const ctx = makeCtx({ label: "router-c", linearAccess: "enabled" })
    const c = await runRouterModeC({
      ctx,
      isoTs,
      reason: `Global iteration cap of ${globalIterCap} exceeded.`,
      contextBlob: `globalIter=${globalIter}, N=${N}, M=${M}, K=${K}, prUrl=${prUrl ?? "n/a"}`,
    })
    initBranch = c.branch
    switch (c.result.action) {
      case "raise-cap":
        globalIterCap += c.result.additionalIterations
        globalIter++ // count the Mode C invocation itself
        return
      case "abort":
        throw new FatalError(
          `Pipeline aborted by human after iteration cap (${globalIter}/${globalIterCap}).`,
        )
      case "loop-back": {
        const jumpTo = c.result.jumpTo
        if (jumpTo === "task-creation") {
          entry = {
            proto: null,
            needsTaskCreation: true,
            needsImpl: true,
            needsDeepReview: true,
          }
        } else {
          entry = {
            proto: jumpTo,
            needsTaskCreation: true,
            needsImpl: true,
            needsDeepReview: true,
          }
        }
        globalIterCap += 20 // give the loop-back room to complete
        globalIter++
        return
      }
    }
  }

  // --------------------------------------------------------------
  // Sub-orchestrators
  // --------------------------------------------------------------

  /** Runs steps 1-6 once: open-questions short-circuit loop, then reviewers, then Router B. */
  async function runPrototypeLoop(): Promise<
    { verdict: "proceed" } | { verdict: "loop-back"; jumpTo: PlanningStep }
  > {
    let chainEntry: PlanningStep = entry.proto ?? "prd"

    // ---- Open-questions short-circuit loop ----
    let oqInnerIter = 0
    while (true) {
      if (oqInnerIter >= 10) {
        // Defensive bound; the open-questions loop should converge quickly.
        throw new FatalError(
          `Open-questions short-circuit failed to converge after 10 sub-iterations (N=${N}).`,
        )
      }
      oqInnerIter++
      // Every (re-)entry at step 1/2/3 advances the prototype counter — initial
      // run, open-questions short-circuit loop-back, and incorporation passes
      // all get their own findings/prototype/iteration-<N>/ directory.
      N++

      // Run planning chain from chainEntry forward through tech-plan
      const order: PlanningStep[] = ["prd", "ui-design", "tech-plan"]
      const startIdx = order.indexOf(chainEntry)

      let techPlanState:
        | { verdict: "has-open" }
        | { verdict: "needs-incorporation"; earliestSourceStep: PlanningStep }
        | { verdict: "all-terminal" }
        | null = null

      for (let i = startIdx; i < order.length; i++) {
        const step = order[i]!

        if (step === "prd") {
          const out = await runPrdAgent({
            ctx: makeCtx({ label: "prd", linearAccess: "enabled" }),
            iteration: N,
            loopBackReason,
          })
          initBranch = out.branch
        } else if (step === "ui-design") {
          const out = await runUiDesignAgent({
            ctx: makeCtx({ label: "ui-design", linearAccess: "disabled" }),
            iteration: N,
            loopBackReason,
          })
          initBranch = out.branch
          if (out.result.status === "BLOCKED") {
            // Missing-prerequisite (e.g., no Storybook). Escalate via Mode C.
            const isoTs = `${workflowRunId}-${N}-ui-blocked`
            const c = await runRouterModeC({
              ctx: makeCtx({ label: "router-c", linearAccess: "enabled" }),
              isoTs,
              reason: `UI Design agent returned BLOCKED: ${out.result.reason}`,
              contextBlob: `N=${N}, step=ui-design`,
            })
            initBranch = c.branch
            if (c.result.action === "abort") {
              throw new FatalError(
                `Pipeline aborted by human (UI Design BLOCKED: ${out.result.reason}).`,
              )
            }
            // For raise-cap / loop-back, treat as a loop-back to ui-design or whatever the human said.
            if (
              c.result.action === "loop-back" &&
              c.result.jumpTo !== "task-creation"
            ) {
              return { verdict: "loop-back", jumpTo: c.result.jumpTo }
            }
            // Else: try ui-design again on the next outer iteration.
            return { verdict: "loop-back", jumpTo: "ui-design" }
          }
        } else if (step === "tech-plan") {
          const out = await runTechPlanAgent({
            ctx: makeCtx({ label: "tech-plan", linearAccess: "disabled" }),
            iteration: N,
            loopBackReason,
          })
          initBranch = out.branch
          // Capture open-questions aggregate state for the short-circuit.
          techPlanState = out.result.openQuestionsState
        }
      }

      if (techPlanState === null) {
        // chainEntry was higher than tech-plan? Defensive.
        throw new FatalError(
          "Tech Plan agent did not run; open-questions state unknown.",
        )
      }

      // Apply the deterministic post-step-3 check.
      if (techPlanState.verdict === "has-open") {
        // Case 1: invoke Router Mode A
        const r = await runRouterModeA({
          ctx: makeCtx({ label: "router-a", linearAccess: "enabled" }),
          iteration: N,
        })
        initBranch = r.branch
        chainEntry = r.result.jumpTo
        loopBackReason = `Router (Mode A) answered open questions; re-entering at ${r.result.jumpTo} for incorporation.`
        continue
      }

      if (techPlanState.verdict === "needs-incorporation") {
        // Case 2: loop back to earliest source step
        chainEntry = techPlanState.earliestSourceStep
        loopBackReason = `Incorporation pass: ${chainEntry} has answered questions to fold into its primary artifact.`
        continue
      }

      // Case 3: all-terminal → break out and run reviewers
      loopBackReason = null
      break
    }

    // ---- Steps 4 + 5 in parallel ----
    const branchBeforeParallel = initBranch
    const reviewerCtxConsistency = makeCtx({
      label: `consistency-iter-${N}`,
      linearAccess: "disabled",
    })
    const reviewerCtxUi = makeCtx({
      label: `ui-review-iter-${N}`,
      linearAccess: "disabled",
    })
    // Both fork from the same input branch
    reviewerCtxConsistency.initBranch = branchBeforeParallel
    reviewerCtxUi.initBranch = branchBeforeParallel

    const [consistencyOut, uiOut] = await Promise.all([
      runConsistencyReviewerAgent({
        ctx: reviewerCtxConsistency,
        iteration: N,
      }),
      runUiReviewerAgent({ ctx: reviewerCtxUi, iteration: N }),
    ])

    // Fan-in merge
    initBranch = branchBeforeParallel
    const mergeOut = await runMergeFindingsAgent({
      ctx: makeCtx({ label: `merge-proto-iter-${N}`, linearAccess: "disabled" }),
      pass: N,
      branches: [consistencyOut.branch, uiOut.branch],
    })
    initBranch = mergeOut.branch

    // ---- Step 6 Router Mode B (prototype) ----
    const r = await runRouterModeBPrototype({
      ctx: makeCtx({ label: `router-b-proto-iter-${N}`, linearAccess: "enabled" }),
      iteration: N,
    })
    initBranch = r.branch
    if (r.result.verdict === "loop-back") {
      loopBackReason = `Router Mode B (prototype iter ${N}) requested loop-back to ${r.result.jumpTo}.`
      return { verdict: "loop-back", jumpTo: r.result.jumpTo }
    }
    return { verdict: "proceed" }
  }

  /**
   * Mutate `tasks` (the workflow's in-memory mirror of tasks.md) to reflect
   * a Task agent's DONE outcome: mark the worked-on task as done, then
   * append any discovered tasks. Discovered task entries are upserted
   * (replace existing same-id entries if the agent re-emitted), since the
   * Task agent's discovered list is canonical for the entries it wrote.
   */
  function applyTaskCompletion(
    tasks: TaskEntry[],
    completedTaskId: string,
    discoveredTasks: TaskEntry[],
  ): void {
    const completedIdx = tasks.findIndex((t) => t.id === completedTaskId)
    if (completedIdx >= 0) {
      tasks[completedIdx] = { ...tasks[completedIdx]!, status: "done" }
    }
    for (const d of discoveredTasks) {
      const existingIdx = tasks.findIndex((t) => t.id === d.id)
      if (existingIdx >= 0) {
        tasks[existingIdx] = { ...d }
      } else {
        tasks.push({ ...d })
      }
    }
  }

  /**
   * Pick up to `max` unblocked pending tasks from the in-memory graph,
   * highest priority first. Returns the task IDs to dispatch this batch.
   * Returns an empty array when there's nothing pickable (every pending
   * task has a non-done blocker, or the list is empty).
   */
  function selectImplBatch(tasks: TaskEntry[], max: number): string[] {
    const doneIds = new Set(
      tasks.filter((t) => t.status === "done").map((t) => t.id),
    )
    const priorityRank: Record<TaskEntry["priority"], number> = {
      high: 0,
      medium: 1,
      low: 2,
    }
    const unblocked = tasks
      .filter(
        (t) =>
          t.status === "pending" &&
          t.blockedBy.every((blockerId) => doneIds.has(blockerId)),
      )
      .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority])
    return unblocked.slice(0, max).map((t) => t.id)
  }

  /** Runs steps 8a + 8b in parallel-batched iterations until exhausted or a loop-back fires. */
  async function runImplementationLoop(
    initialTasks: TaskEntry[],
  ): Promise<
    | { verdict: "complete" }
    | { verdict: "loop-back"; jumpTo: ReentryStep }
  > {
    let hasOutstandingReview = false
    // Workflow-side mirror of tasks.md. Updated as Task agents return DONE or
    // append discoveries. Used to pick the next batch without re-reading the
    // file from git-daemon every iteration.
    const tasks: TaskEntry[] = initialTasks.map((t) => ({ ...t }))

    while (true) {
      M++
      // Implementation iterations are bounded by the global cap, but also by a
      // local safety bound to avoid runaway tight loops on the same task.
      if (M > 200) {
        throw new FatalError(
          `Implementation loop hit local safety bound (M=${M}).`,
        )
      }

      // Outstanding-review batches are size 1: the next Task agent's job is
      // to address review findings, which inherently can't be parallelized
      // across two agents (they'd race on the same files).
      const batchCap = hasOutstandingReview ? 1 : IMPL_LOOP_BATCH_SIZE

      // Pick the next batch. When there's outstanding review, we don't need
      // a fresh unblocked task — the Task agent will work on the findings.
      const assignedTaskIds = hasOutstandingReview
        ? []
        : selectImplBatch(tasks, batchCap)

      if (!hasOutstandingReview && assignedTaskIds.length === 0) {
        // Nothing pickable. Either we're done, or some pending tasks remain
        // blocked. Dispatch one Task agent with no assignment so it can
        // detect the cycle / no-progress condition and return BLOCKED with
        // the appropriate reason — same code path as before parallelization.
        const taskOut = await runTaskAgent({
          ctx: makeCtx({ label: `task-iter-${M}`, linearAccess: "disabled" }),
          iteration: M,
          hasOutstandingReview: false,
        })
        initBranch = taskOut.branch
        if (taskOut.result.status === "NO_OP") {
          return { verdict: "complete" }
        }
        if (taskOut.result.status === "BLOCKED") {
          const sr = await runShallowReviewPostBlocked({
            ctx: makeCtx({
              label: `shallow-blocked-iter-${M}`,
              linearAccess: "disabled",
            }),
            iteration: M,
            taskFlagPath: taskOut.result.taskFlagPath,
            blockReason: taskOut.result.reason,
            implicatedLayer: taskOut.result.implicatedLayer ?? null,
          })
          initBranch = sr.branch
          if (sr.result.verdict !== "loop-back") {
            throw new FatalError(
              `Shallow Review post-BLOCKED returned unexpected verdict ${sr.result.verdict}.`,
            )
          }
          return { verdict: "loop-back", jumpTo: sr.result.jumpTo }
        }
        // DONE despite no workflow-side assignment — workflow's in-memory
        // task list drifted from tasks.md. Sync from the agent's view.
        const t = taskOut.result
        applyTaskCompletion(tasks, t.taskId, t.discoveredTasks)
        // Single-agent batch → no merge needed.
        const sr = await runShallowReviewPostDone({
          ctx: makeCtx({
            label: `shallow-done-iter-${M}`,
            linearAccess: "disabled",
          }),
          iteration: M,
          taskIds: [t.taskId],
          discoveredTaskIds: t.discoveredTasks.map((d) => d.id),
        })
        initBranch = sr.branch
        if (sr.result.verdict === "pass") {
          hasOutstandingReview = false
          continue
        }
        if (sr.result.verdict === "continue-with-fix") {
          hasOutstandingReview = true
          continue
        }
        return { verdict: "loop-back", jumpTo: sr.result.jumpTo }
      }

      // ---- Dispatch the batch ----
      // Either we have explicit assignments (parallel batch) or we have
      // outstanding-review work (single agent picks based on findings).
      const branchBeforeBatch = initBranch
      const dispatchList: { assignedTaskId?: string }[] = hasOutstandingReview
        ? [{ assignedTaskId: undefined }]
        : assignedTaskIds.map((id) => ({ assignedTaskId: id }))

      const taskOutcomes = await Promise.all(
        dispatchList.map((d) => {
          const ctx = makeCtx({
            label: d.assignedTaskId
              ? `task-iter-${M}-${d.assignedTaskId}`
              : `task-iter-${M}`,
            linearAccess: "disabled",
          })
          // Each parallel agent forks from the same input branch.
          ctx.initBranch = branchBeforeBatch
          return runTaskAgent({
            ctx,
            iteration: M,
            hasOutstandingReview,
            assignedTaskId: d.assignedTaskId,
          })
        }),
      )

      // ---- Classify outcomes ----
      const doneOutcomes: {
        taskId: string
        discoveredTasks: TaskEntry[]
        branch: string
      }[] = []
      const blockedOutcomes: {
        taskFlagPath: string
        reason:
          | "blocked_by-cycle"
          | "all-tasks-blocked-no-progress"
          | "ui-delta-out-of-scope"
          | "plan-contradiction"
          | "other"
        implicatedLayer: "prd" | "ui-design" | "tech-plan" | "task-creation" | null
      }[] = []
      let sawNoOp = false

      for (const outcome of taskOutcomes) {
        const r = outcome.result
        if (r.status === "DONE") {
          doneOutcomes.push({
            taskId: r.taskId,
            discoveredTasks: r.discoveredTasks,
            branch: outcome.branch,
          })
        } else if (r.status === "BLOCKED") {
          blockedOutcomes.push({
            taskFlagPath: r.taskFlagPath,
            reason: r.reason,
            implicatedLayer: r.implicatedLayer ?? null,
          })
        } else {
          sawNoOp = true
        }
      }

      // ---- Handle BLOCKED (any agent BLOCKED → route the batch) ----
      if (blockedOutcomes.length > 0) {
        // Use the first BLOCKED's flag for routing. DONE work in this batch
        // is currently on un-merged side branches — Task Creation re-reads
        // tasks.md on the next loop-back entry and will see the un-merged
        // state, so those DONE tasks will be re-emitted as pending. We
        // accept that re-work cost for v1; rare in practice if tasks are
        // well-decomposed.
        const first = blockedOutcomes[0]!
        const sr = await runShallowReviewPostBlocked({
          ctx: makeCtx({
            label: `shallow-blocked-iter-${M}`,
            linearAccess: "disabled",
          }),
          iteration: M,
          taskFlagPath: first.taskFlagPath,
          blockReason: first.reason,
          implicatedLayer: first.implicatedLayer,
        })
        initBranch = sr.branch
        if (sr.result.verdict !== "loop-back") {
          throw new FatalError(
            `Shallow Review post-BLOCKED returned unexpected verdict ${sr.result.verdict}.`,
          )
        }
        return { verdict: "loop-back", jumpTo: sr.result.jumpTo }
      }

      // ---- All DONE / NO_OP path ----
      if (doneOutcomes.length === 0 && sawNoOp) {
        return { verdict: "complete" }
      }

      // Update in-memory task graph from successful completions.
      for (const d of doneOutcomes) {
        applyTaskCompletion(tasks, d.taskId, d.discoveredTasks)
      }

      // ---- Merge parallel branches (if more than one) ----
      if (doneOutcomes.length > 1) {
        const mergeCtx = makeCtx({
          label: `merge-impl-iter-${M}`,
          linearAccess: "disabled",
        })
        mergeCtx.initBranch = branchBeforeBatch
        const mergeOut = await runMergeFindingsAgent({
          ctx: mergeCtx,
          pass: M,
          branches: doneOutcomes.map((d) => d.branch),
          conflictStrategy: "abort",
          label: `Merge Impl Batch (iter ${M})`,
        })
        initBranch = mergeOut.branch
      } else {
        // Single agent — its branch is the new HEAD.
        initBranch = doneOutcomes[0]!.branch
      }

      // ---- Post-DONE Shallow Review on the merged batch ----
      const sr = await runShallowReviewPostDone({
        ctx: makeCtx({
          label: `shallow-done-iter-${M}`,
          linearAccess: "disabled",
        }),
        iteration: M,
        taskIds: doneOutcomes.map((d) => d.taskId),
        discoveredTaskIds: doneOutcomes.flatMap((d) =>
          d.discoveredTasks.map((t) => t.id),
        ),
      })
      initBranch = sr.branch

      if (sr.result.verdict === "pass") {
        hasOutstandingReview = false
        continue
      }
      if (sr.result.verdict === "continue-with-fix") {
        hasOutstandingReview = true
        continue
      }
      // loop-back
      return { verdict: "loop-back", jumpTo: sr.result.jumpTo }
    }
  }

  /** Runs step 9 (coordinator + parallel reviewers + merge) and step 10 (Router B deep). */
  async function runDeepReview(): Promise<
    | { verdict: "proceed" }
    | { verdict: "loop-back"; jumpTo: ReentryStep }
  > {
    K++

    // 9-coord
    const coord = await runDeepReviewCoordinator({
      ctx: makeCtx({ label: `deep-coord-pass-${K}`, linearAccess: "disabled" }),
      pass: K,
      baseCommitSha,
    })
    initBranch = coord.branch

    // 9-angle × area + 9-cross in parallel — each forks from branchBeforeParallel
    const branchBeforeParallel = initBranch
    type ReviewBranch = { branch: string }
    const reviewPromises: Promise<ReviewBranch>[] = []

    for (const area of coord.result.areas) {
      for (const angle of DEEP_REVIEW_ANGLES) {
        const ctx = makeCtx({
          label: `deep-${angle}-${area.id}-pass-${K}`,
          linearAccess: "disabled",
        })
        ctx.initBranch = branchBeforeParallel
        reviewPromises.push(
          runDeepReviewAngleAgent({
            ctx,
            pass: K,
            angle,
            area: area.id,
            baseCommitSha,
          }).then((r) => ({ branch: r.branch })),
        )
      }
    }

    for (const checkName of coord.result.crossCuttingChecks) {
      const ctx = makeCtx({
        label: `deep-cross-${checkName}-pass-${K}`,
        linearAccess: "disabled",
      })
      ctx.initBranch = branchBeforeParallel
      reviewPromises.push(
        runDeepReviewCrossCuttingAgent({
          ctx,
          pass: K,
          checkName,
          baseCommitSha,
        }).then((r) => ({ branch: r.branch })),
      )
    }

    const reviewOutcomes = await Promise.all(reviewPromises)

    if (reviewOutcomes.length > 0) {
      initBranch = branchBeforeParallel
      const mergeOut = await runMergeFindingsAgent({
        ctx: makeCtx({
          label: `merge-deep-pass-${K}`,
          linearAccess: "disabled",
        }),
        pass: K,
        branches: reviewOutcomes.map((r) => r.branch),
      })
      initBranch = mergeOut.branch
    }

    // Step 10 Router Mode B (deep)
    const r = await runRouterModeBDeep({
      ctx: makeCtx({
        label: `router-b-deep-pass-${K}`,
        linearAccess: "enabled",
      }),
      pass: K,
    })
    initBranch = r.branch

    if (r.result.verdict === "loop-back") {
      loopBackReason = `Router Mode B (deep pass ${K}) requested loop-back to ${r.result.jumpTo}.`
      return { verdict: "loop-back", jumpTo: r.result.jumpTo }
    }
    return { verdict: "proceed" }
  }

  // --------------------------------------------------------------
  // Main loop
  // --------------------------------------------------------------
  while (true) {
    await tickGlobalIteration()

    // ---- Prototype loop ----
    if (entry.proto !== null) {
      const r = await runPrototypeLoop()
      if (r.verdict === "loop-back") {
        entry = { ...entry, proto: r.jumpTo }
        continue
      }
      // proceed: prototype done; all downstream phases need re-running.
      entry = {
        proto: null,
        needsTaskCreation: true,
        needsImpl: true,
        needsDeepReview: true,
      }
    }

    // ---- Task creation ----
    // We keep the latest task graph from Task Creation across the same outer
    // iteration so the impl loop can plan parallel batches from it.
    let initialTaskList: TaskEntry[] = []
    if (entry.needsTaskCreation) {
      const out = await runTaskCreationAgent({
        ctx: makeCtx({ label: "task-creation", linearAccess: "disabled" }),
        isLoopBack: M > 0, // any prior implementation iterations imply re-entry
      })
      initBranch = out.branch
      if (out.result.status === "DONE") {
        initialTaskList = out.result.tasks
      }
      entry = { ...entry, needsTaskCreation: false }
    }

    // ---- Implementation loop ----
    if (entry.needsImpl) {
      const r = await runImplementationLoop(initialTaskList)
      if (r.verdict === "loop-back") {
        if (r.jumpTo === "task-creation") {
          entry = {
            proto: null,
            needsTaskCreation: true,
            needsImpl: true,
            needsDeepReview: true,
          }
        } else {
          entry = {
            proto: r.jumpTo,
            needsTaskCreation: true,
            needsImpl: true,
            needsDeepReview: true,
          }
        }
        continue
      }
      entry = { ...entry, needsImpl: false }
    }

    // ---- Deep review ----
    if (entry.needsDeepReview) {
      const r = await runDeepReview()
      if (r.verdict === "loop-back") {
        if (r.jumpTo === "task-creation") {
          entry = {
            proto: null,
            needsTaskCreation: true,
            needsImpl: true,
            needsDeepReview: true,
          }
        } else {
          entry = {
            proto: r.jumpTo,
            needsTaskCreation: true,
            needsImpl: true,
            needsDeepReview: true,
          }
        }
        continue
      }
      entry = { ...entry, needsDeepReview: false }
    }

    // ---- PR phase (long-lived loop) ----
    prInvocationIndex++
    const isoTs = `${workflowRunId}-pr-${prInvocationIndex}`
    const prOut = await runPrAgent({
      ctx: makeCtx({
        label: `pr-invocation-${prInvocationIndex}`,
        linearAccess: "enabled",
      }),
      baseBranch,
      invocationIndex: prInvocationIndex,
      existingPrUrl: prUrl,
      githubRemoteUrl,
      isoTs,
    })
    initBranch = prOut.branch

    if (prOut.result.status === "BLOCKED") {
      const c = await runRouterModeC({
        ctx: makeCtx({ label: "router-c-pr", linearAccess: "enabled" }),
        isoTs: `${workflowRunId}-pr-blocked-${prInvocationIndex}`,
        reason: `PR agent returned BLOCKED: ${prOut.result.reason}`,
        contextBlob: prOut.result.details,
      })
      initBranch = c.branch
      if (c.result.action === "abort") {
        throw new FatalError(
          `Pipeline aborted by human (PR agent BLOCKED: ${prOut.result.reason}).`,
        )
      }
      if (c.result.action === "raise-cap") {
        globalIterCap += c.result.additionalIterations
        continue // retry PR
      }
      // loop-back
      if (c.result.jumpTo === "task-creation") {
        entry = {
          proto: null,
          needsTaskCreation: true,
          needsImpl: true,
          needsDeepReview: true,
        }
      } else {
        entry = {
          proto: c.result.jumpTo,
          needsTaskCreation: true,
          needsImpl: true,
          needsDeepReview: true,
        }
      }
      continue
    }

    if (prOut.result.verdict === "merged") {
      // Terminal success.
      return
    }

    // PR loop-back: remember the PR URL, restart at jumpTo, re-invoke PR after re-validation.
    prUrl = prOut.result.prUrl
    loopBackReason = `PR agent loop-back from review: ${prOut.result.feedbackSummary}`
    if (prOut.result.jumpTo === "task-creation") {
      entry = {
        proto: null,
        needsTaskCreation: true,
        needsImpl: true,
        needsDeepReview: true,
      }
    } else {
      entry = {
        proto: prOut.result.jumpTo,
        needsTaskCreation: true,
        needsImpl: true,
        needsDeepReview: true,
      }
    }
  }
}
