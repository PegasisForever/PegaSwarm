import type Docker from "dockerode"
import { PassThrough } from "node:stream"
import {
  agentImage,
  BACKEND_PORT,
  dockerSandboxHomeDir,
  dockerSandboxMaxMemoryMb,
  isProduction,
} from "../config.ts"
import type { AgentCredentials } from "../agent/agent-params.ts"
import { Sandbox, type SandboxExecResult } from "./sandbox.ts"
import {
  detectDriNode,
  docker,
  dockerNetworksFromInspect,
  ensurePnpmStoreVolume,
  ensureYarnCacheVolume,
  followProgress,
  getBackendDockerNetworks,
  pickPreferredNetworkAddress,
  PNPM_STORE_VOLUME,
  pnpmStoreMountPath,
  YARN_CACHE_VOLUME,
  yarnCacheMountPath,
  type ExecResult,
} from "./docker-utils.ts"

const driNodeDetection = detectDriNode()

export type DockerSandboxCreateParams = {
  credentials: AgentCredentials
  /** Map named services to container TCP ports published to the same ports on the host. */
  publishPorts?: Record<string, number>
}

export class DockerSandbox extends Sandbox {
  private container: Docker.Container
  readonly homeDir: string
  private readonly publishedPorts: Record<string, number>

  private constructor(
    container: Docker.Container,
    homeDir: string,
    publishedPorts: Record<string, number>,
  ) {
    super()
    this.container = container
    this.homeDir = homeDir
    this.publishedPorts = publishedPorts
  }

  static async create(
    params: DockerSandboxCreateParams,
  ): Promise<DockerSandbox> {
    const driNode = await driNodeDetection

    await Promise.all([ensureYarnCacheVolume(), ensurePnpmStoreVolume()])
    const yarnCachePath = yarnCacheMountPath(dockerSandboxHomeDir)
    const pnpmStorePath = pnpmStoreMountPath(dockerSandboxHomeDir)

    const env = [
      ...(params.credentials.GITHUB_TOKEN
        ? [`GITHUB_TOKEN=${params.credentials.GITHUB_TOKEN}`]
        : []),
      ...(params.credentials.CURSOR_API_KEY
        ? [`CURSOR_API_KEY=${params.credentials.CURSOR_API_KEY}`]
        : []),
      `DISPLAY=:1`,
      `TZ=${process.env.TZ}`,
      `YARN_CACHE_FOLDER=${yarnCachePath}`,
      // pnpm reads npmrc-style settings via env vars prefixed `npm_config_`.
      // `store-dir` is the canonical knob for the content-addressable store.
      `npm_config_store_dir=${pnpmStorePath}`,
      ...(driNode ? [`DRINODE=${driNode.path}`, "HW3D=1"] : []),
    ]

    if (isProduction) await followProgress(await docker.pull(agentImage))

    const backendNetworks = await getBackendDockerNetworks()
    const endpointsConfig = Object.fromEntries(
      backendNetworks.map(({ name }) => [name, {}]),
    )

    // external-communications CLI inside the worker uses this to reach the
    // backend HTTP API (question-thread + pr-state endpoints). The worker's
    // own localhost is the worker, not the backend — so we must inject the
    // backend's IP on a docker network the worker shares with it.
    const backendIp = pickPreferredNetworkAddress(backendNetworks)
    env.push(`EXT_COMM_BACKEND_URL=http://${backendIp}:${BACKEND_PORT}`)

    const publishedPorts = params.publishPorts ?? {}
    const ports = Object.values(publishedPorts)
    const exposedPorts =
      ports.length > 0
        ? Object.fromEntries(ports.map((port) => [`${port}/tcp`, {}]))
        : undefined
    const portBindings =
      ports.length > 0
        ? Object.fromEntries(
            ports.map((port) => [
              `${port}/tcp`,
              [{ HostIp: "0.0.0.0", HostPort: String(port) }],
            ]),
          )
        : undefined

    const container = await docker.createContainer({
      Image: agentImage,
      Env: env,
      ExposedPorts: exposedPorts,
      HostConfig: {
        ...(driNode ? { GroupAdd: [String(driNode.gid)] } : {}),
        Privileged: true,
        Memory: dockerSandboxMaxMemoryMb * 1024 * 1024,
        Binds: [
          `${YARN_CACHE_VOLUME}:${yarnCachePath}`,
          `${PNPM_STORE_VOLUME}:${pnpmStorePath}`,
        ],
        PortBindings: portBindings,
      },
      NetworkingConfig: { EndpointsConfig: endpointsConfig },
    })

    const sandbox = new DockerSandbox(
      container,
      dockerSandboxHomeDir,
      publishedPorts,
    )
    await container.start()
    await sandbox.waitForHealthy()
    return sandbox
  }

  private async waitForHealthy(): Promise<void> {
    const deadline = Date.now() + 60_000

    while (Date.now() < deadline) {
      const inspection = await this.container.inspect()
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

  async getIp(): Promise<string> {
    const inspection = await this.container.inspect()
    const networks = dockerNetworksFromInspect(inspection.NetworkSettings.Networks)
    if (networks.length === 0)
      throw new Error("Failed to get container IP address")
    return pickPreferredNetworkAddress(networks)
  }

  async getId(): Promise<string> {
    const { Id } = await this.container.inspect()
    return Id
  }

  async writeFile(path: string, content: string, cwd: string): Promise<void> {
    const dir = path.substring(0, path.lastIndexOf("/"))
    const base64 = Buffer.from(content).toString("base64")

    const { exitCode } = await this.exec(
      ["sh", "-c", `mkdir -p ${dir} && printf '%s' ${base64} | base64 -d > ${path}`],
      cwd,
    )
    if (exitCode !== 0)
      throw new Error(`Failed to write ${path} in container (exit ${exitCode})`)
  }

  async configureGitIdentity(email: string, name: string): Promise<void> {
    for (const [key, value] of [
      ["user.email", email],
      ["user.name", name],
    ] as const) {
      const { exitCode, stderr } = await this.exec(
        ["git", "config", "--global", key, value],
        this.homeDir,
      )
      if (exitCode !== 0)
        throw new Error(
          `Failed to set git ${key} (exit ${exitCode}): ${stderr.trim()}`,
        )
    }
  }

  async cloneRepo(
    cloneUrl: string,
    cwd: string,
    branch?: string,
  ): Promise<string> {
    const cmd = branch
      ? ["git", "clone", "--branch", branch, cloneUrl]
      : ["git", "clone", cloneUrl]
    const { exitCode, stderr } = await this.exec(cmd, cwd)
    if (exitCode !== 0)
      throw new Error(
        `Failed to clone ${cloneUrl}${branch ? ` (branch ${branch})` : ""} (exit ${exitCode}): ${stderr.trim()}`,
      )
    const repoName = cloneUrl.split("/").at(-1)!.replace(/\.git$/, "")
    return `${cwd}/${repoName}`
  }

  async createBranch(repoDir: string, branchName: string): Promise<void> {
    const { exitCode, stderr } = await this.exec(
      ["git", "checkout", "-b", branchName],
      repoDir,
    )
    if (exitCode !== 0)
      throw new Error(
        `Failed to create branch ${branchName} (exit ${exitCode}): ${stderr.trim()}`,
      )
  }

  async exec(cmd: string[], cwd: string): Promise<SandboxExecResult> {
    return this.execInContainer(cmd, cwd)
  }

  async shellCommand(): Promise<string> {
    const id = await this.getId()
    return `docker exec -it ${id.slice(0, 8)} bash`
  }

  async dispose(): Promise<void> {
    await this.container.remove({ force: true })
  }

  private async execInContainer(cmd: string[], cwd: string): Promise<ExecResult> {
    const exec = await this.container.exec({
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
    stdoutPass.on("data", (chunk: string) => {
      stdout += chunk
    })
    stderrPass.on("data", (chunk: string) => {
      stderr += chunk
    })

    await new Promise<void>((resolve, reject) => {
      stream.on("end", resolve)
      stream.on("error", reject)
    })

    const { ExitCode } = await exec.inspect()
    return { stdout, stderr, exitCode: ExitCode ?? -1 }
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
