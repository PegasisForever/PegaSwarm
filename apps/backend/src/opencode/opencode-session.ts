import { createOpencodeClient } from "@opencode-ai/sdk"
import { z } from "zod"

const AgentFeedbackSchema = z.object({
  feedbacks: z.array(z.string()),
})

const MAX_RETRIES = 5
const POLL_INTERVAL_MS = 5_000

function extractJson(text: string): string {
  const match = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  return match?.[1]?.trim() ?? text.trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

type OpencodeClient = ReturnType<typeof createOpencodeClient>

export type OpencodeSessionParams = {
  modelID: string
  providerID: string
}

type MessageListItem = NonNullable<
  Awaited<ReturnType<OpencodeClient["session"]["messages"]>>["data"]
>[number]

function isTerminalAssistantMessage(
  message: MessageListItem,
): message is MessageListItem & {
  info: { role: "assistant"; time: { completed: number }; finish?: string }
} {
  if (message.info.role !== "assistant") return false
  if (message.info.time.completed == null) return false
  // Each agent loop step creates a completed assistant message. Tool-call
  // turns finish with "tool-calls" before the loop continues; sync prompt
  // waits for runLoop to exit and returns lastAssistant (terminal finish).
  return (
    message.info.finish !== "tool-calls" && message.info.finish !== "unknown"
  )
}

export class OpencodeSession {
  private client: OpencodeClient | null = null
  sessionId: string | null = null
  private modelID: string
  private providerID: string

  constructor(params: OpencodeSessionParams) {
    this.modelID = params.modelID
    this.providerID = params.providerID
  }

  async init(baseUrl: string, sessionId?: string): Promise<string> {
    this.client = createOpencodeClient({ baseUrl })
    if (sessionId) {
      const { data, error } = await this.client.session.get({
        path: { id: sessionId },
      })
      if (!data)
        throw new Error(
          `Session "${sessionId}" not found: ${JSON.stringify(error)}`,
        )
      this.sessionId = sessionId
    } else {
      const { data: session, error: sessionError } =
        await this.client.session.create()
      if (!session)
        throw new Error(
          `Failed to create session: ${JSON.stringify(sessionError)}`,
        )
      this.sessionId = session.id
    }
    return this.sessionId
  }

  private async promptAsyncAndGetResponse(
    client: OpencodeClient,
    messageText: string,
  ): Promise<{ parts: Array<{ type: string; text?: string }> }> {
    const { data: messagesBefore } = await client.session.messages({
      path: { id: this.sessionId! },
    })
    const messageCountBefore = messagesBefore?.length ?? 0

    const { error: promptError } = await client.session.promptAsync({
      path: { id: this.sessionId! },
      body: {
        model: { providerID: this.providerID, modelID: this.modelID },
        parts: [{ type: "text", text: messageText }],
      },
    })
    if (promptError)
      throw new Error(`Failed to send prompt: ${JSON.stringify(promptError)}`)

    // Poll until the prompt's terminal assistant message exists. Intermediate
    // tool-call turns also get time.completed, so completed alone is not enough.
    while (true) {
      const { data: messages, error: messagesError } =
        await client.session.messages({
          path: { id: this.sessionId! },
        })
      if (!messages)
        throw new Error(
          `Failed to list messages: ${JSON.stringify(messagesError)}`,
        )

      const assistantMessage = messages
        .slice(messageCountBefore)
        .filter(isTerminalAssistantMessage)
        .at(-1)

      if (assistantMessage) {
        if (assistantMessage.info.error)
          throw new Error(
            `Assistant message failed: ${JSON.stringify(assistantMessage.info.error)}`,
          )
        return assistantMessage
      }

      await sleep(POLL_INTERVAL_MS)
    }
  }

  private async promptInner<T>(
    userPrompt: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    if (!this.client || !this.sessionId)
      throw new Error("Session not initialized. Call init() first.")
    const client = this.client

    const jsonSchema = JSON.stringify(z.toJSONSchema(schema), null, 2)
    const initialPrompt = `${userPrompt}\n\nRespond with JSON matching this schema:\n\`\`\`json\n${jsonSchema}\n\`\`\``

    let lastParseError: string | null = null

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const messageText =
        attempt === 0
          ? initialPrompt
          : `Your previous response could not be parsed. Error: ${lastParseError}\n\nPlease respond with valid JSON matching the schema:\n\`\`\`json\n${jsonSchema}\n\`\`\``

      const result = await this.promptAsyncAndGetResponse(client, messageText)

      const rawText = result.parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("")

      try {
        const parsed = schema.safeParse(JSON.parse(extractJson(rawText)))
        if (parsed.success) return parsed.data
        lastParseError = JSON.stringify(parsed.error.issues)
      } catch (e) {
        lastParseError = e instanceof Error ? e.message : String(e)
      }
    }

    throw new Error(
      `Failed to get valid structured output after ${MAX_RETRIES} attempts. Last error: ${lastParseError}`,
    )
  }

  async prompt<T>(
    userPrompt: string,
    schema: z.ZodType<T>,
    doubleCheck: boolean,
  ): Promise<T> {
    let response = await this.promptInner(userPrompt, schema)

    if (doubleCheck) {
      const doubleCheckPrompt = `Double check your previous response and make sure it is correct.\n\nOriginal prompt: ${userPrompt}`
      response = await this.promptInner(doubleCheckPrompt, schema)
    }
    await this.promptInner(
      `Provide feedback for the instructions of the task above, is instructions clear about the task? (this is not about the code, about the instructions)`,
      AgentFeedbackSchema,
    )
      .then((result) => {
        console.log("feedbacks", result.feedbacks)
      })
      .catch((error) => {
        console.error("error", error)
      })

    return response
  }
}
