import { z } from "zod"

export type AgentCredentials = {
  // GitHub personal access token for repository operations
  GITHUB_TOKEN: string

  // content of ~/.local/share/opencode/auth.json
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
}

export const AgentFeedbackSchema = z.object({
  feedbacks: z.array(z.string()),
})
