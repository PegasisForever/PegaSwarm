import {
  EditLinearThreadMessageRequestSchema,
  EditLinearThreadMessageResponseSchema,
  PostLinearThreadMessageRequestSchema,
  PostLinearThreadMessageResponseSchema,
} from "@pegaswarm/contracts"
import type { FastifyInstance } from "fastify"
import {
  editLinearThreadMessage,
  postLinearThreadMessage,
} from "../linear/thread-messages.ts"

export function registerLinearRoutes(app: FastifyInstance): void {
  app.post("/api/linear/threads/messages", async (request, reply) => {
    const { linearThreadId, content } =
      PostLinearThreadMessageRequestSchema.parse(request.body)
    const messageId = await postLinearThreadMessage(linearThreadId, content)
    return reply.send(
      PostLinearThreadMessageResponseSchema.parse({ messageId }),
    )
  })

  app.patch("/api/linear/threads/messages", async (request, reply) => {
    const { linearThreadId, messageId, content } =
      EditLinearThreadMessageRequestSchema.parse(request.body)
    await editLinearThreadMessage(linearThreadId, messageId, content)
    return reply.send(EditLinearThreadMessageResponseSchema.parse({ ok: true }))
  })
}
