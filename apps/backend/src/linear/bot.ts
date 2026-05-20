import { Chat } from "chat"
import { createLinearAdapter } from "@chat-adapter/linear"
import { createPostgresState } from "@chat-adapter/state-pg"
import { linearApiKey, linearWebhookSecret } from "../config"
import { lookupSessionByThreadId } from "./question-threads"
import { runAgent } from "../agent/run-agent"
import { createGitDaemonRepo } from "../git-daemon"
import { DockerSandbox } from "../sandbox/docker-sandbox"
import { z } from "zod"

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
  console.log("new message", thread.channelId)
  await thread.createSentMessageFromMessage(message).addReaction("👀")
  await thread.subscribe()
  
  const repoId = await createGitDaemonRepo("octocat/Hello-World")

  const agentParams = {
    doubleCheck: false,
    repoId,
    prompt: `You are going to look up a weather forecast for the user, but you need two pieces of information first. You have these MCP tools available:

- createQuestionThread({ content }) -> { threadId }: opens a new question thread on Linear.
- waitQuestionThread() -> { threadId, userResponse, unresolvedQuestions }: blocks until the user replies in one of your open threads.
- resolveQuestionThread({ threadId, decisionSummary }) -> {}: posts a final summary and marks the thread resolved.
- replyQuestionThread({ threadId, content }) -> {}: post a follow-up reply (use if you need clarification).

Do exactly the following, in order:
1. Call createQuestionThread twice to open TWO SEPARATE question threads, one asking "Where do you live?" and another asking "Which date do you want me to check the weather for?". Do not combine the two questions into a single thread.
2. Repeatedly call waitQuestionThread to receive replies (one call per reply). Match each reply to its thread by threadId.
   - As soon as a thread has a clear, confident answer, immediately call resolveQuestionThread on THAT thread with a short decisionSummary. Do NOT wait for the other thread to be answered before resolving — resolve each thread independently the moment its answer is in.
   - If a reply is unclear or incomplete, use replyQuestionThread to ask a clarifying follow-up on the same thread, then wait again. Do not resolve that thread until you are confident in the answer.
   - Special case for the date thread: if the user replies with "tmr" (or any shorthand like "today", "tomorrow", "next monday", etc.), do NOT resolve yet. First compute the concrete calendar date (YYYY-MM-DD) it refers to relative to today's date, then call replyQuestionThread to ask the user to confirm that specific date (e.g. "Just to confirm, you mean 2026-05-18?"). Wait for their confirmation reply, and only resolve once they agree (or have given you an explicit YYYY-MM-DD).
3. Continue calling waitQuestionThread until both threads are resolved.
4. Then, and only then, look up the weather for that location on that date (use whatever tools you have available; if you cannot fetch live weather, produce a best-effort plausible answer based on typical climate for that location/date).
5. Return the final result as JSON matching the response schema.`,
    schema: z.object({ weather: z.string() }),
    modelID: "gpt-5.4-mini",
    providerID: "openai",
    credentials: {
      ...(process.env.GITHUB_TOKEN
        ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN }
        : {}),
      OPENCODE_AUTH: process.env.OPENCODE_AUTH!,
    },
    linearChannelId: thread.channelId,
  }
  const { result } = await runAgent(
    await DockerSandbox.create({ credentials: agentParams.credentials }),
    agentParams,
  )
  console.log("result", result)

  await thread.post(result.weather)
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
