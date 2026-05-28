import { createHash } from "node:crypto"
import { type StartAgentRunRequest } from "@pegaswarm/contracts"
import {
  createGitDaemonRepo,
  type CreateGitDaemonRepoResult,
  markTriageDone,
  setAgentRunStatusSuffix,
  startAgentRun,
} from "../clients/backend.ts"

// async is required by the "use step" directive even though the body is sync.
// eslint-disable-next-line @typescript-eslint/require-await
export async function hashHookTokenStep(raw: string): Promise<string> {
  "use step"
  return createHash("md5").update(raw).digest("hex")
}
hashHookTokenStep.maxRetries = 0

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

export async function markTriageDoneStep(
  request: Parameters<typeof markTriageDone>[0],
): Promise<void> {
  "use step"
  await markTriageDone(request)
}
markTriageDoneStep.maxRetries = 0
