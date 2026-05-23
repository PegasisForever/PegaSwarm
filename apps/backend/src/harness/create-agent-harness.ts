import type { StartAgentRunRequest } from "@pegaswarm/contracts"
import type { AgentCredentials } from "../agent/agent-params.ts"
import type { AgentHarness } from "./agent-harness.ts"
import { CursorHarness } from "./cursor/cursor-harness.ts"
import { OpencodeHarness } from "./opencode/opencode-harness.ts"

export function createAgentHarness(
  request: StartAgentRunRequest,
  credentials: AgentCredentials,
): AgentHarness {
  if (request.harness === "cursor") {
    if (!credentials.CURSOR_API_KEY)
      throw new Error("CURSOR_API_KEY is required for cursor harness agent runs")
    return new CursorHarness({
      modelID: request.modelID,
      modelParams: request.modelParams,
    })
  }

  if (!credentials.OPENCODE_AUTH)
    throw new Error("OPENCODE_AUTH is required for opencode harness agent runs")

  return new OpencodeHarness({
    modelID: request.modelID,
    providerID: request.providerID,
    variant: request.variant,
  })
}
