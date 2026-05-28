import type { StartTriageWorkflowRequest } from "@pegaswarm/contracts"
import { getWorkflowMetadata } from "workflow"
import { createGitDaemonRepoStep } from "../common/steps.ts"
import { runTriageAgent } from "./triage-agent.ts"

export type TriageWorkflowInput = StartTriageWorkflowRequest

/**
 * Single-agent triage pipeline. Classifies the Linear ticket via labels +
 * priority + human-oversight verdict using the Linear MCP. No status text
 * surfaced to the Linear thread; the agent's writes to the Linear issue are
 * the user-visible artifact.
 */
export async function triageWorkflow(input: TriageWorkflowInput): Promise<void> {
  "use workflow"

  const { repoId } = await createGitDaemonRepoStep()
  const { workflowRunId } = getWorkflowMetadata()

  await runTriageAgent({
    repoId,
    initBranch: undefined,
    linearChannelId: input.linearChannelId,
    ticketLabel: input.ticketLabel,
    messageContent: input.messageContent,
    hookKey: `triage:${workflowRunId}`,
  })
}
