import { once } from "node:events"
import { clearInterval, setInterval } from "node:timers"
import { z } from "zod"
import { runAgent } from "../agent/run-agent.ts"
import { agentCredentialsFromEnv } from "../agent/credentials.ts"
import { OpencodeHarness } from "../harness/opencode/opencode-harness.ts"
import { createGitDaemonRepo } from "../git-daemon.ts"
import { projectGithubUrl } from "../config.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"
import { startLinearMcpServer } from "../opencode/mcp-server.ts"

const PUBLISHED_PORTS = {
  opencode: 4096,
  vnc: 6901,
} as const

async function main() {
  const credentials = agentCredentialsFromEnv()
  const linearMcpServer = await startLinearMcpServer()
  const { repoId } = await createGitDaemonRepo(projectGithubUrl)
  const sandbox = await DockerSandbox.create({
    credentials,
    publishPorts: PUBLISHED_PORTS,
  })

  let disposing = false
  const dispose = async () => {
    if (disposing) return
    disposing = true
    console.log("\nDisposing sandbox...")
    await sandbox.dispose()
    await linearMcpServer.close()
    process.exit(0)
  }

  const harness = new OpencodeHarness({
    modelID: "gpt-5.4-mini-fast",
    providerID: "openai",
    variant: "none",
  })

  await runAgent<void>(
    sandbox,
    harness,
    {
      doubleCheck: false,
      repoId,
      prompt: "",
      schema: z.custom<void>(),
      credentials,
      linearChannelId: "linear:369b0369-bb96-40d6-96af-431dbfedce8d",
    },
    undefined,
    true,
  )

  console.log("\nPress Ctrl+C to stop the sandbox.")

  if (process.stdin.isTTY) process.stdin.resume()

  const keepAlive = setInterval(() => {}, 24 * 60 * 60 * 1000)

  try {
    await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")])
  } finally {
    clearInterval(keepAlive)
    await dispose()
  }
}

try {
  await main()
} catch (err) {
  console.error(err)
  process.exit(1)
}
