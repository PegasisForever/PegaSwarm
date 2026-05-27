import { linearClient } from "./client.ts"

/**
 * Move a Linear issue into the team's started-type ("In Progress") workflow
 * state. Called once when the `@pegaswarm` bot picks up the trigger comment
 * — there is intentionally no reverse transition. If the run completes, the
 * issue stays "In Progress" for the human to close manually; the workflow
 * doesn't claim authority over "Done" vs other terminal states.
 *
 * Best-effort: if Linear's API rejects the update (permissions, archived
 * issue, no started-type state defined for the team) we log and move on
 * rather than blocking the run from starting.
 */

const startedStateIdByTeam = new Map<string, string>()

async function resolveStartedStateId(teamId: string): Promise<string | null> {
  const cached = startedStateIdByTeam.get(teamId)
  if (cached) return cached
  const states = await linearClient.workflowStates({
    filter: {
      team: { id: { eq: teamId } },
      type: { eq: "started" },
    },
    first: 5,
  })
  const first = states.nodes[0]
  if (!first) return null
  startedStateIdByTeam.set(teamId, first.id)
  return first.id
}

export async function moveIssueToInProgress(params: {
  issueId: string
  teamId: string
}): Promise<void> {
  try {
    const stateId = await resolveStartedStateId(params.teamId)
    if (!stateId) {
      console.warn(
        `[linear] team ${params.teamId} has no started-type workflow state; skipping In Progress transition`,
      )
      return
    }
    await linearClient.updateIssue(params.issueId, { stateId })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.warn(
      `[linear] failed to move issue ${params.issueId} to In Progress: ${detail}`,
    )
  }
}
