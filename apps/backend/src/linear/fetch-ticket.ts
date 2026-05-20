import { linearClient } from "./client.ts"

export type LinearTicket = {
  issueId: string
  /** Human-readable issue key, e.g. WEB-01 */
  label: string
  title: string
  description: string
  url: string | undefined
}

function issueIdFromChannelId(channelId: string): string {
  if (!channelId.startsWith("linear:")) {
    throw new Error(`expected linear channel id, got ${channelId}`)
  }
  const issueId = channelId.slice("linear:".length)
  if (!issueId) throw new Error(`invalid linear channel id: ${channelId}`)
  return issueId
}

export async function fetchLinearTicket(
  linearChannelId: string,
): Promise<LinearTicket> {
  const issueId = issueIdFromChannelId(linearChannelId)
  const issue = await linearClient.issue(issueId)
  return {
    issueId,
    label: issue.identifier,
    title: issue.title,
    description: issue.description ?? "",
    url: issue.url,
  }
}
