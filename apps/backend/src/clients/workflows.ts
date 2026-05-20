import {
  type ResumeHookRequest,
  StartTicketPrdWorkflowRequestSchema,
  type StartTicketPrdWorkflowRequest,
} from "@pegaswarm/contracts"
import { workflowsUrl } from "../config.ts"

export async function startTicketPrdWorkflow(
  input: StartTicketPrdWorkflowRequest,
): Promise<{ runId: string }> {
  const body = StartTicketPrdWorkflowRequestSchema.parse(input)
  const response = await fetch(`${workflowsUrl}/api/workflows/ticket-prd`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/workflows/ticket-prd failed (${response.status}): ${text}`,
    )
  }

  return (await response.json()) as { runId: string }
}

export async function resumeWorkflowHook(
  request: ResumeHookRequest,
): Promise<void> {
  const response = await fetch(`${workflowsUrl}/api/hooks/resume`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/hooks/resume failed (${response.status}): ${text}`,
    )
  }
}
