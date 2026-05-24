import { Chat } from "chat"
import { createPostgresState } from "@chat-adapter/state-pg"
import { agentRunStatus } from "../status-text/singleton.ts"
import { INITIALIZING_STATUS_TEXT } from "../status-text/types.ts"
import { registerWorkflowContext } from "../status-text/workflow-context.ts"
import { projectGithubUrl } from "../config.ts"
import { startPegaSwarmWorkflow } from "../clients/workflows.ts"
import { fetchLinearTicketLabel } from "./fetch-ticket-label.ts"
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
    const ticketLabel = await fetchLinearTicketLabel(thread.channelId)
    const { runId } = await startPegaSwarmWorkflow({
      linearChannelId: thread.channelId,
      linearThreadId: thread.id,
      ticketLabel,
      githubRemoteUrl: projectGithubUrl,
    })
    const messageId = await postLinearThreadMessage(
      thread.id,
      INITIALIZING_STATUS_TEXT,
    )
    registerWorkflowContext(runId, messageId)
    agentRunStatus.bindStatusMessage(messageId, thread.id)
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
