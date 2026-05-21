const workflowRunMessageIds = new Map<string, string>()

export function registerWorkflowContext(
  workflowRunId: string,
  messageId: string,
): void {
  workflowRunMessageIds.set(workflowRunId, messageId)
}

export function resolveMessageId(hookToken: string): string | undefined {
  const prefix = "agent:"
  if (!hookToken.startsWith(prefix)) return undefined
  const workflowRunId = hookToken.slice(prefix.length)
  return workflowRunMessageIds.get(workflowRunId)
}
