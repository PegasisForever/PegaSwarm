export type AgentRunStatus = "running" | "completed" | "failed"

export type AgentRunEntry = {
  hookToken: string
  name: string
  startedAt: number
  completedAt?: number
  status: AgentRunStatus
  latestText?: string
  /** Shown on the completed line after the run name, before duration. */
  statusSuffix?: string
  error?: string
}

export type StatusPublishTarget = {
  messageId: string
  linearThreadId: string
  content: string
}

export type StatusMessageState = {
  linearThreadId: string
  runs: AgentRunEntry[]
}

export type StatusPublisher = (target: StatusPublishTarget) => Promise<void>

export const INITIALIZING_STATUS_TEXT = ":loading: Initializing...."
