import { Chat } from "chat"
import { createPostgresState } from "@chat-adapter/state-pg"
import { agentRunStatus } from "../status-text/singleton.ts"
import { INITIALIZING_STATUS_TEXT } from "../status-text/types.ts"
import { registerWorkflowContext } from "../status-text/workflow-context.ts"
import { projectGithubUrl } from "../config.ts"
import { startPegaSwarmWorkflow } from "../clients/workflows.ts"
import { fetchLinearIssueContext } from "./fetch-ticket-label.ts"
import { moveIssueToInProgress } from "./move-to-in-progress.ts"
import { lookupSessionByThreadId } from "./question-threads.ts"
import { postLinearThreadMessage } from "./thread-messages.ts"
import { linearAdapter } from "./client.ts"
export { linearClient, type LinearClient } from "./client.ts"

export const bot = new Chat({
  userName: "PegaSwarm",
  adapters: { linear: linearAdapter },
  state: createPostgresState(),
}).registerSingleton()

void bot.initialize()

bot.onNewMessage(/@pegaswarm/i, async (thread, message) => {
  console.log("new message", thread.channelId)
  await thread.createSentMessageFromMessage(message).addReaction("👀")
  await thread.subscribe()

  try {
    const issueCtx = await fetchLinearIssueContext(thread.channelId)
    // Move the issue into the team's started-type state. Fire-and-forget on
    // failure — we'd rather start the run with a stale state column than
    // block the trigger.
    await moveIssueToInProgress({
      issueId: issueCtx.issueId,
      teamId: issueCtx.teamId,
    })
    const { runId } = await startPegaSwarmWorkflow({
      linearChannelId: thread.channelId,
      linearThreadId: thread.id,
      ticketLabel: issueCtx.ticketLabel,
      githubRemoteUrl: projectGithubUrl,
      prBranchName: issueCtx.branchName,
      triggerAuthorUsername: message.author.userName,
    })
    const messageId = await postLinearThreadMessage(
      thread.id,
      INITIALIZING_STATUS_TEXT,
    )
    registerWorkflowContext(runId, messageId)
    agentRunStatus.bindStatusMessage(messageId, thread.id)
    // The workflow already started inside `startPegaSwarmWorkflow` above, so
    // its Step 1 agentRun's `registerAgentRun` may have arrived at backend
    // before this binding landed. Drain any buffered entries now that the
    // runId→messageId mapping is in place.
    await agentRunStatus.flushPendingAgentRuns(runId)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error("[chat-sdk] failed to start workflow", error)
    await postLinearThreadMessage(
      thread.id,
      `:x: Failed to start the run.\n> ${detail}`,
    )
  }
})

bot.onSubscribedMessage((thread, message) => {
  if (message.author.isMe) return

  const session = lookupSessionByThreadId(thread.id)
  if (session) {
    session.enqueueReply({
      threadId: thread.id,
      userResponse: message.text,
      message,
    })
  }
})
