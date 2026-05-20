import { Chat } from "chat"
import { createPostgresState } from "@chat-adapter/state-pg"
import { startTicketPrdWorkflow } from "../clients/workflows.ts"
import { fetchLinearTicketLabel } from "./fetch-ticket-label.ts"
import { lookupSessionByThreadId } from "./question-threads.ts"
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

  const ticketLabel = await fetchLinearTicketLabel(thread.channelId)
  await startTicketPrdWorkflow({
    linearChannelId: thread.channelId,
    linearThreadId: thread.id,
    ticketLabel,
  })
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
