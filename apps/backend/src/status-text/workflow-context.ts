const workflowRunMessageIds = new Map<string, string>()

export function registerWorkflowContext(
  workflowRunId: string,
  messageId: string,
): void {
  workflowRunMessageIds.set(workflowRunId, messageId)
}

export function resolveMessageIdForWorkflowRun(
  workflowRunId: string,
): string | undefined {
  return workflowRunMessageIds.get(workflowRunId)
}

export function resolveMessageId(hookToken: string): string | undefined {
  const prefix = "agent:"
  if (!hookToken.startsWith(prefix)) return undefined
  const rest = hookToken.slice(prefix.length)
  const colonIdx = rest.indexOf(":")
  const workflowRunId = colonIdx === -1 ? rest : rest.slice(0, colonIdx)
  return workflowRunMessageIds.get(workflowRunId)
}
