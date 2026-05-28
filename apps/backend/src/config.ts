export const BACKEND_PORT: number = 3000

function readEnv(name: string, fallback?: string) {
  return process.env[name] ?? fallback
}

export const isProduction = readEnv("NODE_ENV", "development") === "production"
export const drinode = readEnv("DRINODE", "/dev/dri/renderD128")!

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

export const linearApiKey = requireEnv("LINEAR_API_KEY")
export const context7ApiKey = requireEnv("CONTEXT7_API_KEY")
export const openrouterApiKey = requireEnv("OPENROUTER_API_KEY")
export const linearWebhookSecret = readEnv("LINEAR_WEBHOOK_SECRET")

export const commentMdServerUrl = requireEnv("COMMENT_MD_SERVER_URL")
export const gitDaemonAddress = requireEnv("GIT_DAEMON_ADDRESS")
export const gitDaemonMgmtAddress = requireEnv("GIT_DAEMON_MGMT_ADDRESS")
export const projectGithubUrl = requireEnv("PROJECT_GITHUB_URL")
export const gitUserEmail = requireEnv("GIT_USER_EMAIL")
export const gitUserName = requireEnv("GIT_USER_NAME")

export const workflowsUrl = requireEnv("WORKFLOWS_URL")
export const logsDrainUrl = requireEnv("LOGS_DRAIN_URL")
/**
 * Public-facing logs-drain origin used in user-visible URLs (e.g., the
 * Linear status text links the step name to `<base>/logs/<hookToken>`).
 * Distinct from `LOGS_DRAIN_URL` (the inside-docker-network address used by
 * the backend to POST log lines). Defaults to `http://localhost:12000`,
 * which is what docker-compose exposes on the host in dev.
 */
export const logsDrainPublicUrl = readEnv(
  "LOGS_DRAIN_PUBLIC_URL",
  "http://localhost:12000",
)!

export const agentImage = readEnv(
  "AGENT_IMAGE",
  "pegasis0/pegaswarm-worker:latest",
)!
export const dockerSandboxHomeDir = readEnv(
  "DOCKER_SANDBOX_HOME_DIR",
  "/home/kasm-user",
)!

function readIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`)
  }
  return parsed
}

export const maxConcurrentAgentRuns: number = readIntEnv(
  "MAX_CONCURRENT_AGENT_RUNS",
  8,
)

/**
 * Per-worker container memory cap, in megabytes. Maps to Docker's
 * `HostConfig.Memory` when creating sandbox containers. Bounds the
 * blast radius of an agent that goes runaway (e.g., Shallow Review's
 * parallel mechanical-checks fan-out stacking pnpm build + pnpm test +
 * sub-agents + chrome on top of each other) — the worker gets
 * OOM-killed at this ceiling instead of pulling the host down with it.
 * Default 12288 (12 GB).
 */
export const dockerSandboxMaxMemoryMb: number = readIntEnv(
  "DOCKER_SANDBOX_MAX_MEMORY_MB",
  12288,
)