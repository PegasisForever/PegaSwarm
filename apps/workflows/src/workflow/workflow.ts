import type { StartTicketPrdWorkflowRequest } from "@pegaswarm/contracts"
import { createHook, FatalError, getWorkflowMetadata } from "workflow"
import { z } from "zod"
import {
  createGitDaemonRepoStep,
  prdAgentResultSchema,
  runAgentStep,
  setAgentRunStatusSuffixStep,
  type PrdAgentResult,
} from "./steps.ts"
import { agentModelID, agentProviderID, agentVariant } from "../config.ts"
import { buildPrdAgentPrompt } from "./prompts.ts"

export type TicketPrdWorkflowInput = StartTicketPrdWorkflowRequest

export type TicketPrdWorkflowResult = {
  status: "completed"
  ticketLabel: string
  branch: string
  commentMdShareUrl: string
}

type AgentHookPayload =
  | { result: PrdAgentResult; branch: string }
  | { error: string }

export async function ticketPrdWorkflow(
  input: TicketPrdWorkflowInput,
): Promise<TicketPrdWorkflowResult> {
  "use workflow"

  const repoId = await createGitDaemonRepoStep()

  const { workflowRunId } = getWorkflowMetadata()
  const hookToken = `agent:${workflowRunId}`

  using hook = createHook<AgentHookPayload>({
    token: hookToken,
  })

  await runAgentStep({
    hookToken,
    name: "Write PRD",
    repoId,
    prompt: buildPrdAgentPrompt(input.ticketLabel),
    resultSchema: z.toJSONSchema(prdAgentResultSchema),
    modelID: agentModelID,
    providerID: agentProviderID,
    variant: agentVariant,
    doubleCheck: false,
    linearChannelId: input.linearChannelId,
  })

  const payload = await hook
  if ("error" in payload) {
    throw new FatalError(payload.error)
  }

  const { result: agent, branch } = payload

  await setAgentRunStatusSuffixStep({
    hookToken,
    text: `[PRD](${agent.commentMdShareUrl})`,
  })

  return {
    status: "completed",
    ticketLabel: input.ticketLabel,
    branch,
    commentMdShareUrl: agent.commentMdShareUrl,
  }
}
