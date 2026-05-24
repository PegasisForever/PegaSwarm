import type { AgentRunEntry } from "./types.ts"

export function formatDurationMinutes(startedAt: number, endAt: number): string {
  const minutes = Math.floor(Math.max(0, endAt - startedAt) / 60_000)
  return `[${minutes}m]`
}

/**
 * Escape harness-supplied text before embedding it in a markdown blockquote.
 *
 * Harness output occasionally contains characters that would break the
 * surrounding markdown: backslashes (escape next char), asterisks /
 * underscores (italic / bold), backticks (inline code), brackets (link
 * syntax), and newlines (escape the blockquote into the following entry).
 * We escape the markdown formatting chars and squash newlines to spaces;
 * the result is safe to drop inside `> ...` without risking layout drift.
 */
export function escapeForQuoteBlock(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/([*_`[\]<>~#])/g, "\\$1")
    .replace(/\r\n|\r|\n/g, " ")
    .trim()
}

export type FormatAgentRunStatusOptions = {
  /** Wall-clock time used for elapsed-duration computation. */
  now?: number
  /**
   * Public-facing logs-drain origin (e.g., `http://localhost:12000`). When
   * set, the run name is rendered as a markdown link to
   * `<base>/logs/<hookToken>`. When omitted, the name is plain text — that
   * branch keeps tests free of an env dependency.
   */
  logsDrainPublicUrl?: string
}

function renderName(
  run: AgentRunEntry,
  logsDrainPublicUrl: string | undefined,
): string {
  if (!logsDrainPublicUrl) return run.name
  const base = logsDrainPublicUrl.replace(/\/$/, "")
  return `[${run.name}](${base}/logs/${run.hookToken})`
}

function renderQuoteBlock(lines: string[]): string {
  return lines.map((line) => `> ${escapeForQuoteBlock(line)}`).join("\n")
}

/**
 * Render the per-message status text shown in the Linear thread.
 *
 * Layout rules (must stay in sync with the published thread renderer):
 *   - Finished-to-finished and finished-to-running entries are stacked on
 *     consecutive lines — no blank separator.
 *   - An entry that carries a blockquote (running with `latestTexts`, or
 *     failed with `error`) is preceded by AND followed by a blank line so
 *     CommonMark's lazy-blockquote continuation doesn't pull the next
 *     entry's header into the quote.
 */
export function formatAgentRunStatus(
  runs: AgentRunEntry[],
  opts: FormatAgentRunStatusOptions = {},
): string {
  const { now = Date.now(), logsDrainPublicUrl } = opts
  const chunks: string[] = []
  let prevEndedWithQuote = false

  for (const run of runs) {
    const endAt =
      run.status === "running" ? now : (run.completedAt ?? run.startedAt)
    const duration = formatDurationMinutes(run.startedAt, endAt)
    const name = renderName(run, logsDrainPublicUrl)

    let header: string
    let quoteLines: string[] = []

    if (run.status === "completed") {
      const suffix = run.statusSuffix ? ` ${run.statusSuffix}` : ""
      header = `:white_check_mark: ${name}${suffix} ${duration}`
    } else if (run.status === "failed") {
      header = `:x: ${name} ${duration}`
      if (run.error) quoteLines = [run.error]
    } else {
      header = `:loading: ${name} ${duration}`
      if (run.latestTexts && run.latestTexts.length > 0) {
        quoteLines = run.latestTexts
      }
    }

    if (chunks.length > 0) {
      // Blank line needed only when the previous entry ended with a quote
      // (we need a blank line AFTER the quote). The entry-to-entry default
      // is a single newline.
      chunks.push(prevEndedWithQuote ? "\n\n" : "\n")
    }
    chunks.push(header)
    if (quoteLines.length > 0) {
      chunks.push("\n\n")
      chunks.push(renderQuoteBlock(quoteLines))
      prevEndedWithQuote = true
    } else {
      prevEndedWithQuote = false
    }
  }

  return chunks.join("")
}
