import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { getOrCreateSession } from "../linear/question-threads.ts"

/**
 * Plain HTTP routes that wrap the `QuestionThreadSession` machinery,
 * callable from any HTTP client — in particular, from the
 * `external-communications` Python CLI baked into the worker sandbox.
 * The cursor MCP transport's ~60s per-tool-call cap made long-blocking
 * calls like waitQuestionThread unreliable; running the wait outside the
 * cursor session lets us block as long as needed, and the agent simply
 * subprocess's the CLI and reads its stdout when the human replies.
 *
 * All four routes are POST with a JSON body. They share `sessionId` +
 * `linearChannelId` envelope fields — same semantics as the MCP headers.
 */
export function registerQuestionThreadRoutes(app: FastifyInstance): void {
  app.post("/api/question-threads/create", async (request, reply) => {
    const body = z
      .object({
        sessionId: z.string().min(1),
        linearChannelId: z.string().min(1),
        content: z.string().min(1),
      })
      .parse(request.body)
    const session = getOrCreateSession(body.sessionId, body.linearChannelId)
    const result = await session.createQuestionThread(body.content)
    console.log(
      `[HTTP] createQuestionThread session=${body.sessionId.slice(0, 8)} -> ${result.threadId}`,
    )
    return reply.send(result)
  })

  app.post("/api/question-threads/reply", async (request, reply) => {
    const body = z
      .object({
        sessionId: z.string().min(1),
        linearChannelId: z.string().min(1),
        threadId: z.string().min(1),
        content: z.string().min(1),
      })
      .parse(request.body)
    const session = getOrCreateSession(body.sessionId, body.linearChannelId)
    await session.replyQuestionThread(body.threadId, body.content)
    console.log(
      `[HTTP] replyQuestionThread session=${body.sessionId.slice(0, 8)} threadId=${body.threadId}`,
    )
    return reply.send({})
  })

  app.post("/api/question-threads/resolve", async (request, reply) => {
    const body = z
      .object({
        sessionId: z.string().min(1),
        linearChannelId: z.string().min(1),
        threadId: z.string().min(1),
        decisionSummary: z.string().min(1),
      })
      .parse(request.body)
    const session = getOrCreateSession(body.sessionId, body.linearChannelId)
    await session.resolveQuestionThread(body.threadId, body.decisionSummary)
    console.log(
      `[HTTP] resolveQuestionThread session=${body.sessionId.slice(0, 8)} threadId=${body.threadId}`,
    )
    return reply.send({})
  })

  app.post("/api/question-threads/wait", async (request, reply) => {
    const body = z
      .object({
        sessionId: z.string().min(1),
        linearChannelId: z.string().min(1),
        threadIds: z.array(z.string()).optional(),
        /**
         * Per-call long-poll window in ms. Defaults to 30000. Bounded
         * server-side so client connections don't hang indefinitely; the
         * caller is expected to re-call on `{status: "pending"}`.
         */
        maxWaitMs: z.number().int().positive().max(120_000).optional(),
      })
      .parse(request.body)
    const session = getOrCreateSession(body.sessionId, body.linearChannelId)
    console.log(
      `[HTTP] waitQuestionThread session=${body.sessionId.slice(0, 8)} filter=${
        body.threadIds && body.threadIds.length > 0
          ? JSON.stringify(body.threadIds)
          : "<any>"
      } (blocking)`,
    )
    const result = await session.waitQuestionThread(
      body.threadIds,
      body.maxWaitMs ?? 30_000,
    )
    if (result.status === "reply") {
      console.log(
        `[HTTP] waitQuestionThread -> reply threadId=${result.threadId} unresolved=${result.unresolvedQuestions}`,
      )
    } else {
      console.log(
        `[HTTP] waitQuestionThread -> pending unresolved=${result.unresolvedQuestions}`,
      )
    }
    return reply.send(result)
  })
}
