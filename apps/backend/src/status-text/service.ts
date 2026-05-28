import { StatusTextStore } from "./store.ts"
import type {
  AgentRunEntry,
  StatusPublisher,
  StatusPublishTarget,
} from "./types.ts"
import { resolveMessageIdForWorkflowRun } from "./workflow-context.ts"

const ELAPSED_UPDATE_INTERVAL_MS = 60_000
const RUN_TEXT_MIN_INTERVAL_MS = 30_000

/**
 * Per-hookToken throttle state for running-text publishes.
 *
 * Enforces a minimum gap of RUN_TEXT_MIN_INTERVAL_MS between two publishes
 * with trailing flush: an update arriving inside the cool-down window
 * schedules a flush at the boundary, and any later updates that arrive
 * during the window overwrite the pending data implicitly — the timer reads
 * the latest store state when it fires, so we don't carry a snapshot.
 *
 * Unlike a debounce, the trailing flush fires on a fixed deadline; a steady
 * stream of updates from a chatty agent cannot push it out indefinitely.
 */
type RunTextThrottleState = {
  lastPublishedAt: number
  pendingTimer: ReturnType<typeof setTimeout> | null
}

export class AgentRunStatusService {
  private readonly store = new StatusTextStore()
  private tickInterval: ReturnType<typeof setInterval> | null = null
  private readonly throttleByHookToken = new Map<string, RunTextThrottleState>()
  /**
   * Buffer for agent runs whose `registerAgentRun` arrives at backend BEFORE
   * the bot has finished `registerWorkflowContext` + `bindStatusMessage` for
   * the workflow. The workflow starts its first agentRun the moment
   * `startPegaSwarmWorkflow` returns, but the bot still has to do a Linear
   * round-trip for `postLinearThreadMessage` before it can register the
   * runId→messageId mapping. Without buffering, that first agentRun's entry
   * is silently dropped from the status store and never appears in the
   * Linear comment. Drained by `flushPendingAgentRuns`.
   */
  private readonly pendingByWorkflowRunId = new Map<string, AgentRunEntry[]>()

  constructor(private readonly publish: StatusPublisher) {}

  bindStatusMessage(messageId: string, linearThreadId: string): void {
    this.store.bindMessage(messageId, linearThreadId)
  }

  /**
   * Drain any agent-run entries that arrived for `workflowRunId` before the
   * bot finished binding its message. Caller (the bot) invokes this AFTER
   * `registerWorkflowContext` + `bindStatusMessage` have landed, so
   * `resolveMessageIdForWorkflowRun` is now guaranteed to return a value.
   */
  async flushPendingAgentRuns(workflowRunId: string): Promise<void> {
    const pending = this.pendingByWorkflowRunId.get(workflowRunId)
    if (!pending || pending.length === 0) return
    this.pendingByWorkflowRunId.delete(workflowRunId)
    const messageId = resolveMessageIdForWorkflowRun(workflowRunId)
    if (!messageId) return
    let lastTarget: StatusPublishTarget | null = null
    for (const entry of pending) {
      const target = this.store.addRun(messageId, entry)
      if (target) lastTarget = target
    }
    if (!lastTarget) return
    this.ensureTicking()
    await this.publish(lastTarget)
  }

  async registerAgentRun(input: {
    hookToken: string
    workflowRunId: string
    name: string
  }): Promise<void> {
    const entry: AgentRunEntry = {
      hookToken: input.hookToken,
      name: input.name,
      startedAt: Date.now(),
      status: "running",
    }
    const messageId = resolveMessageIdForWorkflowRun(input.workflowRunId)
    if (!messageId) {
      // Bot hasn't finished bindStatusMessage yet — buffer until it does.
      const list = this.pendingByWorkflowRunId.get(input.workflowRunId) ?? []
      list.push(entry)
      this.pendingByWorkflowRunId.set(input.workflowRunId, list)
      return
    }

    const target = this.store.addRun(messageId, entry)
    if (!target) return

    this.ensureTicking()
    await this.publish(target)
  }

  updateAgentRunText(hookToken: string, text: string): void {
    const updated = this.store.updateRunningText(hookToken, text)
    if (!updated) return

    const state = this.throttleByHookToken.get(hookToken)
    const now = Date.now()

    if (!state) {
      // First running-text update for this hookToken — publish immediately
      // and start the cool-down window.
      this.throttleByHookToken.set(hookToken, {
        lastPublishedAt: now,
        pendingTimer: null,
      })
      this.publishTarget(updated)
      return
    }

    const elapsed = now - state.lastPublishedAt
    if (elapsed >= RUN_TEXT_MIN_INTERVAL_MS) {
      // Cool-down expired with nothing pending — publish now.
      state.lastPublishedAt = now
      this.publishTarget(updated)
      return
    }

    // Inside the cool-down. If a trailing publish is already scheduled, do
    // nothing — when it fires it reads the latest store state, which already
    // reflects this update. Otherwise schedule it for the cool-down boundary.
    if (state.pendingTimer) return

    state.pendingTimer = setTimeout(() => {
      state.pendingTimer = null
      state.lastPublishedAt = Date.now()
      const target = this.store.formatRunByHookToken(hookToken)
      if (target) this.publishTarget(target)
    }, RUN_TEXT_MIN_INTERVAL_MS - elapsed)
  }

  async completeAgentRun(hookToken: string): Promise<void> {
    this.cancelRunTextThrottle(hookToken)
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
    this.cancelRunTextThrottle(hookToken)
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

  private cancelRunTextThrottle(hookToken: string): void {
    const state = this.throttleByHookToken.get(hookToken)
    if (state?.pendingTimer) clearTimeout(state.pendingTimer)
    this.throttleByHookToken.delete(hookToken)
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
