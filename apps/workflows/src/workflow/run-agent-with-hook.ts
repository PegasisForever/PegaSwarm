import type { StartAgentRunRequest } from "@pegaswarm/contracts"
import { createHook, FatalError, getWorkflowMetadata } from "workflow"
import { runAgentStep } from "./steps.ts"

type AgentHookPayload<T> =
  | { result: T; branch: string }
  | { error: string }

export type RunAgentWithHookRequest = Omit<StartAgentRunRequest, "hookToken"> & {
  /**
   * Stable identifier unique within the workflow run. Becomes part of the
   * hook token so multiple concurrent agent runs (or sequential ones that
   * may overlap during retry) don't collide.
   */
  hookKey: string
}

export type RunAgentWithHookResult<T> = {
  result: T
  branch: string
  hookToken: string
}

/** Schedules an agent run, suspends on a hook, and returns the validated result. */
export async function runAgentWithHook<T>(
  request: RunAgentWithHookRequest,
): Promise<RunAgentWithHookResult<T>> {
  "use workflow"

  const { workflowRunId } = getWorkflowMetadata()
  const { hookKey, ...agentRequest } = request
  const hookToken = `agent:${workflowRunId}:${hookKey}`

  using hook = createHook<AgentHookPayload<T>>({
    token: hookToken,
  })

  await runAgentStep({ hookToken, ...agentRequest })

  const payload = await hook
  if ("error" in payload) {
    throw new FatalError(payload.error)
  }

  const { result, branch } = payload
  return { result, branch, hookToken }
}
