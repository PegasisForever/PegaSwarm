import { randomUUID } from "node:crypto"
import type { McpServerMap } from "./mcp-server-config.ts"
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
  linearApiKey,
  MCP_PORT,
} from "../config.ts"

export async function buildMcpServers(
  sandbox: Sandbox,
  linearChannelId?: string,
): Promise<McpServerMap> {
  const homeDir = sandbox.homeDir

  const mcpServers: McpServerMap = {
    "computer-use": {
      type: "local",
      command: [`${homeDir}/.local/bin/computer-use`],
    },
    "comment-md": {
      type: "local",
      command: [`${homeDir}/.local/bin/comment-md`, "mcp"],
      environment: {
        COMMENT_MD_SERVER_URL: commentMdServerUrl,
      },
    },
    "chrome-devtools": {
      type: "local",
      command: [`${homeDir}/.local/bin/chrome-devtools-mcp`],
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
    },
    "local-deploy": {
      type: "local",
      command: [`${homeDir}/.local/bin/local-deploy-mcp`],
      environment: {
        LOCAL_DEPLOY_MANAGEMENT_ADDRESS: "http://local-deploy:11001",
      },
    },
    linear: {
      type: "remote",
      url: "https://mcp.linear.app/mcp",
      headers: {
        Authorization: `Bearer ${linearApiKey}`,
      },
    },
    context7: {
      type: "remote",
      url: "https://mcp.context7.com/mcp",
      headers: {
        CONTEXT7_API_KEY: context7ApiKey,
      },
    },
  }

  if (linearChannelId) {
    const backendIp = pickPreferredNetworkAddress(
      await getBackendDockerNetworks(),
    )
    mcpServers["ask-question"] = {
      type: "remote",
      url: `http://${backendIp}:${MCP_PORT}/mcp`,
      headers: {
        [MCP_SESSION_ID_HEADER]: randomUUID(),
        [MCP_LINEAR_CHANNEL_ID_HEADER]: linearChannelId,
      },
    }
  }

  return mcpServers
}
