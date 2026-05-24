/**
 * Common context fields passed to every per-agent runner.
 *
 * The workflow file is responsible for maintaining and updating these values
 * (branch chaining, hook key counter, iteration counters) and passes a fresh
 * snapshot into each call.
 */

export type AgentRunContext = {
  repoId: string
  ticketLabel: string
  /** Branch the agent should fork from. `undefined` = harness picks default. */
  initBranch: string | undefined
  /**
   * Linear channel id. Set ONLY for agents allowed to interact with Linear
   * (PRD agent for context reads; Router and PR agent for posting questions).
   * `undefined` locks down all Linear MCP tools for the agentRun.
   */
  linearChannelId: string | undefined
  /** Deterministic, unique-per-spawn key used to mint the hook token. */
  hookKey: string
  /** Global sequence number for the agent's execution log file. */
  logSeq: number
}
