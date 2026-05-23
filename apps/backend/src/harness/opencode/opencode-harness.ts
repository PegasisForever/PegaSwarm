import { createOpencodeClient } from "@opencode-ai/sdk"
import { z } from "zod"
import type { AgentCredentials } from "../../agent/agent-params.ts"
import {
  AgentHarness,
  type PromptTextCallback,
} from "../agent-harness.ts"
import type { McpServerMap } from "../mcp-server-config.ts"
import type { Sandbox } from "../../sandbox/sandbox.ts"

const MAX_RETRIES = 5
const POLL_INTERVAL_MS = 5_000
const OPENCODE_AUTH_PATH = "~/.local/share/opencode/auth.json"
const OPENCODE_CONFIG_PATH = "~/.config/opencode/opencode.json"
const OPENCODE_PORT = 4096
const OPENCODE_READY = "opencode server listening on"

type OpencodeClient = ReturnType<typeof createOpencodeClient>

export type OpencodeHarnessParams = {
  modelID: string
  providerID: string
  /** OpenCode reasoning-effort variant; sent on every promptAsync. */
  variant: string
}

type PromptAsyncBody = NonNullable<
  Parameters<OpencodeClient["session"]["promptAsync"]>[0]["body"]
> & { variant: string }

type MessageListItem = NonNullable<
  Awaited<ReturnType<OpencodeClient["session"]["messages"]>>["data"]
>[number]

function extractJson(text: string): string {
  const match = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  return match?.[1]?.trim() ?? text.trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function toOpencodeMcp(servers: McpServerMap): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      { ...server, enabled: true },
    ]),
  )
}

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

export class OpencodeHarness extends AgentHarness {
  private client: OpencodeClient | null = null
  sessionId: string | null = null
  private modelID: string
  private providerID: string
  private variant: string
  private systemMessage: string | undefined

  constructor(params: OpencodeHarnessParams) {
    super()
    this.modelID = params.modelID
    this.providerID = params.providerID
    this.variant = params.variant
  }

  async setup(
    sandbox: Sandbox,
    credentials: AgentCredentials,
    mcpServers: McpServerMap,
    repoDir: string,
    systemMessage?: string,
    sessionId?: string,
  ): Promise<void> {
    if (!credentials.OPENCODE_AUTH)
      throw new Error("OPENCODE_AUTH is required for OpencodeHarness.setup()")

    this.systemMessage = systemMessage
    const homeDir = sandbox.homeDir

    await sandbox.writeFile(
      OPENCODE_AUTH_PATH,
      Buffer.from(credentials.OPENCODE_AUTH, "base64").toString("utf8"),
      homeDir,
    )

    await sandbox.writeFile(
      OPENCODE_CONFIG_PATH,
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        experimental: { mcp_timeout: 7 * 24 * 60 * 60 * 1000 }, // 7 days
        permission: "allow",
        mcp: toOpencodeMcp(mcpServers),
      }),
      homeDir,
    )

    await this.startServer(sandbox, repoDir)

    const sandboxIp = await sandbox.getIp()
    await this.init(`http://${sandboxIp}:${OPENCODE_PORT}`, sessionId)
  }

  private async startServer(sandbox: Sandbox, cwd: string): Promise<void> {
    const startScript = [
      "bash",
      "-c",
      `nohup /home/kasm-user/.opencode/bin/opencode serve --hostname 0.0.0.0 --port ${OPENCODE_PORT} >/tmp/opencode.log 2>&1 &
    for i in $(seq 1 30); do
      grep -q '${OPENCODE_READY}' /tmp/opencode.log 2>/dev/null && exit 0
      sleep 1
    done
    cat /tmp/opencode.log >&2
    exit 1`,
    ]

    const { exitCode, stderr } = await sandbox.exec(startScript, cwd)
    if (exitCode !== 0)
      throw new Error(`opencode server failed to start: ${stderr}`)
  }

  private async init(baseUrl: string, sessionId?: string): Promise<string> {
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
      throw new Error("Session not initialized. Call setup() first.")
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

  attachCommand(): string {
    if (!this.sessionId)
      throw new Error("Session not initialized. Call setup() first.")
    return `opencode attach -s ${this.sessionId} http://localhost:${OPENCODE_PORT}`
  }
}
