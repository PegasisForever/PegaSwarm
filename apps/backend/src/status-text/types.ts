export type AgentRunStatus = "running" | "completed" | "failed"

export type AgentRunEntry = {
  hookToken: string
  name: string
  startedAt: number
  completedAt?: number
  status: AgentRunStatus
  /**
   * Most recent harness log lines, bounded to LATEST_TEXTS_LIMIT entries
   * (oldest first). Only populated while `status === "running"`. The store
   * pushes per update and slices to keep the window small; the formatter
   * renders them as a blockquote under the running entry's header.
   */
  latestTexts?: string[]
  /** Shown on the completed line after the run name, before duration. */
  statusSuffix?: string
  error?: string
}

/** Maximum harness lines kept in `latestTexts` for a running entry. */
export const LATEST_TEXTS_LIMIT = 3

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
