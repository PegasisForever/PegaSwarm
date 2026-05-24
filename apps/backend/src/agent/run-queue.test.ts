import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../config.ts", () => ({
  maxConcurrentAgentRuns: 3,
}))

import {
  __resetForTest,
  acquireSlot,
  getPendingCount,
  getRunning,
  releaseSlot,
} from "./run-queue.ts"

afterEach(() => {
  __resetForTest()
})

// Yields control to the microtask queue a few times so any pending
// continuations (Promise.resolve chains) can run before we assert.
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe("run-queue", () => {
  it("runs up to N tasks in parallel without queueing", async () => {
    await acquireSlot()
    await acquireSlot()
    await acquireSlot()
    expect(getRunning()).toBe(3)
    expect(getPendingCount()).toBe(0)
  })

  it("queues the (N+1)th task until a slot is released", async () => {
    await acquireSlot()
    await acquireSlot()
    await acquireSlot()

    let waiterStarted = false
    const waiter = acquireSlot().then(() => {
      waiterStarted = true
    })

    await flushMicrotasks()
    expect(waiterStarted).toBe(false)
    expect(getPendingCount()).toBe(1)
    expect(getRunning()).toBe(3)

    releaseSlot()
    await waiter
    expect(waiterStarted).toBe(true)
    expect(getRunning()).toBe(3)
    expect(getPendingCount()).toBe(0)
  })

  it("wakes multiple waiters in FIFO order", async () => {
    await acquireSlot()
    await acquireSlot()
    await acquireSlot()

    const order: number[] = []
    const w1 = acquireSlot().then(() => {
      order.push(1)
    })
    const w2 = acquireSlot().then(() => {
      order.push(2)
    })
    const w3 = acquireSlot().then(() => {
      order.push(3)
    })

    await flushMicrotasks()
    expect(getPendingCount()).toBe(3)

    releaseSlot()
    await w1
    releaseSlot()
    await w2
    releaseSlot()
    await w3

    expect(order).toEqual([1, 2, 3])
  })

  it("releases the slot when a task throws so the queue does not deadlock", async () => {
    await acquireSlot()
    await acquireSlot()
    await acquireSlot()

    const failingTask = Promise.resolve().then(() => {
      try {
        throw new Error("boom")
      } finally {
        releaseSlot()
      }
    })

    await expect(failingTask).rejects.toThrow("boom")

    // A new acquirer should now succeed immediately because the slot was
    // released in the finally even though the body threw.
    let acquired = false
    await acquireSlot().then(() => {
      acquired = true
    })
    expect(acquired).toBe(true)
    expect(getRunning()).toBe(3)
  })

  it("throws if releaseSlot is called without a held slot", () => {
    expect(() => releaseSlot()).toThrow()
  })
})
