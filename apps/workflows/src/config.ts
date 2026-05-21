export const WORKFLOWS_PORT: number = 3002

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

export const backendUrl = requireEnv("BACKEND_URL")

export const agentModelID = requireEnv("AGENT_MODEL_ID")
export const agentProviderID = requireEnv("AGENT_PROVIDER_ID")
export const agentVariant = requireEnv("AGENT_VARIANT")
