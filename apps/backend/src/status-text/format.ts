import type { AgentRunEntry } from "./types.ts"

export function formatDurationMinutes(startedAt: number, endAt: number): string {
  const minutes = Math.floor(Math.max(0, endAt - startedAt) / 60_000)
  return `[${minutes}m]`
}

export function formatAgentRunStatus(
  runs: AgentRunEntry[],
  now = Date.now(),
): string {
  const lines: string[] = []

  for (const run of runs) {
    const endAt =
      run.status === "running" ? now : (run.completedAt ?? run.startedAt)
    const duration = formatDurationMinutes(run.startedAt, endAt)

    if (run.status === "completed") {
      const suffix = run.statusSuffix ? ` ${run.statusSuffix}` : ""
      lines.push(`:white_check_mark: ${run.name}${suffix} ${duration}`)
      continue
    }

    if (run.status === "failed") {
      lines.push(`:x: ${run.name} ${duration}`)
      if (run.error) lines.push(`> *${run.error}*`)
      continue
    }

    lines.push(`:loading: ${run.name} ${duration}`)
    if (run.latestText) lines.push(`> *${run.latestText}*`)
  }

  return lines.join("\n")
}
