import { isProduction } from "../config"
import type { AgentParams } from "./AgentParams"
import { OpencodeSession } from "./opencodeutils"
import {
  cloneGithubRepo,
  detectDriNode,
  docker,
  followProgress,
  getContainerIp,
  startOpencodeServer,
  waitForHealth,
  writeContainerFile,
} from "./dockerutils"

const AGENT_IMAGE = "pegasis0/pegaswarm-worker:latest"
const HOME_DIR = "/home/kasm-user"
const OPENCODE_AUTH_PATH = "~/.local/share/opencode/auth.json"

const driNodeDetection = detectDriNode()

export async function dockerAgent<T>(params: AgentParams<T>): Promise<T> {
  const driNode = await driNodeDetection

  const env = [
    `GITHUB_TOKEN=${params.credentials.GITHUB_TOKEN}`,
    `DISPLAY=:1`,
    ...(driNode ? [`DRINODE=${driNode.path}`, "HW3D=1"] : []),
  ]

  if (isProduction) await followProgress(await docker.pull(AGENT_IMAGE))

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
    const session = new OpencodeSession(
      `http://${containerIp}:4096`,
      params.modelID,
      params.providerID,
    )
    await session.init()
    const response = await session.prompt(params.prompt, params.schema, params.doubleCheck)

    return response
  } finally {
    // await container.remove({ force: true })
  }
}
