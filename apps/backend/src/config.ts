export const BACKEND_PORT: number = 3000
export const MCP_PORT: number = 3001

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
export const linearWebhookSecret = readEnv("LINEAR_WEBHOOK_SECRET")

export const commentMdServerUrl = requireEnv("COMMENT_MD_SERVER_URL")
export const gitDaemonAddress = requireEnv("GIT_DAEMON_ADDRESS")
export const gitDaemonMgmtAddress = requireEnv("GIT_DAEMON_MGMT_ADDRESS")
export const projectGithubUrl = requireEnv("PROJECT_GITHUB_URL")
export const gitUserEmail = requireEnv("GIT_USER_EMAIL")
export const gitUserName = requireEnv("GIT_USER_NAME")

export const workflowsUrl = requireEnv("WORKFLOWS_URL")

export const agentImage = readEnv(
  "AGENT_IMAGE",
  "pegasis0/pegaswarm-worker:latest",
)!
export const dockerSandboxHomeDir = readEnv(
  "DOCKER_SANDBOX_HOME_DIR",
  "/home/kasm-user",
)!