import { describe, expect, it } from "vitest"
import {
  registerWorkflowContext,
  resolveMessageId,
  resolveMessageIdForWorkflowRun,
} from "./workflow-context.ts"

describe("resolveMessageIdForWorkflowRun", () => {
  it("returns the registered message id for a workflow run", () => {
    registerWorkflowContext("run-1", "msg-1")
    expect(resolveMessageIdForWorkflowRun("run-1")).toBe("msg-1")
  })

  it("returns undefined for an unregistered run id", () => {
    expect(resolveMessageIdForWorkflowRun("missing-run")).toBeUndefined()
  })
})

describe("resolveMessageId", () => {
  it("resolves a token shaped agent:<runId>:<hookKey> to the registered message id", () => {
    registerWorkflowContext("run-with-hook", "msg-with-hook")
    expect(resolveMessageId("agent:run-with-hook:some-hook-key")).toBe(
      "msg-with-hook",
    )
  })

  it("resolves a token without a hookKey suffix (agent:<runId>)", () => {
    registerWorkflowContext("run-no-hook", "msg-no-hook")
    expect(resolveMessageId("agent:run-no-hook")).toBe("msg-no-hook")
  })

  it("returns undefined for an unregistered runId", () => {
    expect(resolveMessageId("agent:unregistered-run:hook")).toBeUndefined()
  })

  it("returns undefined for a token that does not start with agent:", () => {
    registerWorkflowContext("run-bad-prefix", "msg-bad-prefix")
    expect(resolveMessageId("run-bad-prefix")).toBeUndefined()
    expect(resolveMessageId("other:run-bad-prefix:hook")).toBeUndefined()
  })
})
