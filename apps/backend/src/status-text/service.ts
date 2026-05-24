import { debounce, type DebouncedReturn } from "perfect-debounce"
import { createLinearStatusPublisher } from "./linear-publisher.ts"
import { StatusTextStore } from "./store.ts"
import type { StatusPublisher, StatusPublishTarget } from "./types.ts"
import { resolveMessageIdForWorkflowRun } from "./workflow-context.ts"

const ELAPSED_UPDATE_INTERVAL_MS = 60_000
const RUN_TEXT_PUBLISH_DEBOUNCE_MS = 30_000

export class AgentRunStatusService {
  private readonly store = new StatusTextStore()
  private tickInterval: ReturnType<typeof setInterval> | null = null
  private readonly debouncedPublishByHookToken = new Map<
    string,
    DebouncedReturn<[], void>
  >()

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

  updateAgentRunText(hookToken: string, text: string): void {
    const isFirstRunningText = !this.store.hasRunningText(hookToken)
    const updated = this.store.updateRunningText(hookToken, text)
    if (!updated) return

    if (isFirstRunningText) {
      this.publishTarget(updated)
      return
    }

    void this.getDebouncedPublish(hookToken)()
  }

  async completeAgentRun(hookToken: string): Promise<void> {
    this.cancelDebouncedPublish(hookToken)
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
    this.cancelDebouncedPublish(hookToken)
    const target = this.store.failRun(hookToken, error)
    if (!target) return

    await this.publish(target)
    this.stopTickingIfIdle()
  }

  private publishTarget(target: StatusPublishTarget): void {
    void this.publish(target).catch((err: unknown) => {
      console.error("[agent] failed to publish status text update:", err)
    })
  }

  private getDebouncedPublish(hookToken: string): DebouncedReturn<[], void> {
    let debounced = this.debouncedPublishByHookToken.get(hookToken)
    if (!debounced) {
      debounced = debounce(async () => {
        const target = this.store.formatRunByHookToken(hookToken)
        if (!target) return
        try {
          await this.publish(target)
        } catch (err: unknown) {
          console.error(
            "[agent] failed to publish debounced status text update:",
            err,
          )
        }
      }, RUN_TEXT_PUBLISH_DEBOUNCE_MS)
      this.debouncedPublishByHookToken.set(hookToken, debounced)
    }
    return debounced
  }

  private cancelDebouncedPublish(hookToken: string): void {
    this.debouncedPublishByHookToken.get(hookToken)?.cancel()
    this.debouncedPublishByHookToken.delete(hookToken)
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
