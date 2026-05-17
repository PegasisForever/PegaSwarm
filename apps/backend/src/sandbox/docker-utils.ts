import Docker from "dockerode"
import { hostname } from "node:os"
import { PassThrough } from "node:stream"
import { drinode } from "../config"

export const docker = new Docker()

let cachedBackendIp: string | null = null

export async function getBackendDockerIp(): Promise<string> {
  if (cachedBackendIp) return cachedBackendIp

  const id = hostname()
  const container = docker.getContainer(id)
  const info = await container.inspect()
  const networks = info.NetworkSettings.Networks
  const bridge = networks["bridge"]?.IPAddress
  if (bridge) return (cachedBackendIp = bridge)

  for (const net of Object.values(networks)) {
    if (net?.IPAddress) return (cachedBackendIp = net.IPAddress)
  }

  throw new Error(
    `Backend container "${id}" has no bridge IP. Backend must run inside a docker container on the bridge network for workers to reach it.`,
  )
}

const STAT_IMAGE = "busybox"

export type DriNode = { path: string; gid: number }

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function detectDriNode(): Promise<DriNode | null> {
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

export async function waitForHealth(container: Docker.Container) {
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

export function followProgress(stream: NodeJS.ReadableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    docker.modem.followProgress(stream, (error: Error | null) => {
      if (error) { reject(error); return }
      resolve()
    })
  })
}

function parseGid(statOutput: string): number {
  const match = statOutput.match(/Gid:\s+\(\s*(\d+)\s*\//)
  if (!match?.[1]) throw new Error(`Failed to parse GID from stat output:\n${statOutput}`)
  const gid = Number.parseInt(match[1], 10)
  if (Number.isNaN(gid)) throw new Error(`Parsed invalid GID: ${match[1]}`)
  return gid
}

export async function statDeviceGid(path: string, statImage: string): Promise<number> {
  const output = new PassThrough()
  output.setEncoding("utf8")

  let statOutput = ""
  output.on("data", (chunk: string) => { statOutput += chunk })

  await new Promise<void>((resolve, reject) => {
    docker.run(
      statImage,
      ["stat", path],
      output,
      { Tty: true, HostConfig: { AutoRemove: true, Privileged: true } },
      {},
      (error: Error | null) => {
        if (error) { reject(error); return }
        resolve()
      },
    )
  })

  return parseGid(statOutput)
}

export interface ExecResult {
  stdout: string
  stderr: string
  exitCode: number
}

export async function execContainer(container: Docker.Container, cmd: string[], cwd: string): Promise<ExecResult> {
  const exec = await container.exec({
    Cmd: cmd,
    AttachStdout: true,
    AttachStderr: true,
    WorkingDir: cwd,
  })

  const stream = await exec.start({ Detach: false })

  const stdoutPass = new PassThrough()
  const stderrPass = new PassThrough()
  stdoutPass.setEncoding("utf8")
  stderrPass.setEncoding("utf8")

  docker.modem.demuxStream(stream, stdoutPass, stderrPass)

  let stdout = ""
  let stderr = ""
  stdoutPass.on("data", (chunk: string) => { stdout += chunk })
  stderrPass.on("data", (chunk: string) => { stderr += chunk })

  await new Promise<void>((resolve, reject) => {
    stream.on("end", resolve)
    stream.on("error", reject)
  })

  const { ExitCode } = await exec.inspect()
  return { stdout, stderr, exitCode: ExitCode ?? -1 }
}

export async function writeContainerFile(container: Docker.Container, path: string, content: string, cwd: string) {
  const dir = path.substring(0, path.lastIndexOf("/"))
  const base64 = Buffer.from(content).toString("base64")

  const { exitCode } = await execContainer(container, ["sh", "-c", `mkdir -p ${dir} && printf '%s' ${base64} | base64 -d > ${path}`], cwd)
  if (exitCode !== 0) throw new Error(`Failed to write ${path} in container (exit ${exitCode})`)
}

export async function getContainerIp(container: Docker.Container): Promise<string> {
  const inspection = await container.inspect()
  const ip = inspection.NetworkSettings.Networks["bridge"]?.IPAddress
  if (!ip) throw new Error("Failed to get container IP address")
  return ip
}

export async function cloneGithubRepo(container: Docker.Container, githubRepo: string, cwd: string): Promise<string> {
  const { exitCode, stderr } = await execContainer(container, ["gh", "repo", "clone", githubRepo], cwd)
  if (exitCode !== 0) throw new Error(`Failed to clone ${githubRepo} (exit ${exitCode}): ${stderr.trim()}`)
  const repoName = githubRepo.split("/").at(-1)!.replace(/\.git$/, "")
  return `${cwd}/${repoName}`
}

const OPENCODE_READY = "opencode server listening on"

export async function startOpencodeServer(container: Docker.Container, cwd: string): Promise<void> {
  const startScript = [
    "bash", "-c",
    `nohup /home/kasm-user/.opencode/bin/opencode serve --hostname 0.0.0.0 --port 4096 >/tmp/opencode.log 2>&1 &
    for i in $(seq 1 30); do
      grep -q '${OPENCODE_READY}' /tmp/opencode.log 2>/dev/null && exit 0
      sleep 1
    done
    cat /tmp/opencode.log >&2
    exit 1`,
  ]

  const { exitCode, stderr } = await execContainer(container, startScript, cwd)
  if (exitCode !== 0) throw new Error(`opencode server failed to start: ${stderr}`)
}
