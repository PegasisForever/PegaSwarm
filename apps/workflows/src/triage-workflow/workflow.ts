import type { StartTriageWorkflowRequest } from "@pegaswarm/contracts"
import { getWorkflowMetadata } from "workflow"
import { markTriageDone } from "../clients/backend.ts"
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

  const out = await runTriageAgent({
    repoId,
    initBranch: undefined,
    linearChannelId: input.linearChannelId,
    ticketLabel: input.ticketLabel,
    messageContent: input.messageContent,
    hookKey: `triage:${workflowRunId}`,
  })

  // On DONE, swap the trigger reaction 👀 → ✅ via the backend (which owns
  // LINEAR_API_KEY). On BLOCKED, leave 👀 in place so the human sees the
  // agent didn't successfully complete and can investigate from the Linear
  // thread + the worker's logs-drain trace.
  if (out.result.status === "DONE") {
    await markTriageDone({
      triggerThreadId: input.triggerThreadId,
      triggerMessageId: input.triggerMessageId,
    })
  }
}
