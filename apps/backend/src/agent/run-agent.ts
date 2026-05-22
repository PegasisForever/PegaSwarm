import { randomUUID } from "node:crypto"
import type { AgentParams, AgentRunResult } from "./agent-params.ts"
import { buildMcpServers } from "../harness/build-mcp-servers.ts"
import type { AgentHarness } from "../harness/agent-harness.ts"
import type { Sandbox } from "../sandbox/sandbox.ts"
import { gitDaemonAddress, gitUserEmail, gitUserName } from "../config.ts"

export async function runAgent<T>(
  sandbox: Sandbox,
  harness: AgentHarness,
  params: AgentParams<T>,
  interactive?: boolean,
): Promise<AgentRunResult<T>> {
  try {
    const mcpServers = await buildMcpServers(sandbox, params.linearChannelId)

    await sandbox.configureGitIdentity(gitUserEmail, gitUserName)

    const branch = randomUUID()
    const repoDir = await sandbox.cloneRepo(
      `${gitDaemonAddress}/${params.repoId}.git`,
      sandbox.homeDir,
      params.initBranch,
    )
    await sandbox.createBranch(repoDir, branch)
    await harness.setup(
      sandbox,
      params.credentials,
      mcpServers,
      repoDir,
      params.systemMessage,
    )

    if (interactive) {
      console.log(`Attach:   ${harness.attachCommand()}`)
      console.log(`Shell:    ${await sandbox.shellCommand()}`)
      console.log(`VNC:      http://localhost:6901`)
      return { result: undefined as T, branch }
    }

    const result = await harness.prompt(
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
