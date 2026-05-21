import { type StartAgentRunRequest } from "@pegaswarm/contracts"
import { z } from "zod"
import { createGitDaemonRepo, startAgentRun } from "../clients/backend.ts"

export const prdAgentResultSchema = z.object({
  commentMdShareUrl: z.string(),
})

export type PrdAgentResult = z.infer<typeof prdAgentResultSchema>

export async function createGitDaemonRepoStep(): Promise<string> {
  "use step"
  return createGitDaemonRepo()
}

/** Schedules an agent run on the backend; completion resumes the workflow hook. */
export async function runAgentStep(
  request: StartAgentRunRequest,
): Promise<void> {
  "use step"
  await startAgentRun(request)
}
