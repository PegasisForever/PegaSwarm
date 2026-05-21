import type { z } from "zod"

export type AgentCredentials = {
  // GitHub personal access token (optional; used by gh in the worker when set)
  GITHUB_TOKEN?: string

  // content of ~/.local/share/opencode/auth.json, base64 encoded
  OPENCODE_AUTH: string
}

export type AgentRunResult<T> = {
  result: T
  /** Random branch created in the sandbox after clone */
  branch: string
}

export type AgentParams<T> = {
  /** Git daemon repo id (uuid from `POST /repos`) */
  repoId: string
  /** Branch to clone; default branch when omitted */
  initBranch?: string
  prompt: string
  /** OpenCode per-prompt system instructions; sent on every prompt in the run. */
  systemMessage?: string
  schema: z.ZodType<T>

  modelID: string
  providerID: string
  /** OpenCode reasoning-effort variant (e.g. low, medium, high). */
  variant: string

  doubleCheck: boolean

  credentials: AgentCredentials

  /**
   * If provided, the worker is also given an MCP server exposing question-thread tools
   * tied to this Linear channel.
   */
  linearChannelId?: string

  onTextPart?: (text: string) => void
}
