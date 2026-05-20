import { once } from "node:events"
import { clearInterval, setInterval } from "node:timers"
import { z } from "zod"
import { runAgent } from "../agent/run-agent.ts"
import { agentCredentialsFromEnv } from "../workflow/steps.ts"
import { createGitDaemonRepo } from "../git-daemon.ts"
import { projectGithubUrl } from "../config.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"

const PUBLISHED_PORTS = {
  opencode: 4096,
  vnc: 6901,
} as const

async function main() {
  const credentials = agentCredentialsFromEnv()
  const repoId = await createGitDaemonRepo(projectGithubUrl)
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
    process.exit(0)
  }

  await runAgent<void>(
    sandbox,
    {
      doubleCheck: false,
      repoId,
      prompt: "",
      schema: z.custom<void>(),
      modelID: "gpt-5.4-mini",
      providerID: "openai",
      credentials,
    },
    true,
  )

  console.log("\nPress Ctrl+C to stop the sandbox.")

  if (process.stdin.isTTY) process.stdin.resume()

  const keepAlive = setInterval(() => {}, 24 * 60 * 60 * 1000)

  try {
    await Promise.race([
      once(process, "SIGINT"),
      once(process, "SIGTERM"),
    ])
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
