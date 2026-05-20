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
export const linearWebhookSecret = readEnv("LINEAR_WEBHOOK_SECRET")

export const jotMcpAddress = requireEnv("JOT_MCP_ADDRESS")
export const gitDaemonAddress = requireEnv("GIT_DAEMON_ADDRESS")
export const gitDaemonMgmtAddress = requireEnv("GIT_DAEMON_MGMT_ADDRESS")
export const projectGithubUrl = requireEnv("PROJECT_GITHUB_URL")