import type { StartTicketPrdWorkflowRequest } from "@pegaswarm/contracts"
import { z } from "zod"
import {
  createGitDaemonRepoStep,
  prdAgentResultSchema,
  setAgentRunStatusSuffixStep,
  type PrdAgentResult,
} from "./steps.ts"
import { agentModelID, agentProviderID, agentVariant } from "../config.ts"
import { buildPrdAgentPrompt } from "./prompts.ts"
import { runAgentWithHook } from "./run-agent-with-hook.ts"

export type TicketPrdWorkflowInput = StartTicketPrdWorkflowRequest

export async function ticketPrdWorkflow(
  input: TicketPrdWorkflowInput,
): Promise<void> {
  "use workflow"

  const repoId = await createGitDaemonRepoStep()

  const commonAgentParams = {
    repoId,
    modelID: agentModelID,
    providerID: agentProviderID,
    variant: agentVariant,
    doubleCheck: false,
    linearChannelId: input.linearChannelId,
  }

  const prdAgent = await runAgentWithHook<PrdAgentResult>({
    ...commonAgentParams,
    name: "Write PRD",
    prompt: buildPrdAgentPrompt(input.ticketLabel),
    resultSchema: z.toJSONSchema(prdAgentResultSchema),
  })

  await setAgentRunStatusSuffixStep({
    hookToken: prdAgent.hookToken,
    text: `[PRD](${prdAgent.result.commentMdShareUrl})`,
  })
}
