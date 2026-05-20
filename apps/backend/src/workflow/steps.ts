import { Message } from "chat"
import { z } from "zod"
import type { AgentCredentials } from "../agent/agent-params.ts"
import { runAgent } from "../agent/run-agent.ts"
import { projectGithubUrl } from "../config.ts"
import { createGitDaemonRepo } from "../git-daemon.ts"
import { fetchLinearTicket, type LinearTicket } from "../linear/fetch-ticket.ts"
import { buildPrdAgentPrompt } from "./prompts.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"

export const prdAgentResultSchema = z.object({
  prdPath: z.string(),
  commentMdShareUrl: z.string(),
})

export type PrdAgentResult = z.infer<typeof prdAgentResultSchema>

export function agentCredentialsFromEnv(): AgentCredentials {
  const opencodeAuth = process.env.OPENCODE_AUTH
  if (!opencodeAuth) throw new Error("OPENCODE_AUTH is required")
  return {
    ...(process.env.GITHUB_TOKEN
      ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN }
      : {}),
    OPENCODE_AUTH: opencodeAuth,
  }
}

export async function fetchLinearTicketStep(
  linearChannelId: string,
): Promise<LinearTicket> {
  "use step"
  return fetchLinearTicket(linearChannelId)
}

export async function createGitDaemonRepoStep(): Promise<string> {
  "use step"
  return createGitDaemonRepo(projectGithubUrl)
}

export async function createWorkflowStatusPostStep(
  linearThreadId: string,
  content: string,
): Promise<string> {
  "use step"
  const { bot } = await import("../linear/bot.ts")
  const sent = await bot.thread(linearThreadId).post(content)
  if (!sent.id) throw new Error("workflow status post returned no message id")
  return sent.id
}

export async function updateWorkflowStatusPostStep(
  linearThreadId: string,
  messageId: string,
  content: string,
): Promise<void> {
  "use step"
  const { bot } = await import("../linear/bot.ts")
  const thread = bot.thread(linearThreadId)
  const placeholder = new Message({
    id: messageId,
    threadId: linearThreadId,
    text: content,
    formatted: { type: "root", children: [{ type: "paragraph", children: [] }] },
    raw: {},
    author: {
      userId: "self",
      userName: "PegaSwarm",
      fullName: "PegaSwarm",
      isBot: true,
      isMe: true,
    },
    metadata: { dateSent: new Date(), edited: false },
    attachments: [],
  })
  await thread.createSentMessageFromMessage(placeholder).edit(content)
}

/** Questions, PRD authoring, comment-md share, and user approval — one durable agent run. */
export async function runPrdAgentStep(params: {
  repoId: string
  ticket: LinearTicket
  linearChannelId: string
}): Promise<{ agent: PrdAgentResult; branch: string }> {
  "use step"
  const credentials = agentCredentialsFromEnv()
  const { result, branch } = await runAgent(
    await DockerSandbox.create({ credentials }),
    {
      doubleCheck: false,
      repoId: params.repoId,
      prompt: buildPrdAgentPrompt(params.ticket),
      schema: prdAgentResultSchema,
      modelID: "gpt-5.4-mini",
      providerID: "openai",
      credentials,
      linearChannelId: params.linearChannelId,
    },
  )
  return { agent: result, branch }
}
