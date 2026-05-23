import type { StartAgentRunRequest } from "@pegaswarm/contracts"
import { createHook, FatalError, getWorkflowMetadata } from "workflow"
import { runAgentStep } from "./steps.ts"

type AgentHookPayload<T> = { result: T; branch: string } | { error: string }

/** Workflow agent runtime and model — edit here to change harness/model for all runs. */
const WORKFLOW_AGENT_HARNESS = "opencode" as const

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
  request: RunAgentWithHookRequest,
): StartAgentRunRequest {
  const base = {
    hookToken,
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
    modelParams: { fast: "false" },
  }
}

/** Schedules an agent run, suspends on a hook, and returns the validated result. */
export async function runAgentWithHook<T>(
  request: RunAgentWithHookRequest,
): Promise<RunAgentWithHookResult<T>> {
  "use workflow"

  const { workflowRunId } = getWorkflowMetadata()
  const hookToken = `agent:${workflowRunId}:${request.hookKey}`

  using hook = createHook<AgentHookPayload<T>>({
    token: hookToken,
  })

  await runAgentStep(toStartAgentRunRequest(hookToken, request))

  const payload = await hook
  if ("error" in payload) {
    throw new FatalError(payload.error)
  }

  const { result, branch } = payload
  return { result, branch, hookToken }
}
