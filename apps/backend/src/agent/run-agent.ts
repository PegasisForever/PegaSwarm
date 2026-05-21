import { randomUUID } from "node:crypto"
import type { AgentParams, AgentRunResult } from "./agent-params.ts"
import { OpencodeSession } from "../opencode/opencode-session.ts"
import {
  MCP_LINEAR_CHANNEL_ID_HEADER,
  MCP_SESSION_ID_HEADER,
} from "../opencode/mcp-headers.ts"
import {
  getBackendDockerNetworks,
  pickPreferredNetworkAddress,
} from "../sandbox/docker-utils.ts"
import type { Sandbox } from "../sandbox/sandbox.ts"
import {
  commentMdServerUrl,
  context7ApiKey,
  gitDaemonAddress,
  gitUserEmail,
  gitUserName,
  linearApiKey,
  MCP_PORT,
} from "../config.ts"

const OPENCODE_AUTH_PATH = "~/.local/share/opencode/auth.json"
const OPENCODE_CONFIG_PATH = "~/.config/opencode/opencode.json"

export async function runAgent<T>(
  sandbox: Sandbox,
  params: AgentParams<T>,
  interactive?: boolean,
): Promise<AgentRunResult<T>> {
  const session = new OpencodeSession({
    modelID: params.modelID,
    providerID: params.providerID,
    variant: params.variant,
    systemMessage: params.systemMessage,
  })

  try {
    const homeDir = sandbox.homeDir

    await sandbox.writeFile(
      OPENCODE_AUTH_PATH,
      Buffer.from(params.credentials.OPENCODE_AUTH, "base64").toString("utf8"),
      homeDir,
    )

    const mcp: Record<string, unknown> = {
      "computer-use": {
        type: "local",
        command: [`${homeDir}/.local/bin/computer-use`],
        enabled: true,
      },
      "comment-md": {
        type: "local",
        command: [`${homeDir}/.local/bin/comment-md`, "mcp"],
        environment: {
          COMMENT_MD_SERVER_URL: commentMdServerUrl,
        },
        enabled: true,
      },
      "chrome-devtools": {
        type: "local",
        command: [`${homeDir}/.local/bin/chrome-devtools-mcp`],
        enabled: true,
      },
      "s3-upload": {
        type: "local",
        command: [`${homeDir}/.local/bin/s3-upload-mcp`],
        environment: {
          AWS_ACCESS_KEY_ID: "minioadmin",
          AWS_SECRET_ACCESS_KEY: "minioadmin",
          AWS_REGION: "us-east-1",
          S3_BUCKET: "pegaswarm",
          S3_ENDPOINT_URL: "http://minio:9000",
          S3_UPLOAD_BASE_URL: "http://localhost:9000",
        },
        enabled: true,
      },
      linear: {
        type: "remote",
        url: "https://mcp.linear.app/mcp",
        oauth: false,
        headers: {
          Authorization: `Bearer ${linearApiKey}`,
        },
        enabled: true,
      },
      context7: {
        type: "remote",
        url: "https://mcp.context7.com/mcp",
        headers: {
          CONTEXT7_API_KEY: context7ApiKey,
        },
        enabled: true,
      },
    }

    if (params.linearChannelId) {
      const backendIp = pickPreferredNetworkAddress(
        await getBackendDockerNetworks(),
      )
      mcp["ask-question"] = {
        type: "remote",
        url: `http://${backendIp}:${MCP_PORT}/mcp`,
        headers: {
          [MCP_SESSION_ID_HEADER]: randomUUID(),
          [MCP_LINEAR_CHANNEL_ID_HEADER]: params.linearChannelId,
        },
        enabled: true,
      }
    }

    await sandbox.writeFile(
      OPENCODE_CONFIG_PATH,
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        experimental: { mcp_timeout: 7 * 24 * 60 * 60 * 1000 }, // 7 days
        permission: "allow",
        mcp,
      }),
      homeDir,
    )

    await sandbox.configureGitIdentity(gitUserEmail, gitUserName)

    const branch = randomUUID()
    const repoDir = await sandbox.cloneRepo(
      `${gitDaemonAddress}/${params.repoId}.git`,
      homeDir,
      params.initBranch,
    )
    await sandbox.createBranch(repoDir, branch)
    await sandbox.startOpencodeServer(repoDir)

    const containerIp = await sandbox.getIp()
    await session.init(`http://${containerIp}:4096`)

    if (interactive) {
      console.log(
        `OpenCode: opencode attach -s ${session.sessionId} http://localhost:4096`,
      )
      console.log(
        `Shell:    docker exec -it ${(await sandbox.getId()).slice(0, 8)} bash`,
      )
      console.log(`VNC:      http://localhost:6901`)
      return { result: undefined as T, branch }
    }

    const result = await session.prompt(
      params.prompt,
      params.schema,
      params.doubleCheck,
      params.onTextPart,
    )

    return { result, branch }
  } finally {
    if (!interactive) await sandbox.dispose()
  }
}
