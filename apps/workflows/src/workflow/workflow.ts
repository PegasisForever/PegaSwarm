import type { StartTicketPrdWorkflowRequest } from "@pegaswarm/contracts"
import { createHook, FatalError, getWorkflowMetadata } from "workflow"
import { z } from "zod"
import {
  createGitDaemonRepoStep,
  createWorkflowStatusPostStep,
  prdAgentResultSchema,
  runAgentStep,
  type PrdAgentResult,
  updateWorkflowStatusPostStep,
} from "./steps.ts"
import { formatWorkflowStatus } from "./linear-status.ts"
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

async function publishWorkflowStatus(
  linearThreadId: string,
  messageId: string,
  completedTasks: Record<string, string>,
  inProgressTasks: Record<string, string>,
): Promise<void> {
  await updateWorkflowStatusPostStep(
    linearThreadId,
    messageId,
    formatWorkflowStatus({ completedTasks, inProgressTasks }),
  )
}

export async function ticketPrdWorkflow(
  input: TicketPrdWorkflowInput,
): Promise<TicketPrdWorkflowResult> {
  "use workflow"

  const completedTasks: Record<string, string> = {
    ticket: `Loaded ticket **${input.ticketLabel}**`,
  }
  let inProgressTasks: Record<string, string> = { repo: "Creating git remote…" }

  const statusMessageId = await createWorkflowStatusPostStep(
    input.linearThreadId,
    formatWorkflowStatus({ completedTasks, inProgressTasks }),
  )

  const repoId = await createGitDaemonRepoStep()
  completedTasks.repo = "Created git remote"
  inProgressTasks = { prdAgent: "Running PRD agent…" }
  await publishWorkflowStatus(
    input.linearThreadId,
    statusMessageId,
    completedTasks,
    inProgressTasks,
  )

  const { workflowRunId } = getWorkflowMetadata()
  const hookToken = `agent:${workflowRunId}`

  using hook = createHook<AgentHookPayload>({
    token: hookToken,
  })

  await runAgentStep({
    hookToken,
    repoId,
    prompt: buildPrdAgentPrompt(input.ticketLabel),
    resultSchema: z.toJSONSchema(prdAgentResultSchema),
    modelID: "gpt-5.5",
    providerID: "openai",
    doubleCheck: false,
    linearChannelId: input.linearChannelId,
  })

  const payload = await hook
  if ("error" in payload) {
    throw new FatalError(payload.error)
  }

  const { result: agent, branch } = payload

  completedTasks.prdAgent = `PRD finished at ${agent.commentMdShareUrl}, repo: ${repoId}, branch: ${branch}`
  inProgressTasks = {}
  await publishWorkflowStatus(
    input.linearThreadId,
    statusMessageId,
    completedTasks,
    inProgressTasks,
  )

  return {
    status: "completed",
    ticketLabel: input.ticketLabel,
    branch,
    commentMdShareUrl: agent.commentMdShareUrl,
  }
}
