import type { AgentCredentials } from "./agent-params.ts"

export function agentCredentialsFromEnv(): AgentCredentials {
  const opencodeAuth = process.env.OPENCODE_AUTH
  if (!opencodeAuth) throw new Error("OPENCODE_AUTH is required")
  return {
    ...(process.env.GITHUB_TOKEN
      ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN }
      : {}),
    OPENCODE_AUTH: opencodeAuth,
  }
}
