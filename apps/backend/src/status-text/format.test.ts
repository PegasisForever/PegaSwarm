import { describe, expect, it } from "vitest"
import {
  escapeForQuoteBlock,
  formatAgentRunStatus,
  formatDurationMinutes,
} from "./format.ts"
import type { AgentRunEntry } from "./types.ts"

function entry(
  overrides: Partial<AgentRunEntry> & Pick<AgentRunEntry, "name" | "status">,
): AgentRunEntry {
  return {
    hookToken: "agent-test",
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

describe("escapeForQuoteBlock", () => {
  it("escapes markdown formatting characters", () => {
    expect(escapeForQuoteBlock("text *with* italic")).toBe(
      "text \\*with\\* italic",
    )
    expect(escapeForQuoteBlock("`code` and _under_")).toBe(
      "\\`code\\` and \\_under\\_",
    )
    expect(escapeForQuoteBlock("[link](url)")).toBe("\\[link\\](url)")
  })

  it("squashes embedded newlines to spaces", () => {
    expect(escapeForQuoteBlock("line one\nline two")).toBe("line one line two")
    expect(escapeForQuoteBlock("crlf\r\ntext")).toBe("crlf text")
  })

  it("escapes the backslash first so escapes aren't double-applied", () => {
    expect(escapeForQuoteBlock("a\\b*c")).toBe("a\\\\b\\*c")
  })
})

describe("formatAgentRunStatus", () => {
  const now = 10 * 60_000

  it("stacks finished entries without blank separators", () => {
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
    ]

    expect(formatAgentRunStatus(runs, { now })).toBe(
      ":white_check_mark: Write PRD [10m]\n:white_check_mark: Design UI [5m]",
    )
  })

  it("keeps blank lines around the quote block but not between adjacent headers", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        hookToken: "h-prd",
        status: "completed",
        startedAt: 0,
        completedAt: 10 * 60_000,
      }),
      entry({
        name: "Design UI",
        hookToken: "h-ui",
        status: "completed",
        startedAt: 0,
        completedAt: 5 * 60_000,
      }),
      entry({
        name: "Create Tasks",
        hookToken: "h-tasks",
        status: "running",
        startedAt: 3 * 60_000,
        latestTexts: ["one", "two", "three"],
      }),
    ]

    // Finished-finished: single newline. Finished-running: single newline.
    // Running-with-quote: blank line BEFORE the quote, inside the entry.
    expect(formatAgentRunStatus(runs, { now })).toBe(
      [
        ":white_check_mark: Write PRD [10m]",
        ":white_check_mark: Design UI [5m]",
        ":loading: Create Tasks [7m]",
        "",
        "> one",
        "> two",
        "> three",
      ].join("\n"),
    )
  })

  it("inserts a blank line after a quote block before the next entry's header", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Consistency Reviewer",
        status: "running",
        startedAt: 0,
        latestTexts: ["Inspecting prd.md"],
      }),
      entry({
        name: "UI Reviewer",
        status: "running",
        startedAt: 0,
        latestTexts: ["Loading Storybook"],
      }),
    ]

    const out = formatAgentRunStatus(runs, { now: 60_000 })
    expect(out).toBe(
      [
        ":loading: Consistency Reviewer [1m]",
        "",
        "> Inspecting prd.md",
        "",
        ":loading: UI Reviewer [1m]",
        "",
        "> Loading Storybook",
      ].join("\n"),
    )
    // Lazy-continuation guard: a quote line must be followed by a blank line
    // before the next entry's `:loading:` header, otherwise CommonMark folds
    // it into the previous blockquote paragraph.
    expect(out).toContain("> Inspecting prd.md\n\n:loading: UI Reviewer")
  })

  it("links the run name to logs-drain when a public URL is provided", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        hookToken: "abc123",
        status: "completed",
        startedAt: 0,
        completedAt: 60_000,
      }),
    ]

    expect(
      formatAgentRunStatus(runs, {
        now: 60_000,
        logsDrainPublicUrl: "http://localhost:12000",
      }),
    ).toBe(
      ":white_check_mark: [Write PRD](http://localhost:12000/logs/abc123) [1m]",
    )
  })

  it("strips a trailing slash from the logs-drain public URL", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "X",
        hookToken: "h-1",
        status: "completed",
        completedAt: 0,
      }),
    ]
    expect(
      formatAgentRunStatus(runs, {
        logsDrainPublicUrl: "http://localhost:12000/",
        now: 0,
      }),
    ).toContain("(http://localhost:12000/logs/h-1)")
  })

  it("renders the latest harness lines in arrival order, escaping each", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Task",
        status: "running",
        latestTexts: [
          "[tool_call] read file.tsx",
          "[thinking] Considering *bold* options",
          "[assistant] Working on it",
        ],
      }),
    ]
    expect(formatAgentRunStatus(runs, { now: 60_000 })).toBe(
      [
        ":loading: Task [1m]",
        "",
        "> \\[tool\\_call\\] read file.tsx",
        "> \\[thinking\\] Considering \\*bold\\* options",
        "> \\[assistant\\] Working on it",
      ].join("\n"),
    )
  })

  it("shows failed runs with the error in a blockquote", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        status: "failed",
        startedAt: 0,
        completedAt: 2 * 60_000,
        error: "Sandbox failed to start",
      }),
    ]

    expect(formatAgentRunStatus(runs, { now })).toBe(
      ":x: Write PRD [2m]\n\n> Sandbox failed to start",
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

    expect(formatAgentRunStatus(runs, { now })).toBe(
      ":white_check_mark: Write PRD https://example.com/prd [6m]",
    )
  })

  it("omits the quote block for running entries with no latestTexts", () => {
    const runs: AgentRunEntry[] = [
      entry({
        name: "Write PRD",
        status: "completed",
        startedAt: 0,
        completedAt: 60_000,
      }),
      entry({
        name: "Create Tasks",
        status: "running",
        startedAt: 0,
      }),
    ]

    expect(formatAgentRunStatus(runs, { now: 60_000 })).toBe(
      ":white_check_mark: Write PRD [1m]\n:loading: Create Tasks [1m]",
    )
  })
})
