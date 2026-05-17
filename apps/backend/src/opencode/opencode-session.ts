import { createOpencodeClient } from "@opencode-ai/sdk"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { QuestionThreadSession } from "../linear/question-threads"

const AgentFeedbackSchema = z.object({
  feedbacks: z.array(z.string()),
})

const MAX_RETRIES = 5

function extractJson(text: string): string {
  const match = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  return match?.[1]?.trim() ?? text.trim()
}

type OpencodeClient = ReturnType<typeof createOpencodeClient>

export type OpencodeSessionParams = {
  modelID: string
  providerID: string
  /** When omitted, the session does not provide MCP question-thread tools. */
  linearChannelId?: string
}

export class OpencodeSession {
  private client: OpencodeClient | null = null
  private sessionId: string | null = null
  private modelID: string
  private providerID: string
  readonly mcpToken: string | null
  readonly questionThreads: QuestionThreadSession | null

  constructor(params: OpencodeSessionParams) {
    this.modelID = params.modelID
    this.providerID = params.providerID
    if (params.linearChannelId) {
      this.mcpToken = randomUUID()
      this.questionThreads = new QuestionThreadSession({
        token: this.mcpToken,
        linearChannelId: params.linearChannelId,
      })
    } else {
      this.mcpToken = null
      this.questionThreads = null
    }
  }

  dispose(): void {
    this.questionThreads?.dispose()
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

      const { data: result, error: promptError } =
        await client.session.prompt({
          path: { id: this.sessionId },
          body: {
            model: { providerID: this.providerID, modelID: this.modelID },
            parts: [{ type: "text", text: messageText }],
          },
        })
      if (!result)
        throw new Error(`Failed to send prompt: ${JSON.stringify(promptError)}`)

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
    ).then(result => {
      console.log("feedbacks", result.feedbacks)
    }).catch(error => {
      console.error("error", error)
    })

    return response
  }
}
