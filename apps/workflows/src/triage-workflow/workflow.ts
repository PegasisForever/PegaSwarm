import type { StartTriageWorkflowRequest } from "@pegaswarm/contracts"
import { getWorkflowMetadata } from "workflow"
import { createGitDaemonRepoStep } from "../common/steps.ts"
import { runTriageAgent } from "./triage-agent.ts"

export type TriageWorkflowInput = StartTriageWorkflowRequest

/**
 * Single-agent triage pipeline. Classifies the Linear ticket via labels +
 * priority + human-oversight verdict using the Linear MCP, then posts a
 * threaded reply to the `@pegaswarm triage` trigger comment with the
 * human-action list and potential-duplicate-ticket list. The reply is the
 * only user-visible artifact in the Linear thread — labels and priority are
 * visible on the ticket itself.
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
    triggerMessageId: input.triggerMessageId,
    hookKey: `triage:${workflowRunId}`,
  })
}
