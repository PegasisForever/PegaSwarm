import type { AgentRunEntry } from "./types.ts"

export function formatDurationMinutes(startedAt: number, endAt: number): string {
  const minutes = Math.floor(Math.max(0, endAt - startedAt) / 60_000)
  return `[${minutes}m]`
}

export function formatAgentRunStatus(
  runs: AgentRunEntry[],
  now = Date.now(),
): string {
  const entries: string[] = []

  for (const run of runs) {
    const endAt =
      run.status === "running" ? now : (run.completedAt ?? run.startedAt)
    const duration = formatDurationMinutes(run.startedAt, endAt)

    if (run.status === "completed") {
      const suffix = run.statusSuffix ? ` ${run.statusSuffix}` : ""
      entries.push(`:white_check_mark: ${run.name}${suffix} ${duration}`)
      continue
    }

    if (run.status === "failed") {
      const head = `:x: ${run.name} ${duration}`
      entries.push(run.error ? `${head}\n> *${run.error}*` : head)
      continue
    }

    const head = `:loading: ${run.name} ${duration}`
    entries.push(run.latestText ? `${head}\n> *${run.latestText}*` : head)
  }

  // Separate entries with a blank line so each becomes its own markdown
  // paragraph; otherwise a `> *text*` quote on one entry lazily continues
  // into the next entry's header line under CommonMark's blockquote rule.
  return entries.join("\n\n")
}
