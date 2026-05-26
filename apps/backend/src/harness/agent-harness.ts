import type { z } from "zod"
import type { AgentCredentials } from "../agent/agent-params.ts"
import type { McpServerMap } from "./mcp-server-config.ts"
import type { Sandbox } from "../sandbox/sandbox.ts"

export type PromptTextCallback = (text: string) => void

export abstract class AgentHarness {
  abstract readonly sessionId: string | null

  abstract setup(
    sandbox: Sandbox,
    credentials: AgentCredentials,
    mcpServers: McpServerMap,
    repoDir: string,
    systemMessage?: string,
    sessionId?: string,
  ): Promise<void>

  abstract prompt<T>(
    userPrompt: string,
    schema: z.ZodType<T>,
    doubleCheck: boolean,
    onTextPart?: PromptTextCallback,
  ): Promise<T>

  abstract attachCommand(): string

  /**
   * Return the harness's in-sandbox server log (e.g. cursor-sdk-server.log)
   * so the caller can ship it to logs-drain before the sandbox is disposed.
   * Returns null when there is no server log to collect, the sandbox is no
   * longer reachable, or the harness type doesn't ship a server process.
   * Default implementation: no-op.
   */
  collectServerLog(): Promise<string | null> {
    return Promise.resolve(null)
  }
}
