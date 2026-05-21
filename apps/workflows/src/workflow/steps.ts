import { type StartAgentRunRequest } from "@pegaswarm/contracts"
import { z } from "zod"
import {
  createGitDaemonRepo,
  setAgentRunStatusSuffix,
  startAgentRun,
} from "../clients/backend.ts"

export const prdAgentResultSchema = z.object({
  commentMdShareUrl: z.string(),
})

export type PrdAgentResult = z.infer<typeof prdAgentResultSchema>

export async function createGitDaemonRepoStep(): Promise<string> {
  "use step"
  return createGitDaemonRepo()
}
createGitDaemonRepoStep.maxRetries = 0

/** Schedules an agent run on the backend; completion resumes the workflow hook. */
export async function runAgentStep(
  request: StartAgentRunRequest,
): Promise<void> {
  "use step"
  await startAgentRun(request)
}
runAgentStep.maxRetries = 0

export async function setAgentRunStatusSuffixStep(
  request: Parameters<typeof setAgentRunStatusSuffix>[0],
): Promise<void> {
  "use step"
  await setAgentRunStatusSuffix(request)
}
setAgentRunStatusSuffixStep.maxRetries = 0
