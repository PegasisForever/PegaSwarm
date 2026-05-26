import { randomUUID } from "node:crypto"
import type { AgentParams, AgentRunResult } from "./agent-params.ts"
import { appendLogLine } from "../clients/logs-drain.ts"
import { buildMcpServers } from "../harness/build-mcp-servers.ts"
import type { AgentHarness } from "../harness/agent-harness.ts"
import type { Sandbox } from "../sandbox/sandbox.ts"
import { gitDaemonAddress, gitUserEmail, gitUserName } from "../config.ts"

export async function runAgent<T>(
  sandbox: Sandbox,
  harness: AgentHarness,
  params: AgentParams<T>,
  hookToken?: string,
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

    const onTextPart =
      hookToken || params.onTextPart
        ? (text: string) => {
            params.onTextPart?.(text)
            if (hookToken) {
              void appendLogLine(hookToken, text).catch((err: unknown) => {
                console.error("[agent] failed to upload log line:", err)
              })
            }
          }
        : undefined

    const result = await harness.prompt(
      params.prompt,
      params.schema,
      params.doubleCheck,
      onTextPart,
    )

    return { result, branch }
  } finally {
    if (!interactive) {
      if (hookToken) {
        try {
          const serverLog = await harness.collectServerLog()
          if (serverLog && serverLog.trim()) {
            await appendLogLine(
              hookToken,
              `\n=== cursor-sdk-server.log ===\n${serverLog}`,
            )
          }
        } catch (err) {
          console.error("[agent] failed to upload server log:", err)
        }
      }
      await sandbox.dispose()
    }
  }
}
