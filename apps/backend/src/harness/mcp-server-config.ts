export type LocalMcpServerConfig = {
  type: "local"
  command: string[]
  environment?: Record<string, string>
  timeout?: number
}

export type RemoteMcpServerConfig = {
  type: "remote"
  url: string
  headers?: Record<string, string>
  timeout?: number
}

export type McpServerConfig = LocalMcpServerConfig | RemoteMcpServerConfig

export type McpServerMap = Record<string, McpServerConfig>
