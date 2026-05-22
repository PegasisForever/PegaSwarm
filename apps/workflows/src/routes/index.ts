import type { FastifyInstance } from "fastify"
import { start, resumeHook } from "workflow/api"
import {
  ResumeHookRequestSchema,
  StartPegaSwarmWorkflowRequestSchema,
} from "@pegaswarm/contracts"
import { pegaSwarmWorkflow } from "../workflow/workflows.ts"

export function registerWorkflowRoutes(app: FastifyInstance): void {
  app.post("/api/workflows/pegaswarm", async (request, reply) => {
    const body = StartPegaSwarmWorkflowRequestSchema.parse(request.body)
    const run = await start(pegaSwarmWorkflow, [body])
    return reply.send({ runId: run.runId })
  })

  app.post("/api/hooks/resume", async (request, reply) => {
    const { token, data } = ResumeHookRequestSchema.parse(request.body)
    await resumeHook(token, data)
    return reply.send({ resumed: true as const })
  })
}
