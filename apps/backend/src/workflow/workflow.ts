import {
  createGitDaemonRepoStep,
  createWorkflowStatusPostStep,
  fetchLinearTicketStep,
  runPrdAgentStep,
  updateWorkflowStatusPostStep,
} from "./steps.ts"
import { formatWorkflowStatus } from "./linear-status.ts"

export type TicketPrdWorkflowInput = {
  /** Linear issue channel, e.g. linear:{issueUuid} */
  linearChannelId: string
  /** Thread where the workflow was triggered; status post is created here */
  linearThreadId: string
}

export type TicketPrdWorkflowResult = {
  status: "completed"
  ticketLabel: string
  branch: string
  commentMdShareUrl: string
}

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

  const completedTasks: Record<string, string> = {}
  let inProgressTasks: Record<string, string> = { start: "Starting…" }

  const statusMessageId = await createWorkflowStatusPostStep(
    input.linearThreadId,
    formatWorkflowStatus({ completedTasks, inProgressTasks }),
  )

  inProgressTasks = { ticket: "Loading ticket…" }
  await publishWorkflowStatus(
    input.linearThreadId,
    statusMessageId,
    completedTasks,
    inProgressTasks,
  )

  const ticket = await fetchLinearTicketStep(input.linearChannelId)
  completedTasks.ticket = `Loaded ticket **${ticket.label}**: ${ticket.title}`
  inProgressTasks = { repo: "Creating git remote…" }
  await publishWorkflowStatus(
    input.linearThreadId,
    statusMessageId,
    completedTasks,
    inProgressTasks,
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

  const { agent, branch } = await runPrdAgentStep({
    repoId,
    ticket,
    linearChannelId: input.linearChannelId,
  })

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
    ticketLabel: ticket.label,
    branch,
    commentMdShareUrl: agent.commentMdShareUrl,
  }
}
