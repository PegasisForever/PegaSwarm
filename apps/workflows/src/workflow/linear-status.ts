export type WorkflowStatusSnapshot = {
  completedTasks: Record<string, string>
  inProgressTasks: Record<string, string>
}

export function formatWorkflowStatus(snapshot: WorkflowStatusSnapshot): string {
  const lines: string[] = []

  for (const text of Object.values(snapshot.completedTasks)) {
    lines.push(`:white_check_mark: ${text}`)
  }
  for (const text of Object.values(snapshot.inProgressTasks)) {
    lines.push(`:loading: ${text}`)
  }

  return `${lines.join("\n") || "◦ Starting…"}`
}
