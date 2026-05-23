import type { AgentCredentials } from "./agent-params.ts"

export function agentCredentialsFromEnv(): AgentCredentials {
  return {
    ...(process.env.GITHUB_TOKEN
      ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN }
      : {}),
    ...(process.env.OPENCODE_AUTH
      ? { OPENCODE_AUTH: process.env.OPENCODE_AUTH }
      : {}),
    ...(process.env.CURSOR_API_KEY
      ? { CURSOR_API_KEY: process.env.CURSOR_API_KEY }
      : {}),
  }
}
