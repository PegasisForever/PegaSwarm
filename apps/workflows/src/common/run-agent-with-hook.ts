import type { StartAgentRunRequest } from "@pegaswarm/contracts"
import { createHook, FatalError, getWorkflowMetadata } from "workflow"
import { hashHookTokenStep, runAgentStep } from "./steps.ts"

type AgentHookPayload<T> = { result: T; branch: string } | { error: string }

const WORKFLOW_AGENT_HARNESS: "opencode" | "cursor" = "cursor"

export type RunAgentWithHookRequest = {
  /**
   * Stable identifier unique within the workflow run. Becomes part of the
   * hook token so multiple concurrent agent runs (or sequential ones that
   * may overlap during retry) don't collide.
   */
  hookKey: string
  /** Display label for status updates, e.g. "Write PRD" */
  name: string
  repoId: string
  initBranch?: string
  prompt: string
  /** Per-prompt system instructions; sent on every prompt in the run. */
  systemMessage?: string
  resultSchema: Record<string, unknown>
  linearChannelId?: string
}

export type RunAgentWithHookResult<T> = {
  result: T
  branch: string
  hookToken: string
}

function toStartAgentRunRequest(
  hookToken: string,
  workflowRunId: string,
  request: RunAgentWithHookRequest,
): StartAgentRunRequest {
  const base = {
    hookToken,
    workflowRunId,
    name: request.name,
    repoId: request.repoId,
    initBranch: request.initBranch,
    prompt: request.prompt,
    systemMessage: request.systemMessage,
    resultSchema: request.resultSchema,

    doubleCheck: false,
    linearChannelId: request.linearChannelId,
  }

  if (WORKFLOW_AGENT_HARNESS === "opencode") {
    return {
      ...base,
      harness: "opencode",
      modelID: "gpt-5.4-mini-fast",
      providerID: "openai",
      variant: "none",
    }
  }

  return {
    ...base,
    harness: "cursor",
    modelID: "composer-2.5",
    modelParams: { fast: "true" },
  }
}

/**
 * One bounded retry on transient cursor-harness failures.
 *
 * The Vercel-Workflow SDK exposes per-step `maxRetries` and `RetryableError`,
 * but they don't fit cleanly here: the cursor failure arrives via the hook
 * payload (not a step throw), and `createHook` must live in a workflow
 * function, not a step. So we implement the retry as a workflow-level loop
 * with a fresh hook token per attempt. Each attempt is deterministic on
 * replay because the attempt counter is folded into the hookKey.
 */
const MAX_AGENT_RUN_ATTEMPTS = 2

/**
 * Cursor's worker reports `status: error` when the harness exits without
 * producing a structured result. Empirically this is transient — usually a
 * cursor-side hiccup that resolves on a clean session. The backend forwards
 * the string verbatim into the hook payload's `error` field. We retry on
 * that specific shape only; everything else is treated as terminal.
 */
function isRetryableCursorError(error: string): boolean {
  return /cursor run ended with status:\s*error/i.test(error)
}

/** Schedules an agent run, suspends on a hook, and returns the validated result. */
export async function runAgentWithHook<T>(
  request: RunAgentWithHookRequest,
): Promise<RunAgentWithHookResult<T>> {
  "use workflow"

  const { workflowRunId } = getWorkflowMetadata()

  let lastError = ""
  for (let attempt = 1; attempt <= MAX_AGENT_RUN_ATTEMPTS; attempt++) {
    // Fold attempt into the hookKey so each retry gets a distinct token —
    // a stale hook from a prior attempt would otherwise race with the new
    // agent run on the backend side.
    const rawHookToken =
      attempt === 1
        ? `agent:${workflowRunId}:${request.hookKey}`
        : `agent:${workflowRunId}:${request.hookKey}:retry-${attempt}`
    const hookToken = await hashHookTokenStep(rawHookToken)

    using hook = createHook<AgentHookPayload<T>>({
      token: hookToken,
    })

    await runAgentStep(
      toStartAgentRunRequest(hookToken, workflowRunId, request),
    )

    const payload = await hook
    if (!("error" in payload)) {
      const { result, branch } = payload
      return { result, branch, hookToken }
    }

    lastError = payload.error
    if (
      attempt < MAX_AGENT_RUN_ATTEMPTS &&
      isRetryableCursorError(payload.error)
    ) {
      // Loop and try again on a fresh hook + fresh sandbox.
      continue
    }
    throw new FatalError(payload.error)
  }
  // Loop fall-through is unreachable, but TypeScript can't prove it.
  throw new FatalError(lastError)
}
