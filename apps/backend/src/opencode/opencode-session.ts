import { createOpencodeClient } from "@opencode-ai/sdk"
import { z } from "zod"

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
  /** OpenCode reasoning-effort variant; sent on every promptAsync. */
  variant: string
  /** Sent as OpenCode `system` on every promptAsync in this session. */
  systemMessage?: string
}

type PromptAsyncBody = NonNullable<
  Parameters<OpencodeClient["session"]["promptAsync"]>[0]["body"]
> & { variant: string }

export type PromptTextCallback = (text: string) => void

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
  return (
    message.info.finish !== "tool-calls" && message.info.finish !== "unknown"
  )
}

function emitTextParts(
  messages: MessageListItem[],
  seen: Map<string, string>,
  onTextPart?: PromptTextCallback,
): void {
  if (!onTextPart) return
  for (const message of messages) {
    if (message.info.role !== "assistant") continue
    for (const part of message.parts) {
      if (part.type !== "text") continue
      const text = part.text.trim()
      if (!text) continue
      if (seen.get(part.id) === text) continue
      seen.set(part.id, text)
      onTextPart(text)
    }
  }
}

export class OpencodeSession {
  private client: OpencodeClient | null = null
  sessionId: string | null = null
  private modelID: string
  private providerID: string
  private variant: string
  private systemMessage: string | undefined

  constructor(params: OpencodeSessionParams) {
    this.modelID = params.modelID
    this.providerID = params.providerID
    this.variant = params.variant
    this.systemMessage = params.systemMessage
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
    onTextPart?: PromptTextCallback,
  ): Promise<{ parts: Array<{ type: string; text?: string }> }> {
    const { data: messagesBefore } = await client.session.messages({
      path: { id: this.sessionId! },
    })
    const messageCountBefore = messagesBefore?.length ?? 0

    const { error: promptError } = await client.session.promptAsync({
      path: { id: this.sessionId! },
      body: {
        model: { providerID: this.providerID, modelID: this.modelID },
        variant: this.variant,
        ...(this.systemMessage !== undefined
          ? { system: this.systemMessage }
          : {}),
        parts: [{ type: "text", text: messageText }],
      } as PromptAsyncBody,
    })
    if (promptError)
      throw new Error(`Failed to send prompt: ${JSON.stringify(promptError)}`)

    const seenTextParts = new Map<string, string>()

    while (true) {
      const { data: messages, error: messagesError } =
        await client.session.messages({
          path: { id: this.sessionId! },
        })
      if (!messages)
        throw new Error(
          `Failed to list messages: ${JSON.stringify(messagesError)}`,
        )

      const newMessages = messages.slice(messageCountBefore)
      emitTextParts(newMessages, seenTextParts, onTextPart)

      const assistantMessage = newMessages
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
    onTextPart?: PromptTextCallback,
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

      const result = await this.promptAsyncAndGetResponse(
        client,
        messageText,
        onTextPart,
      )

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
    onTextPart?: PromptTextCallback,
  ): Promise<T> {
    let response = await this.promptInner(userPrompt, schema, onTextPart)

    if (doubleCheck) {
      const doubleCheckPrompt = `Double check your previous response and make sure it is correct.\n\nOriginal prompt: ${userPrompt}`
      response = await this.promptInner(doubleCheckPrompt, schema, onTextPart)
    }

    return response
  }
}
