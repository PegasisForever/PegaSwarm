import Docker from "dockerode"
import { PassThrough } from "node:stream"

export const docker = new Docker()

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
  const exec = await container.exec({
    Cmd: ["opencode", "serve", "--hostname", "0.0.0.0", "--port", "4096"],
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

  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: string) => {
      if (chunk.includes(OPENCODE_READY)) {
        stdoutPass.off("data", onData)
        stderrPass.off("data", onData)
        stream.off("end", onEnd)
        stream.resume()
        resolve()
      }
    }
    const onEnd = () => reject(new Error("opencode server exited before becoming ready"))

    stdoutPass.on("data", onData)
    stderrPass.on("data", onData)
    stream.on("end", onEnd)
    stream.on("error", reject)
  })
}
