import { drinode } from "../config"
import type { AgentParams } from "./AgentParams"
import { runOpencodePrompt } from "./opencodeutils"
import {
  cloneGithubRepo,
  docker,
  followProgress,
  getContainerIp,
  startOpencodeServer,
  statDeviceGid,
  writeContainerFile,
} from "./dockerutils"
import type Docker from "dockerode"

const STAT_IMAGE = "busybox"
const AGENT_IMAGE = "pegaswarm-agent:latest"
const HOME_DIR = "/home/kasm-user"
const OPENCODE_AUTH_PATH = "~/.local/share/opencode/auth.json"

type DriNode = { path: string; gid: number }

async function detectDriNode(): Promise<DriNode | null> {
  try {
    await followProgress(await docker.pull(STAT_IMAGE))
    const gid = await statDeviceGid(drinode, STAT_IMAGE)
    console.log(`[sandbox] DRI available: ${drinode} (gid ${gid})`)
    return { path: drinode, gid }
  } catch {
    console.log(`[sandbox] DRI not available: ${drinode} not found`)
    return null
  }
}

const driNodeDetection = detectDriNode()

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForHealth(container: Docker.Container) {
  const deadline = Date.now() + 60_000

  while (Date.now() < deadline) {
    const inspection = await container.inspect()
    const healthStatus = inspection.State.Health?.Status

    if (healthStatus === "healthy") return
    if (healthStatus === "unhealthy")
      throw new Error("Agent container became unhealthy")
    if (!inspection.State.Running)
      throw new Error("Agent container stopped before becoming healthy")

    await sleep(1_000)
  }

  throw new Error("Timed out waiting for agent container health check")
}

export async function dockerAgent<T>(params: AgentParams<T>) {
  const driNode = params.withDesktop ? await driNodeDetection : null

  const env = [
    `GITHUB_TOKEN=${params.credentials.GITHUB_TOKEN}`,
    ...(driNode ? [`DRINODE=${driNode.path}`, "HW3D=1"] : []),
  ]

  await followProgress(await docker.pull(AGENT_IMAGE))

  const container = await docker.createContainer({
    Image: AGENT_IMAGE,
    Env: env,
    HostConfig: {
      ...(driNode ? { GroupAdd: [String(driNode.gid)] } : {}),
      Privileged: true,
    },
  })

  try {
    await container.start()
    await waitForHealth(container)
    const containerIp = await getContainerIp(container)
    await writeContainerFile(
      container,
      OPENCODE_AUTH_PATH,
      params.credentials.OPENCODE_AUTH,
      HOME_DIR,
    )
    const repoDir = await cloneGithubRepo(
      container,
      params.githubRepo,
      HOME_DIR,
    )
    await startOpencodeServer(container, repoDir)
    const response = await runOpencodePrompt(
      `http://${containerIp}:4096`,
      params.prompt,
      params.modelID,
      params.providerID,
      params.schema,
    )

    return { id: container.id, repoDir, containerIp, response }
  } catch (error) {
    try {
      await container.remove({ force: true })
    } catch (removeError) {
      console.error("[dockerAgent] failed to clean up container", removeError)
    }
    throw error
  }
}
