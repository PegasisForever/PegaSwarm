import { linearClient } from "./client.ts"

function issueIdFromChannelId(channelId: string): string {
  if (!channelId.startsWith("linear:")) {
    throw new Error(`expected linear channel id, got ${channelId}`)
  }
  const issueId = channelId.slice("linear:".length)
  if (!issueId) throw new Error(`invalid linear channel id: ${channelId}`)
  return issueId
}

export interface LinearIssueContext {
  /** Issue UUID. */
  issueId: string
  /** Human-readable identifier, e.g. `DEV-75`. */
  ticketLabel: string
  /** Branch name suggested by Linear, e.g. `pega/dev-75-feat-...`. */
  branchName: string
  /** Team UUID owning the issue. Needed to resolve the team's started-type state. */
  teamId: string
}

export async function fetchLinearIssueContext(
  linearChannelId: string,
): Promise<LinearIssueContext> {
  const issueId = issueIdFromChannelId(linearChannelId)
  const issue = await linearClient.issue(issueId)
  const team = await issue.team
  if (!team) throw new Error(`issue ${issueId} has no team`)
  return {
    issueId,
    ticketLabel: issue.identifier,
    branchName: issue.branchName,
    teamId: team.id,
  }
}

/** Back-compat thin wrapper used where only the label is needed. */
export async function fetchLinearTicketLabel(
  linearChannelId: string,
): Promise<string> {
  const ctx = await fetchLinearIssueContext(linearChannelId)
  return ctx.ticketLabel
}
