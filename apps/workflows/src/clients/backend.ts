import {
  CreateGitDaemonRepoResponseSchema,
  SetAgentRunStatusSuffixRequestSchema,
  StartAgentRunRequestSchema,
  type SetAgentRunStatusSuffixRequest,
  type StartAgentRunRequest,
} from "@pegaswarm/contracts"
import { backendUrl } from "../config.ts"

async function backendFetch(
  path: string,
  init: RequestInit,
): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.body != null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }
  return fetch(`${backendUrl}${path}`, { ...init, headers })
}

export type CreateGitDaemonRepoResult = {
  repoId: string
  headSha: string
}

export async function createGitDaemonRepo(): Promise<CreateGitDaemonRepoResult> {
  const response = await backendFetch("/api/git/repos", { method: "POST" })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`POST /api/git/repos failed (${response.status}): ${text}`)
  }
  const { repoId, headSha } = CreateGitDaemonRepoResponseSchema.parse(
    await response.json(),
  )
  return { repoId, headSha }
}

export async function startAgentRun(
  request: StartAgentRunRequest,
): Promise<void> {
  const body = StartAgentRunRequestSchema.parse(request)
  const response = await backendFetch("/api/agents/runs", {
    method: "POST",
    body: JSON.stringify(body),
  })

  if (response.status !== 202) {
    const text = await response.text()
    throw new Error(
      `POST /api/agents/runs failed (${response.status}): ${text}`,
    )
  }
}

export async function setAgentRunStatusSuffix(
  request: SetAgentRunStatusSuffixRequest,
): Promise<void> {
  const body = SetAgentRunStatusSuffixRequestSchema.parse(request)
  const response = await backendFetch("/api/agents/runs/status-suffix", {
    method: "POST",
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/agents/runs/status-suffix failed (${response.status}): ${text}`,
    )
  }
}
