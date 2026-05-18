import { isProduction } from "../config"
import { BACKEND_PORT } from "../../nitro.config"
import type { AgentParams } from "./agent-params"
import { OpencodeSession } from "../opencode/opencode-session"
import {
  cloneGithubRepo,
  detectDriNode,
  docker,
  followProgress,
  getBackendDockerIp,
  getContainerIp,
  startOpencodeServer,
  waitForHealth,
  writeContainerFile,
} from "./docker-utils"

const AGENT_IMAGE = "pegasis0/pegaswarm-worker:latest"
const HOME_DIR = "/home/kasm-user"
const OPENCODE_AUTH_PATH = "~/.local/share/opencode/auth.json"
const OPENCODE_CONFIG_PATH = "~/.config/opencode/opencode.json"

const driNodeDetection = detectDriNode()
const backendIpDetection = getBackendDockerIp()

export async function dockerAgent<T>(params: AgentParams<T>): Promise<T> {
  const driNode = await driNodeDetection
  const backendIp = await backendIpDetection

  const env = [
    `GITHUB_TOKEN=${params.credentials.GITHUB_TOKEN}`,
    `DISPLAY=:1`,
    `TZ=${process.env.TZ}`,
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

  const session = new OpencodeSession({
    modelID: params.modelID,
    providerID: params.providerID,
    linearChannelId: params.linearChannelId,
  })

  try {
    await container.start()
    await waitForHealth(container)
    const containerIp = await getContainerIp(container)
    await writeContainerFile(
      container,
      OPENCODE_AUTH_PATH,
      Buffer.from(params.credentials.OPENCODE_AUTH, "base64").toString("utf8"),
      HOME_DIR,
    )
    if (session.mcpToken) {
      await writeContainerFile(
        container,
        OPENCODE_CONFIG_PATH,
        JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          experimental: { mcp_timeout: 7 * 24 * 60 * 60 * 1000 }, // 7 days
          mcp: {
            pegaswarm: {
              type: "remote",
              url: `http://${backendIp}:${BACKEND_PORT}/api/mcp`,
              enabled: true,
              headers: { Authorization: `Bearer ${session.mcpToken}` },
            },
          },
        }),
        HOME_DIR,
      )
    }
    const repoDir = await cloneGithubRepo(
      container,
      params.githubRepo,
      HOME_DIR,
    )
    await startOpencodeServer(container, repoDir)
    await session.init(`http://${containerIp}:4096`)
    const response = await session.prompt(
      params.prompt,
      params.schema,
      params.doubleCheck,
    )

    return response
  } finally {
    session.dispose()
    await container.remove({ force: true })
  }
}
