import { describe, expect, it } from "vitest"
import type { StartAgentRunRequest } from "@pegaswarm/contracts"
import {
  computeAgentRunCacheKey,
  executionInputsFromRequest,
} from "./agent-run-cache.ts"

const baseRequest: StartAgentRunRequest = {
  hookToken: "hook-a",
  workflowRunId: "wrun_a",
  name: "Planning",
  harness: "cursor",
  repoId: "550e8400-e29b-41d4-a716-446655440000",
  initBranch: "main",
  prompt: "Write the PRD.",
  systemMessage: "You are a planning agent.",
  resultSchema: {
    type: "object",
    properties: {
      status: { type: "string" },
    },
    required: ["status"],
  },
  modelID: "composer-2.5",
  doubleCheck: false,
  linearChannelId: "linear:00000000-0000-0000-0000-000000000001",
  modelParams: { fast: "false" },
}

describe("computeAgentRunCacheKey", () => {
  it("ignores hook metadata when deriving execution inputs", () => {
    const executionInputs = executionInputsFromRequest(baseRequest)
    expect(executionInputs).not.toHaveProperty("hookToken")
    expect(executionInputs).not.toHaveProperty("workflowRunId")
    expect(executionInputs).not.toHaveProperty("name")
    expect(executionInputs.harness).toBe("cursor")
    expect(executionInputs.prompt).toBe("Write the PRD.")
  })

  it("produces the same key for identical execution inputs", () => {
    const inputs = {
      request: executionInputsFromRequest(baseRequest),
      agentImageHash: "sha256:abc",
      repoHeadSha: "deadbeef",
    }

    expect(computeAgentRunCacheKey(inputs)).toBe(
      computeAgentRunCacheKey({ ...inputs }),
    )
  })

  it("changes when orchestration metadata differs but execution inputs match", () => {
    const sharedInputs = {
      request: executionInputsFromRequest(baseRequest),
      agentImageHash: "sha256:abc",
      repoHeadSha: "deadbeef",
    }

    const otherRequest: StartAgentRunRequest = {
      ...baseRequest,
      hookToken: "hook-b",
      workflowRunId: "wrun_b",
      name: "Router",
    }

    expect(computeAgentRunCacheKey(sharedInputs)).toBe(
      computeAgentRunCacheKey({
        ...sharedInputs,
        request: executionInputsFromRequest(otherRequest),
      }),
    )
  })

  it("changes when docker image hash or repo head sha changes", () => {
    const baseInputs = {
      request: executionInputsFromRequest(baseRequest),
      agentImageHash: "sha256:abc",
      repoHeadSha: "deadbeef",
    }

    expect(
      computeAgentRunCacheKey({
        ...baseInputs,
        agentImageHash: "sha256:def",
      }),
    ).not.toBe(computeAgentRunCacheKey(baseInputs))

    expect(
      computeAgentRunCacheKey({
        ...baseInputs,
        repoHeadSha: "cafebabe",
      }),
    ).not.toBe(computeAgentRunCacheKey(baseInputs))
  })
})
