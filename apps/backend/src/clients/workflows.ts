import {
  type ResumeHookRequest,
  StartPegaSwarmWorkflowRequestSchema,
  type StartPegaSwarmWorkflowRequest,
  StartTriageWorkflowRequestSchema,
  type StartTriageWorkflowRequest,
} from "@pegaswarm/contracts"
import { workflowsUrl } from "../config.ts"

export async function startPegaSwarmWorkflow(
  input: StartPegaSwarmWorkflowRequest,
): Promise<{ runId: string }> {
  const body = StartPegaSwarmWorkflowRequestSchema.parse(input)
  const response = await fetch(`${workflowsUrl}/api/workflows/pegaswarm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/workflows/pegaswarm failed (${response.status}): ${text}`,
    )
  }

  return (await response.json()) as { runId: string }
}

export async function startTriageWorkflow(
  input: StartTriageWorkflowRequest,
): Promise<{ runId: string }> {
  const body = StartTriageWorkflowRequestSchema.parse(input)
  const response = await fetch(`${workflowsUrl}/api/workflows/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/workflows/triage failed (${response.status}): ${text}`,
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
