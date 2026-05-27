import { agentImage, isProduction } from "../config.ts"
import { docker, followProgress } from "./docker-utils.ts"

let cachedAgentImageHash: string | undefined

export async function getAgentImageHash(): Promise<string> {
  if (cachedAgentImageHash) return cachedAgentImageHash

  const image = docker.getImage(agentImage)
  try {
    cachedAgentImageHash = await inspectAgentImageHash(image)
    return cachedAgentImageHash
  } catch (error) {
    if (!isProduction) {
      await followProgress(await docker.pull(agentImage))
      cachedAgentImageHash = await inspectAgentImageHash(image)
      return cachedAgentImageHash
    }
    throw error
  }
}

/** Test-only helper. Clears the in-process image hash memo. */
export function __resetAgentImageHashCacheForTest(): void {
  cachedAgentImageHash = undefined
}

async function inspectAgentImageHash(
  image: ReturnType<typeof docker.getImage>,
): Promise<string> {
  const inspect = await image.inspect()
  const digest = inspect.RepoDigests?.find(Boolean)
  if (digest) return digest
  if (inspect.Id) return inspect.Id
  throw new Error(`Could not resolve hash for agent image ${agentImage}`)
}
