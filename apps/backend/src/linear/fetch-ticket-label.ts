import { linearClient } from "./client.ts"

function issueIdFromChannelId(channelId: string): string {
  if (!channelId.startsWith("linear:")) {
    throw new Error(`expected linear channel id, got ${channelId}`)
  }
  const issueId = channelId.slice("linear:".length)
  if (!issueId) throw new Error(`invalid linear channel id: ${channelId}`)
  return issueId
}

export async function fetchLinearTicketLabel(
  linearChannelId: string,
): Promise<string> {
  const issueId = issueIdFromChannelId(linearChannelId)
  const issue = await linearClient.issue(issueId)
  return issue.identifier
}
