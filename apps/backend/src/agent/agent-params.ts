import type { z } from "zod"

export type AgentCredentials = {
  // GitHub personal access token for repository operations
  GITHUB_TOKEN: string

  // content of ~/.local/share/opencode/auth.json, base64 encoded
  OPENCODE_AUTH: string
}

export type AgentParams<T> = {
  githubRepo: string
  prompt: string
  schema: z.ZodType<T>

  modelID: string
  providerID: string

  doubleCheck: boolean

  credentials: AgentCredentials

  /**
   * If provided, the worker is given an MCP server exposing question-thread tools
   * tied to this Linear channel. Omit to run the agent without any MCP tools.
   */
  linearChannelId?: string
}
