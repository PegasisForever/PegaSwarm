import { Chat } from "chat"
import { createPostgresState } from "@chat-adapter/state-pg"
import { OpenRouter } from "@openrouter/sdk"
import { agentRunStatus } from "../status-text/singleton.ts"
import { INITIALIZING_STATUS_TEXT } from "../status-text/types.ts"
import { registerWorkflowContext } from "../status-text/workflow-context.ts"
import { openrouterApiKey, projectGithubUrl } from "../config.ts"
import {
  startPegaSwarmWorkflow,
  startTriageWorkflow,
} from "../clients/workflows.ts"
import { fetchLinearIssueContext } from "./fetch-ticket-label.ts"
import { moveIssueToInProgress } from "./move-to-in-progress.ts"
import { lookupSessionByThreadId } from "./question-threads.ts"
import { postLinearThreadMessage } from "./thread-messages.ts"
import { linearAdapter } from "./client.ts"
export { linearClient, type LinearClient } from "./client.ts"

const openrouter = new OpenRouter({ apiKey: openrouterApiKey })

const INTENT_CLASSIFIER_SYSTEM_PROMPT = `Classify the user's message into exactly one of: triage, implement, other.

Rules (apply in order):
1. "triage" — the message specifically mentions needing to triage, uses the "t" shorthand, or has any meaning related to triage.
2. "other" — the message is clearly about something unrelated to triage or implementation.
3. "implement" — the default. Pick this if the message is empty, unclear, or anything that does not match rules 1 or 2.

Respond with a single word: triage, implement, or other. No punctuation, no explanation.`

const INTENTS = ["triage", "implement", "other"] as const
type Intent = (typeof INTENTS)[number]

async function categorizeIntent(messageContent: string): Promise<Intent> {
  const result = await openrouter.chat.send({
    chatRequest: {
      // Ordered fallback: if deepseek-v4-flash is unavailable, OpenRouter
      // routes to gemini-3.1-flash-lite.
      models: ["deepseek/deepseek-v4-flash", "google/gemini-3.1-flash-lite"],
      temperature: 0,
      stream: false,
      messages: [
        { role: "system", content: INTENT_CLASSIFIER_SYSTEM_PROMPT },
        { role: "user", content: messageContent || "(empty message)" },
      ],
    },
  })

  const content: unknown = result.choices[0]?.message?.content
  const raw =
    typeof content === "string" ? content.trim().toLowerCase() : ""
  if ((INTENTS as readonly string[]).includes(raw)) return raw as Intent
  return "implement"
}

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
    const intent = await categorizeIntent(message.text)
    console.log("[chat-sdk] categorized intent", intent)

    if (intent === "triage") {
      const issueCtx = await fetchLinearIssueContext(thread.channelId)
      await startTriageWorkflow({
        linearChannelId: thread.channelId,
        ticketLabel: issueCtx.ticketLabel,
        messageContent: message.text,
        triggerThreadId: thread.id,
        triggerMessageId: message.id,
      })
      return
    }
    if (intent === "other") {
      // TODO: other-intent handling not implemented yet.
      return
    }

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
