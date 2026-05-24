import { createLinearStatusPublisher } from "./linear-publisher.ts"
import { StatusTextStore } from "./store.ts"
import type { StatusPublisher } from "./types.ts"
import { resolveMessageIdForWorkflowRun } from "./workflow-context.ts"

const ELAPSED_UPDATE_INTERVAL_MS = 60_000

export class AgentRunStatusService {
  private readonly store = new StatusTextStore()
  private tickInterval: ReturnType<typeof setInterval> | null = null

  constructor(private readonly publish: StatusPublisher) {}

  bindStatusMessage(messageId: string, linearThreadId: string): void {
    this.store.bindMessage(messageId, linearThreadId)
  }

  async registerAgentRun(input: {
    hookToken: string
    workflowRunId: string
    name: string
  }): Promise<void> {
    const messageId = resolveMessageIdForWorkflowRun(input.workflowRunId)
    if (!messageId) return

    const target = this.store.addRun(messageId, {
      hookToken: input.hookToken,
      name: input.name,
      startedAt: Date.now(),
      status: "running",
    })
    if (!target) return

    this.ensureTicking()
    await this.publish(target)
  }

  async updateAgentRunText(hookToken: string, text: string): Promise<void> {
    const target = this.store.updateRunningText(hookToken, text)
    if (!target) return
    await this.publish(target)
  }

  async completeAgentRun(hookToken: string): Promise<void> {
    const target = this.store.completeRun(hookToken)
    if (!target) return

    await this.publish(target)
    this.stopTickingIfIdle()
  }

  async setCompletedRunStatusSuffix(
    hookToken: string,
    text: string,
  ): Promise<boolean> {
    const target = this.store.setCompletedStatusSuffix(hookToken, text)
    if (!target) return false

    await this.publish(target)
    return true
  }

  async failAgentRun(hookToken: string, error: string): Promise<void> {
    const target = this.store.failRun(hookToken, error)
    if (!target) return

    await this.publish(target)
    this.stopTickingIfIdle()
  }

  private ensureTicking(): void {
    if (this.tickInterval) return
    this.tickInterval = setInterval(() => {
      void this.republishRunningStatuses()
    }, ELAPSED_UPDATE_INTERVAL_MS)
  }

  private stopTickingIfIdle(): void {
    if (!this.tickInterval || this.store.hasRunningAgents()) return
    clearInterval(this.tickInterval)
    this.tickInterval = null
  }

  private async republishRunningStatuses(): Promise<void> {
    const messageIds = this.store.messageIdsWithRunningAgents()
    await Promise.all(
      messageIds.map(async (messageId) => {
        const target = this.store.formatMessage(messageId)
        if (!target) return
        await this.publish(target)
      }),
    )
  }
}

export const agentRunStatus = new AgentRunStatusService(
  createLinearStatusPublisher(),
)
