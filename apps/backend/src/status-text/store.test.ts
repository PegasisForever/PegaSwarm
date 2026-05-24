import { describe, expect, it } from "vitest"
import { StatusTextStore } from "./store.ts"

describe("StatusTextStore", () => {
  it("returns publish targets without performing I/O", () => {
    const store = new StatusTextStore()
    store.bindMessage("msg-1", "thread-1")

    const target = store.addRun("msg-1", {
      hookToken: "agent-run-1",
      name: "Write PRD",
      startedAt: 0,
      status: "running",
    }, 60_000)

    expect(target).toEqual({
      messageId: "msg-1",
      linearThreadId: "thread-1",
      content:
        ":loading: [Write PRD](http://localhost:12000/logs/agent-run-1) [1m]",
    })
  })

  it("tracks running agents for elapsed republish", () => {
    const store = new StatusTextStore()
    store.bindMessage("msg-1", "thread-1")
    store.addRun("msg-1", {
      hookToken: "agent-run-1",
      name: "Write PRD",
      startedAt: 0,
      status: "running",
    })

    expect(store.messageIdsWithRunningAgents()).toEqual(["msg-1"])
    expect(store.hasRunningAgents()).toBe(true)

    store.completeRun("agent-run-1")

    expect(store.messageIdsWithRunningAgents()).toEqual([])
    expect(store.hasRunningAgents()).toBe(false)
  })

  it("keeps the last three running texts as a blockquote under the entry", () => {
    const store = new StatusTextStore()
    store.bindMessage("msg-1", "thread-1")
    store.addRun(
      "msg-1",
      {
        hookToken: "agent-run-1",
        name: "Write PRD",
        startedAt: 0,
        status: "running",
      },
      0,
    )

    store.updateRunningText("agent-run-1", "first", 0)
    store.updateRunningText("agent-run-1", "second", 0)
    store.updateRunningText("agent-run-1", "third", 0)
    const updated = store.updateRunningText("agent-run-1", "fourth", 30_000)

    expect(updated?.content).toBe(
      [
        ":loading: [Write PRD](http://localhost:12000/logs/agent-run-1) [0m]",
        "",
        "> second",
        "> third",
        "> fourth",
      ].join("\n"),
    )

    expect(store.hasRunningText("agent-run-1")).toBe(true)
    expect(store.hasRunningText("agent-missing")).toBe(false)

    const failed = store.failRun("agent-run-1", "boom", 120_000)
    expect(failed?.content).toBe(
      ":x: [Write PRD](http://localhost:12000/logs/agent-run-1) [2m]\n\n> boom",
    )
  })

  it("sets status suffix only for completed runs", () => {
    const store = new StatusTextStore()
    store.bindMessage("msg-1", "thread-1")
    store.addRun("msg-1", {
      hookToken: "agent-run-1",
      name: "Write PRD",
      startedAt: 0,
      status: "running",
    })

    expect(store.setCompletedStatusSuffix("agent-run-1", "done")).toBeNull()

    store.completeRun("agent-run-1", 6 * 60_000)
    const updated = store.setCompletedStatusSuffix(
      "agent-run-1",
      "https://example.com/prd",
      6 * 60_000,
    )

    expect(updated?.content).toBe(
      ":white_check_mark: [Write PRD](http://localhost:12000/logs/agent-run-1) https://example.com/prd [6m]",
    )
  })
})
