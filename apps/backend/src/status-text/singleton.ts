import { createLinearStatusPublisher } from "./linear-publisher.ts"
import { AgentRunStatusService } from "./service.ts"

/**
 * Process-wide singleton wired to the real Linear publisher. Pulls config at
 * import time (LINEAR_API_KEY, etc.) so it's kept out of `service.ts` to
 * keep that file importable from unit tests without env.
 */
export const agentRunStatus = new AgentRunStatusService(
  createLinearStatusPublisher(),
)
