import type { FastifyInstance } from "fastify"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { lookupSessionByToken, type QuestionThreadSession } from "../linear/question-threads"

const transports = new Map<string, StreamableHTTPServerTransport>()

function extractBearer(headers: Record<string, string | string[] | undefined> | undefined): string | null {
  const raw = headers?.["authorization"] ?? headers?.["Authorization"]
  const value = Array.isArray(raw) ? raw[0] : raw
  if (!value) return null
  const match = /^Bearer\s+(.+)$/i.exec(value)
  return match?.[1] ?? null
}

function resolveSession(headers: Record<string, string | string[] | undefined> | undefined): QuestionThreadSession {
  const token = extractBearer(headers)
  if (!token) throw new Error("missing Authorization: Bearer <token> header")
  const session = lookupSessionByToken(token)
  if (!session) throw new Error("unknown or expired session token")
  return session
}

function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "pegaswarm-linear", version: "0.1.0" })

  server.registerTool(
    "createQuestionThread",
    {
      description: "Create a new question thread on the linked Linear channel. Returns the thread ID to use with the other tools.",
      inputSchema: { content: z.string() },
    },
    async ({ content }, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(`[MCP] createQuestionThread token=${session.token.slice(0, 8)} content=${JSON.stringify(content)}`)
      const result = await session.createQuestionThread(content)
      console.log(`[MCP] createQuestionThread -> ${result.threadId}`)
      return { content: [{ type: "text", text: JSON.stringify(result) }] }
    },
  )

  server.registerTool(
    "replyQuestionThread",
    {
      description: "Reply to an existing question thread.",
      inputSchema: { threadId: z.string(), content: z.string() },
    },
    async ({ threadId, content }, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(`[MCP] replyQuestionThread token=${session.token.slice(0, 8)} threadId=${threadId} content=${JSON.stringify(content)}`)
      await session.replyQuestionThread(threadId, content)
      return { content: [{ type: "text", text: "{}" }] }
    },
  )

  server.registerTool(
    "resolveQuestionThread",
    {
      description: "Post the decision summary as a final reply and mark the Linear thread resolved.",
      inputSchema: { threadId: z.string(), decisionSummary: z.string() },
    },
    async ({ threadId, decisionSummary }, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(`[MCP] resolveQuestionThread token=${session.token.slice(0, 8)} threadId=${threadId} summary=${JSON.stringify(decisionSummary)}`)
      await session.resolveQuestionThread(threadId, decisionSummary)
      return { content: [{ type: "text", text: "{}" }] }
    },
  )

  server.registerTool(
    "waitQuestionThread",
    {
      description: "Block until a user replies in one of the open question threads. Errors if no threads are open.",
      inputSchema: {},
    },
    async (_args, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(`[MCP] waitQuestionThread token=${session.token.slice(0, 8)} (blocking)`)
      const result = await session.waitQuestionThread()
      console.log(`[MCP] waitQuestionThread -> threadId=${result.threadId} response=${JSON.stringify(result.userResponse)} unresolved=${result.unresolvedQuestions}`)
      return { content: [{ type: "text", text: JSON.stringify(result) }] }
    },
  )

  return server
}

export function registerMcpRoutes(app: FastifyInstance): void {
  app.post("/api/mcp", async (req, reply) => {
    const sessionId = req.headers["mcp-session-id"]
    const sessionIdStr = Array.isArray(sessionId) ? sessionId[0] : sessionId

    let transport = sessionIdStr ? transports.get(sessionIdStr) : undefined

    if (!transport) {
      if (!isInitializeRequest(req.body)) {
        reply.code(400).send({
          jsonrpc: "2.0",
          error: { code: -32000, message: "Bad Request: no valid session ID" },
          id: null,
        })
        return
      }
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          if (transport) transports.set(id, transport)
        },
      })
      transport.onclose = () => {
        const id = transport?.sessionId
        if (id) transports.delete(id)
      }
      const server = buildMcpServer()
      await server.connect(transport)
    }

    reply.hijack()
    await transport.handleRequest(req.raw, reply.raw, req.body)
  })

  app.get("/api/mcp", (_req, reply) => {
    reply.code(405).header("Allow", "POST").send("Method Not Allowed")
  })
}
