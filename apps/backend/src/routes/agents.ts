import {
  StartAgentRunRequestSchema,
  StartAgentRunResponseSchema,
  type StartAgentRunRequest,
} from "@pegaswarm/contracts"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { agentCredentialsFromEnv } from "../agent/credentials.ts"
import { runAgent } from "../agent/run-agent.ts"
import { resumeWorkflowHook } from "../clients/workflows.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"

function scheduleAgentRun(raw: unknown): void {
  const request = StartAgentRunRequestSchema.parse(raw)
  void runAgentJob(request).catch((err: unknown) => {
    void resumeWorkflowHook({
      token: request.hookToken,
      data: {
        error: err instanceof Error ? err.message : String(err),
      },
    })
  })
}

async function runAgentJob(request: StartAgentRunRequest): Promise<void> {
  const schema = z.fromJSONSchema(request.resultSchema)
  const credentials = agentCredentialsFromEnv()

  try {
    const { result, branch } = await runAgent(
      await DockerSandbox.create({ credentials }),
      {
        repoId: request.repoId,
        initBranch: request.initBranch,
        prompt: request.prompt,
        schema,
        modelID: request.modelID,
        providerID: request.providerID,
        doubleCheck: request.doubleCheck,
        credentials,
        linearChannelId: request.linearChannelId,
      },
    )

    const parsed = schema.parse(result)
    await resumeWorkflowHook({
      token: request.hookToken,
      data: { result: parsed, branch },
    })
  } catch (err: unknown) {
    await resumeWorkflowHook({
      token: request.hookToken,
      data: {
        error: err instanceof Error ? err.message : String(err),
      },
    })
    throw err
  }
}

export function registerAgentRoutes(app: FastifyInstance): void {
  app.post("/api/agents/runs", async (request, reply) => {
    scheduleAgentRun(request.body)
    return reply.status(202).send(StartAgentRunResponseSchema.parse({ accepted: true }))
  })
}
