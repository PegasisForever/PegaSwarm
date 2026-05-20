import type { FastifyInstance } from "fastify"
import { start, resumeHook } from "workflow/api"
import {
  ResumeHookRequestSchema,
  StartTicketPrdWorkflowRequestSchema,
} from "@pegaswarm/contracts"
import { ticketPrdWorkflow } from "../workflow/workflow.ts"

export function registerWorkflowRoutes(app: FastifyInstance): void {
  app.post("/api/workflows/ticket-prd", async (request, reply) => {
    const body = StartTicketPrdWorkflowRequestSchema.parse(request.body)
    const run = await start(ticketPrdWorkflow, [body])
    return reply.send({ runId: run.runId })
  })

  app.post("/api/hooks/resume", async (request, reply) => {
    const { token, data } = ResumeHookRequestSchema.parse(request.body)
    await resumeHook(token, data)
    return reply.send({ resumed: true as const })
  })
}
