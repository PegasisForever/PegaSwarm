import {
  createTRPCClient,
  httpBatchLink,
  httpLink,
  splitLink,
  type TRPCClient,
} from "@trpc/client"
import type { AppRouter } from "cursor-sdk-server/router"
import { z } from "zod"
import type { AgentCredentials } from "../../agent/agent-params.ts"
import { AgentHarness, type PromptTextCallback } from "../agent-harness.ts"
import type { McpServerMap } from "../mcp-server-config.ts"
import type { Sandbox } from "../../sandbox/sandbox.ts"

const MAX_RETRIES = 5
const POLL_INTERVAL_MS = 500
const POLL_RETRY_ATTEMPTS = 10
const POLL_RETRY_INTERVAL_MS = 3000
const CURSOR_SDK_SERVER_PORT = 3847
const CURSOR_SDK_SERVER_READY = "cursor-sdk-server listening on"

export type CursorHarnessParams = {
  modelID: string
  modelParams?: Record<string, string>
}

type CursorClient = TRPCClient<AppRouter>

function toModelParams(
  params?: Record<string, string>,
): Array<{ id: string; value: string }> | undefined {
  if (!params) return undefined
  return Object.entries(params).map(([id, value]) => ({ id, value }))
}

function extractJson(text: string): string {
  const match = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  return match?.[1]?.trim() ?? text.trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function retry<T>(
  fn: () => Promise<T>,
  attempts: number,
  intervalMs: number,
): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (i < attempts - 1) await sleep(intervalMs)
    }
  }
  throw lastErr
}

function createCursorClient(baseUrl: string): CursorClient {
  return createTRPCClient<AppRouter>({
    links: [
      splitLink({
        condition(op) {
          return op.path === "run.poll"
        },
        true: httpLink({ url: baseUrl }),
        false: httpBatchLink({ url: baseUrl }),
      }),
    ],
  })
}

const CURSOR_SDK_SERVER_LOG_PATH = "/tmp/cursor-sdk-server.log"

export class CursorHarness extends AgentHarness {
  private client: CursorClient | null = null
  sessionId: string | null = null
  private repoDir: string | null = null
  private sandbox: Sandbox | null = null
  private modelID: string
  private modelParams: Record<string, string> | undefined
  private systemMessage: string | undefined

  constructor(params: CursorHarnessParams) {
    super()
    this.modelID = params.modelID
    this.modelParams = params.modelParams
  }

  async setup(
    sandbox: Sandbox,
    credentials: AgentCredentials,
    mcpServers: McpServerMap,
    repoDir: string,
    systemMessage?: string,
  ): Promise<void> {
    if (!credentials.CURSOR_API_KEY)
      throw new Error("CURSOR_API_KEY is required for CursorHarness.setup()")

    this.repoDir = repoDir
    this.sandbox = sandbox
    this.systemMessage = systemMessage

    await this.startServer(sandbox, repoDir)

    const sandboxIp = await sandbox.getIp()
    this.client = createCursorClient(
      `http://${sandboxIp}:${CURSOR_SDK_SERVER_PORT}/trpc`,
    )

    const agent = await this.client.agent.create.mutate({
      model: { id: this.modelID, params: toModelParams(this.modelParams) },
      cwd: repoDir,
      mcpServers,
    })
    if (!agent.agentId)
      throw new Error("cursor-sdk-server agent.create returned no agentId")
    this.sessionId = agent.agentId
  }

  private async startServer(sandbox: Sandbox, cwd: string): Promise<void> {
    const startScript = [
      "bash",
      "-c",
      `nohup cursor-sdk-server --host 0.0.0.0 --port ${CURSOR_SDK_SERVER_PORT} >${CURSOR_SDK_SERVER_LOG_PATH} 2>&1 &
    for i in $(seq 1 30); do
      grep -q '${CURSOR_SDK_SERVER_READY}' ${CURSOR_SDK_SERVER_LOG_PATH} 2>/dev/null && exit 0
      sleep 1
    done
    cat ${CURSOR_SDK_SERVER_LOG_PATH} >&2
    exit 1`,
    ]

    const { exitCode, stderr } = await sandbox.exec(startScript, cwd)
    if (exitCode !== 0)
      throw new Error(`cursor-sdk-server failed to start: ${stderr}`)
  }

  async collectServerLog(): Promise<string | null> {
    if (!this.sandbox || !this.repoDir) return null
    try {
      const { stdout, exitCode } = await this.sandbox.exec(
        ["cat", CURSOR_SDK_SERVER_LOG_PATH],
        this.repoDir,
      )
      if (exitCode !== 0) return null
      return stdout
    } catch {
      return null
    }
  }

  private buildPrompt(userPrompt: string, schema: z.ZodType<unknown>): string {
    const jsonSchema = JSON.stringify(z.toJSONSchema(schema), null, 2)
    const parts = [
      this.systemMessage,
      userPrompt,
      `Respond with JSON matching this schema:\n\`\`\`json\n${jsonSchema}\n\`\`\``,
    ].filter((part): part is string => part !== undefined)
    return parts.join("\n\n")
  }

  private async runPrompt(
    prompt: string,
    onTextPart?: PromptTextCallback,
  ): Promise<string> {
    if (!this.client || !this.sessionId)
      throw new Error("Agent not initialized. Call setup() first.")

    const client = this.client
    const run = await client.run.start.mutate({
      agentId: this.sessionId,
      prompt,
    })

    while (true) {
      const poll = await retry(
        () => client.run.poll.mutate({ runId: run.runId }),
        POLL_RETRY_ATTEMPTS,
        POLL_RETRY_INTERVAL_MS,
      )

      for (const message of poll.messages) {
        const text = message.content.trim()
        if (text) {
          onTextPart?.(`[${message.eventType}] ${text}`)
        }
      }

      if (poll.status === "finished") return poll.resultText

      if (poll.status !== "running") {
        throw new Error(`Cursor run ended with status: ${poll.status}`)
      }

      await sleep(POLL_INTERVAL_MS)
    }
  }

  private async promptInner<T>(
    userPrompt: string,
    schema: z.ZodType<T>,
    onTextPart?: PromptTextCallback,
  ): Promise<T> {
    const jsonSchema = JSON.stringify(z.toJSONSchema(schema), null, 2)
    let lastParseError: string | null = null

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const prompt =
        attempt === 0
          ? this.buildPrompt(userPrompt, schema)
          : `Your previous response could not be parsed. Error: ${lastParseError}\n\nPlease respond with valid JSON matching the schema:\n\`\`\`json\n${jsonSchema}\n\`\`\``

      const rawText = await this.runPrompt(prompt, onTextPart)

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
    if (!this.repoDir)
      throw new Error("Agent not initialized. Call setup() first.")
    return `cursor-agent --workspace ${this.repoDir}`
  }
}
