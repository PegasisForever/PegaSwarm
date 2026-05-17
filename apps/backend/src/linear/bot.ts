import { Chat } from "chat"
import { createLinearAdapter } from "@chat-adapter/linear"
import { createPostgresState } from "@chat-adapter/state-pg"
import { linearApiKey, linearWebhookSecret } from "../config"
import { lookupSessionByThreadId } from "./question-threads"

const linearAdapter = createLinearAdapter({
  apiKey: linearApiKey,
  webhookSecret: linearWebhookSecret,
})

export const linearClient = linearAdapter.client
export type LinearClient = typeof linearClient

export const bot = new Chat({
  userName: "PegaSwarm",
  adapters: { linear: linearAdapter },
  state: createPostgresState(),
})

void bot.initialize()

bot.onNewMessage(/@pegaswarm/i, async (thread, message) => {
  console.log("new message")
  await thread.createSentMessageFromMessage(message).addReaction("👀")
  await thread.subscribe()
  await thread.post("subscribed!")
})

bot.onSubscribedMessage(async (thread, message) => {
  if (message.author.isMe) return

  const session = lookupSessionByThreadId(thread.id)
  if (session) {
    session.enqueueReply({ threadId: thread.id, userResponse: message.text })
    return
  }

  console.log("subscribed message (no session)")
  await thread.createSentMessageFromMessage(message).addReaction("👀")
  await thread.post("message received")
  await bot.channel(thread.channelId).post("new thread!")
})
