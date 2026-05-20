import { randomUUID } from "node:crypto"
import { MCP_PORT } from "../../nitro.config"
import type { AgentParams } from "./agent-params"
import { OpencodeSession } from "../opencode/opencode-session"
import {
  MCP_LINEAR_CHANNEL_ID_HEADER,
  MCP_SESSION_ID_HEADER,
} from "../opencode/mcp-headers"
import {
  getBackendDockerNetworks,
  pickPreferredNetworkAddress,
} from "../sandbox/docker-utils"
import type { Sandbox } from "../sandbox/sandbox"
import { gitDaemonAddress, jotMcpAddress } from "../config"

const OPENCODE_AUTH_PATH = "~/.local/share/opencode/auth.json"
const OPENCODE_CONFIG_PATH = "~/.config/opencode/opencode.json"

export async function runAgent<T>(
  sandbox: Sandbox,
  params: AgentParams<T>,
): Promise<T> {
  const session = new OpencodeSession({
    modelID: params.modelID,
    providerID: params.providerID,
  })

  try {
    const homeDir = sandbox.homeDir

    await sandbox.writeFile(
      OPENCODE_AUTH_PATH,
      Buffer.from(params.credentials.OPENCODE_AUTH, "base64").toString("utf8"),
      homeDir,
    )

    const mcp: Record<string, unknown> = {
      jot: {
        type: "remote",
        url: jotMcpAddress,
        enabled: true,
      },
    }

    if (params.linearChannelId) {
      const backendIp = pickPreferredNetworkAddress(
        await getBackendDockerNetworks(),
      )
      mcp.linear = {
        type: "remote",
        url: `http://${backendIp}:${MCP_PORT}/mcp`,
        enabled: true,
        headers: {
          [MCP_SESSION_ID_HEADER]: randomUUID(),
          [MCP_LINEAR_CHANNEL_ID_HEADER]: params.linearChannelId,
        },
      }
    }

    await sandbox.writeFile(
      OPENCODE_CONFIG_PATH,
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        experimental: { mcp_timeout: 7 * 24 * 60 * 60 * 1000 }, // 7 days
        mcp,
      }),
      homeDir,
    )

    const repoDir = await sandbox.cloneRepo(
      `${gitDaemonAddress}/${params.repoId}.git`,
      homeDir,
    )
    await sandbox.startOpencodeServer(repoDir)

    const containerIp = await sandbox.getIp()
    await session.init(`http://${containerIp}:4096`)

    return await session.prompt(
      params.prompt,
      params.schema,
      params.doubleCheck,
    )
  } finally {
    await sandbox.dispose()
  }
}
