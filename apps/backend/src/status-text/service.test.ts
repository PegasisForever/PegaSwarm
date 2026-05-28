import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AgentRunStatusService } from "./service.ts"
import { registerWorkflowContext } from "./workflow-context.ts"
import type { StatusPublishTarget } from "./types.ts"

/**
 * Tests use fake timers and assert against `publish.mock.calls.length`, which
 * is incremented synchronously on every call. That lets us avoid running the
 * 60s tick interval that `ensureTicking` registers on agent-run registration
 * — using `vi.runOnlyPendingTimersAsync` would advance that interval and
 * trigger spurious republishes that aren't part of the throttle under test.
 */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function setupService(): {
  service: AgentRunStatusService
  hookToken: string
  messageId: string
  publishedContents: () => string[]
  publishCount: () => number
} {
  const publishedContents: string[] = []
  const publish = vi.fn((target: StatusPublishTarget): Promise<void> => {
    publishedContents.push(target.content)
    return Promise.resolve()
  })
  const service = new AgentRunStatusService(publish)

  const workflowRunId = "wrun_test"
  const messageId = "msg-1"
  const hookToken = "agent:hook-1"

  registerWorkflowContext(workflowRunId, messageId)
  service.bindStatusMessage(messageId, "linear:thread-1")
  void service.registerAgentRun({
    hookToken,
    workflowRunId,
    name: "Write PRD",
  })

  return {
    service,
    hookToken,
    messageId,
    publishedContents: () => [...publishedContents],
    publishCount: () => publish.mock.calls.length,
  }
}

describe("AgentRunStatusService running-text throttle", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-05-24T00:00:00.000Z"))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("publishes the first running-text update immediately", async () => {
    const { service, hookToken, publishedContents, publishCount } =
      setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    service.updateAgentRunText(hookToken, "Drafting")
    await flushMicrotasks()

    expect(publishCount() - baseline).toBe(1)
    expect(publishedContents().at(-1)).toContain("> Drafting")
  })

  it("holds an update inside the cool-down and flushes at the boundary", async () => {
    const { service, hookToken, publishedContents, publishCount } =
      setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    // T0: first update — publishes immediately.
    service.updateAgentRunText(hookToken, "At T0")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1)

    // T15: second update — within the 30s window, must be held.
    vi.advanceTimersByTime(15_000)
    service.updateAgentRunText(hookToken, "At T15")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1)
    expect(publishedContents().at(-1)).toContain("> At T0")

    // T30: cool-down boundary — pending publish fires with the latest data.
    vi.advanceTimersByTime(15_000)
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(2)
    expect(publishedContents().at(-1)).toContain("> At T15")
  })

  it("coalesces multiple in-window updates into a single trailing publish", async () => {
    const { service, hookToken, publishedContents, publishCount } =
      setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    // T0: immediate publish.
    service.updateAgentRunText(hookToken, "At T0")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1)

    // T10, T15, T25: all held.
    vi.advanceTimersByTime(10_000)
    service.updateAgentRunText(hookToken, "At T10")
    vi.advanceTimersByTime(5_000)
    service.updateAgentRunText(hookToken, "At T15")
    vi.advanceTimersByTime(10_000)
    service.updateAgentRunText(hookToken, "At T25")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1)

    // T30: single trailing flush with the latest in-window data. The quote
    // block now keeps the last 3 lines, so T10/T15/T25 all show up.
    vi.advanceTimersByTime(5_000)
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(2)
    expect(publishedContents().at(-1)).toContain("> At T25")
  })

  it("publishes immediately when an update arrives after the cool-down with no pending timer", async () => {
    const { service, hookToken, publishedContents, publishCount } =
      setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    service.updateAgentRunText(hookToken, "At T0")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1)

    // T40: 30s+ since last publish with no pending updates — publishes now.
    vi.advanceTimersByTime(40_000)
    service.updateAgentRunText(hookToken, "At T40")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(2)
    expect(publishedContents().at(-1)).toContain("> At T40")
  })

  it("does not re-publish after a trailing flush if no further updates arrive", async () => {
    const { service, hookToken, publishCount } = setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    service.updateAgentRunText(hookToken, "At T0")
    vi.advanceTimersByTime(15_000)
    service.updateAgentRunText(hookToken, "At T15")
    vi.advanceTimersByTime(15_000)
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(2)

    // Quiet period — only the 60s elapsed-tick (separate mechanism) could fire
    // at +30s from here; the throttle itself must not produce more.
    vi.advanceTimersByTime(29_000)
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(2)
  })

  it("cancels a pending trailing flush when the agent run completes", async () => {
    const { service, hookToken, publishCount } = setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    service.updateAgentRunText(hookToken, "At T0")
    vi.advanceTimersByTime(10_000)
    service.updateAgentRunText(hookToken, "At T10")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1) // only T0 published; T10 pending

    // Completion fires its own publish and must cancel the pending trailing one.
    await service.completeAgentRun(hookToken)
    const afterComplete = publishCount()

    // Advance past the trailing deadline — the throttle must not fire.
    vi.advanceTimersByTime(25_000)
    await flushMicrotasks()
    expect(publishCount()).toBe(afterComplete)
  })

  it("buffers a registerAgentRun call that arrives before bindStatusMessage and flushes it on flushPendingAgentRuns", async () => {
    const publishedContents: string[] = []
    const publish = vi.fn((target: StatusPublishTarget): Promise<void> => {
      publishedContents.push(target.content)
      return Promise.resolve()
    })
    const service = new AgentRunStatusService(publish)
    const workflowRunId = "wrun_race"
    const messageId = "msg-race"
    const hookToken = "agent:race-1"

    // Bot has NOT yet called registerWorkflowContext / bindStatusMessage.
    // The agent already started — registerAgentRun arrives first.
    void service.registerAgentRun({
      hookToken,
      workflowRunId,
      name: "Step 1 Planning (iter 1)",
    })
    await flushMicrotasks()
    // No publish yet — the entry is buffered.
    expect(publish).toHaveBeenCalledTimes(0)

    // Bot finishes its Linear round-trip and binds.
    registerWorkflowContext(workflowRunId, messageId)
    service.bindStatusMessage(messageId, "linear:thread-race")
    await service.flushPendingAgentRuns(workflowRunId)
    await flushMicrotasks()

    // Now the buffered entry is in the store and published.
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publishedContents.at(-1)).toContain("Step 1 Planning (iter 1)")
  })

  it("cancels a pending trailing flush when the agent run fails", async () => {
    const { service, hookToken, publishCount } = setupService()
    await flushMicrotasks()
    const baseline = publishCount()

    service.updateAgentRunText(hookToken, "At T0")
    vi.advanceTimersByTime(10_000)
    service.updateAgentRunText(hookToken, "At T10")
    await flushMicrotasks()
    expect(publishCount() - baseline).toBe(1)

    await service.failAgentRun(hookToken, "boom")
    const afterFail = publishCount()

    vi.advanceTimersByTime(25_000)
    await flushMicrotasks()
    expect(publishCount()).toBe(afterFail)
  })
})
