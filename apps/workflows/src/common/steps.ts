import { type StartAgentRunRequest } from "@pegaswarm/contracts"
import {
  createGitDaemonRepo,
  type CreateGitDaemonRepoResult,
  setAgentRunStatusSuffix,
  startAgentRun,
} from "../clients/backend.ts"

export async function createGitDaemonRepoStep(): Promise<CreateGitDaemonRepoResult> {
  "use step"
  return createGitDaemonRepo()
}
createGitDaemonRepoStep.maxRetries = 0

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
