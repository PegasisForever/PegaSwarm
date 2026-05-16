import { Chat } from "chat"
import { createLinearAdapter } from "@chat-adapter/linear"
import { createMemoryState } from "@chat-adapter/state-memory"

const apiKey = process.env.LINEAR_API_KEY
if (!apiKey) throw new Error("LINEAR_API_KEY is required")

export const bot = new Chat({
  userName: "PegaSwarm",
  adapters: {
    linear: createLinearAdapter({
      apiKey,
      webhookSecret: process.env.LINEAR_WEBHOOK_SECRET,
    }),
  },
  state: createMemoryState(),
})

bot.initialize()

bot.onNewMessage(/@pegaswarm/i, async (thread, message) => {
  console.log("new message")
  await thread.createSentMessageFromMessage(message).addReaction("👀")
  await thread.subscribe()
  await thread.post("subscribed!")
})

bot.onSubscribedMessage(async (thread, message) => {
  console.log("subscribed message", thread)
  await thread.createSentMessageFromMessage(message).addReaction("👀")
  await thread.post("message received")
  await bot.channel(thread.channelId).post("new thread!")
})


