import { createHash } from "node:crypto"
import type { StartAgentRunRequest } from "@pegaswarm/contracts"
import { prisma } from "../db/prisma.ts"
import { resolveRepoHeadSha } from "./resolve-repo-head-sha.ts"
import { getAgentImageHash } from "../sandbox/agent-image-hash.ts"

type AgentRunCacheInputs = {
  request: Omit<StartAgentRunRequest, "hookToken" | "workflowRunId" | "name">
  agentImageHash: string
  repoHeadSha: string
}

export type AgentRunCacheHit = {
  cacheKey: string
  result: unknown
  branch: string
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`
  }

  const object = value as Record<string, unknown>
  const keys = Object.keys(object).sort()
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
    .join(",")}}`
}

export function computeAgentRunCacheKey(inputs: AgentRunCacheInputs): string {
  return createHash("sha256").update(stableStringify(inputs)).digest("hex")
}

export function executionInputsFromRequest(
  request: StartAgentRunRequest,
): AgentRunCacheInputs["request"] {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- excluded from cache key
  const { hookToken, workflowRunId, name, ...executionInputs } = request
  return executionInputs
}

export async function buildAgentRunCacheInputs(
  request: StartAgentRunRequest,
): Promise<AgentRunCacheInputs> {
  const [agentImageHash, repoHeadSha] = await Promise.all([
    getAgentImageHash(),
    resolveRepoHeadSha(request.repoId, request.initBranch),
  ])

  return {
    request: executionInputsFromRequest(request),
    agentImageHash,
    repoHeadSha,
  }
}

export async function lookupAgentRunCache(
  request: StartAgentRunRequest,
): Promise<AgentRunCacheHit | null> {
  const inputs = await buildAgentRunCacheInputs(request)
  const cacheKey = computeAgentRunCacheKey(inputs)

  const entry = await prisma.agentRunCache.findUnique({
    where: { cacheKey },
  })
  if (!entry) return null

  return {
    cacheKey,
    result: entry.result,
    branch: entry.branch,
  }
}

export async function storeAgentRunCache(
  request: StartAgentRunRequest,
  output: { result: unknown; branch: string },
): Promise<string> {
  const inputs = await buildAgentRunCacheInputs(request)
  const cacheKey = computeAgentRunCacheKey(inputs)

  await prisma.agentRunCache.upsert({
    where: { cacheKey },
    create: {
      cacheKey,
      result: output.result as object,
      branch: output.branch,
    },
    update: {
      result: output.result as object,
      branch: output.branch,
    },
  })

  return cacheKey
}
