import { Message } from "chat"
import { bot } from "./bot.ts"

export async function postLinearThreadMessage(
  linearThreadId: string,
  content: string,
): Promise<string> {
  await bot.initialize()
  const sent = await bot.thread(linearThreadId).post(content)
  if (!sent.id) throw new Error("linear thread post returned no message id")
  return sent.id
}

export async function editLinearThreadMessage(
  linearThreadId: string,
  messageId: string,
  content: string,
): Promise<void> {
  await bot.initialize()
  const thread = bot.thread(linearThreadId)
  const placeholder = new Message({
    id: messageId,
    threadId: linearThreadId,
    text: content,
    formatted: { type: "root", children: [{ type: "paragraph", children: [] }] },
    raw: {},
    author: {
      userId: "self",
      userName: "PegaSwarm",
      fullName: "PegaSwarm",
      isBot: true,
      isMe: true,
    },
    metadata: { dateSent: new Date(), edited: false },
    attachments: [],
  })
  await thread.createSentMessageFromMessage(placeholder).edit(content)
}
