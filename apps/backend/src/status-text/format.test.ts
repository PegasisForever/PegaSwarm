import { describe, expect, it } from "vitest"
import {
  formatAgentRunStatus,
  formatDurationMinutes,
} from "./format.ts"
import type { AgentRunEntry } from "./types.ts"

function entry(
  overrides: Partial<AgentRunEntry> & Pick<AgentRunEntry, "name" | "status">,
): AgentRunEntry {
  return {
    hookToken: "agent:test",
    startedAt: 0,
    ...overrides,
  }
}

describe("formatDurationMinutes", () => {
  it("floors elapsed time to whole minutes", () => {
    expect(formatDurationMinutes(0, 59_999)).toBe("[0m]")
    expect(formatDurationMinutes(0, 60_000)).toBe("[1m]")
    expect(formatDurationMinutes(0, 10 * 60_000)).toBe("[10m]")
  })
})

describe("formatAgentRunStatus", () => {
  const now = 10 * 60_000

  it("formats completed, running, and failed runs", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        status: "completed",
        startedAt: 0,
        completedAt: 10 * 60_000,
      }),
      entry({
        name: "Design UI",
        status: "completed",
        startedAt: 0,
        completedAt: 5 * 60_000,
      }),
      entry({
        name: "Create Tasks",
        status: "running",
        startedAt: 3 * 60_000,
        latestText: "Drafting task list",
      }),
      entry({
        name: "Review",
        status: "running",
        startedAt: 7 * 60_000,
        latestText: "Checking requirements",
      }),
    ]

    expect(formatAgentRunStatus(runs, now)).toBe(
      [
        ":white_check_mark: Write PRD [10m]",
        ":white_check_mark: Design UI [5m]",
        ":loading: Create Tasks [7m]\n> *Drafting task list*",
        ":loading: Review [3m]\n> *Checking requirements*",
      ].join("\n\n"),
    )
  })

  it("shows failed runs with error quote lines", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        status: "failed",
        startedAt: 0,
        completedAt: 2 * 60_000,
        error: "Sandbox failed to start",
      }),
    ]

    expect(formatAgentRunStatus(runs, now)).toBe(
      ":x: Write PRD [2m]\n> *Sandbox failed to start*",
    )
  })

  it("includes status suffix on completed runs", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        status: "completed",
        startedAt: 0,
        completedAt: 6 * 60_000,
        statusSuffix: "https://example.com/prd",
      }),
    ]

    expect(formatAgentRunStatus(runs, now)).toBe(
      ":white_check_mark: Write PRD https://example.com/prd [6m]",
    )
  })

  it("omits quote lines for completed runs and empty running text", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        status: "completed",
        startedAt: 0,
        completedAt: 60_000,
        latestText: "should not appear",
      }),
      entry({
        name: "Create Tasks",
        status: "running",
        startedAt: 0,
      }),
    ]

    expect(formatAgentRunStatus(runs, 60_000)).toBe(
      ":white_check_mark: Write PRD [1m]\n\n:loading: Create Tasks [1m]",
    )
  })

  it("separates entries with a blank line so a > quote does not lazily continue into the next entry", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Consistency Reviewer",
        status: "running",
        startedAt: 0,
        latestText: "Inspecting prd.md",
      }),
      entry({
        name: "UI Reviewer",
        status: "running",
        startedAt: 0,
        latestText: "Loading Storybook",
      }),
    ]

    const out = formatAgentRunStatus(runs, 60_000)
    expect(out).toBe(
      ":loading: Consistency Reviewer [1m]\n> *Inspecting prd.md*\n\n:loading: UI Reviewer [1m]\n> *Loading Storybook*",
    )
    // Lazy-continuation guard: the second entry's ":loading:" line must be
    // preceded by a blank line; otherwise CommonMark folds it into the
    // previous blockquote paragraph.
    expect(out).toContain("*\n\n:loading: UI Reviewer")
  })
})
