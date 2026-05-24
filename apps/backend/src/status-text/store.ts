import { formatAgentRunStatus } from "./format.ts"
import type {
  AgentRunEntry,
  StatusMessageState,
  StatusPublishTarget,
} from "./types.ts"

export class StatusTextStore {
  private readonly messages = new Map<string, StatusMessageState>()

  bindMessage(messageId: string, linearThreadId: string): void {
    this.messages.set(messageId, { linearThreadId, runs: [] })
  }

  addRun(
    messageId: string,
    run: AgentRunEntry,
    now = Date.now(),
  ): StatusPublishTarget | null {
    const message = this.messages.get(messageId)
    if (!message) return null

    message.runs.push(run)
    return this.toPublishTarget(messageId, message, now)
  }

  updateRunningText(
    hookToken: string,
    text: string,
    now = Date.now(),
  ): StatusPublishTarget | null {
    const located = this.findRun(hookToken)
    if (!located || located.run.status !== "running") return null

    located.run.latestText = text
    return this.toPublishTarget(located.messageId, located.message, now)
  }

  hasRunningText(hookToken: string): boolean {
    const located = this.findRun(hookToken)
    if (!located || located.run.status !== "running") return false
    return located.run.latestText !== undefined
  }

  completeRun(hookToken: string, now = Date.now()): StatusPublishTarget | null {
    const located = this.findRun(hookToken)
    if (!located) return null

    located.run.status = "completed"
    located.run.completedAt = now
    delete located.run.latestText

    return this.toPublishTarget(located.messageId, located.message, now)
  }

  setCompletedStatusSuffix(
    hookToken: string,
    text: string,
    now = Date.now(),
  ): StatusPublishTarget | null {
    const located = this.findRun(hookToken)
    if (!located || located.run.status !== "completed") return null

    located.run.statusSuffix = text
    return this.toPublishTarget(located.messageId, located.message, now)
  }

  failRun(
    hookToken: string,
    error: string,
    now = Date.now(),
  ): StatusPublishTarget | null {
    const located = this.findRun(hookToken)
    if (!located) return null

    located.run.status = "failed"
    located.run.completedAt = now
    located.run.error = error
    delete located.run.latestText

    return this.toPublishTarget(located.messageId, located.message, now)
  }

  messageIdsWithRunningAgents(): string[] {
    const messageIds: string[] = []
    for (const [messageId, message] of this.messages) {
      if (message.runs.some((run) => run.status === "running")) {
        messageIds.push(messageId)
      }
    }
    return messageIds
  }

  formatMessage(
    messageId: string,
    now = Date.now(),
  ): StatusPublishTarget | null {
    const message = this.messages.get(messageId)
    if (!message || message.runs.length === 0) return null
    return this.toPublishTarget(messageId, message, now)
  }

  formatRunByHookToken(
    hookToken: string,
    now = Date.now(),
  ): StatusPublishTarget | null {
    const located = this.findRun(hookToken)
    if (!located) return null
    return this.toPublishTarget(located.messageId, located.message, now)
  }

  hasRunningAgents(): boolean {
    for (const message of this.messages.values()) {
      if (message.runs.some((run) => run.status === "running")) return true
    }
    return false
  }

  private findRun(hookToken: string): {
    messageId: string
    message: StatusMessageState
    run: AgentRunEntry
  } | null {
    for (const [messageId, message] of this.messages) {
      const run = message.runs.find((entry) => entry.hookToken === hookToken)
      if (run) return { messageId, message, run }
    }
    return null
  }

  private toPublishTarget(
    messageId: string,
    message: StatusMessageState,
    now: number,
  ): StatusPublishTarget | null {
    if (message.runs.length === 0) return null
    return {
      messageId,
      linearThreadId: message.linearThreadId,
      content: formatAgentRunStatus(message.runs, now),
    }
  }
}
