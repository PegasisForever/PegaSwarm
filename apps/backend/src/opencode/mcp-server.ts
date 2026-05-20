import type { FastifyInstance } from "fastify"
import Fastify from "fastify"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import {
  getOrCreateSession,
  type QuestionThreadSession,
} from "../linear/question-threads.ts"
import {
  MCP_LINEAR_CHANNEL_ID_HEADER,
  MCP_SESSION_ID_HEADER,
} from "./mcp-headers.ts"
import { MCP_PORT } from "../config.ts"

const transports = new Map<string, StreamableHTTPServerTransport>()

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | null {
  const raw = headers?.[name.toLowerCase()] ?? headers?.[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  return value ?? null
}

function resolveSession(
  headers: Record<string, string | string[] | undefined> | undefined,
): QuestionThreadSession {
  const sessionId = headerValue(headers, MCP_SESSION_ID_HEADER)
  if (!sessionId) throw new Error(`missing ${MCP_SESSION_ID_HEADER} header`)

  const linearChannelId = headerValue(headers, MCP_LINEAR_CHANNEL_ID_HEADER)
  if (!linearChannelId)
    throw new Error(`missing ${MCP_LINEAR_CHANNEL_ID_HEADER} header`)

  return getOrCreateSession(sessionId, linearChannelId)
}

function buildMcpServer(): McpServer {
  const server = new McpServer({ name: "ask-question", version: "0.1.0" })

  server.registerTool(
    "createQuestionThread",
    {
      description:
        "Create a new question thread to ask the user a question. To ask multiple questions, call this tool multiple times. **IMPORTANT**: use this tool instead of the `question` tool. Returns the thread ID to use with the other tools.",
      inputSchema: { content: z.string() },
    },
    async ({ content }, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(
        `[MCP] createQuestionThread session=${session.sessionId.slice(0, 8)} content=${JSON.stringify(content)}`,
      )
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
      console.log(
        `[MCP] replyQuestionThread session=${session.sessionId.slice(0, 8)} threadId=${threadId} content=${JSON.stringify(content)}`,
      )
      await session.replyQuestionThread(threadId, content)
      return { content: [{ type: "text", text: "{}" }] }
    },
  )

  server.registerTool(
    "resolveQuestionThread",
    {
      description:
        "Post the decision summary as a final reply and mark the Linear thread resolved.",
      inputSchema: { threadId: z.string(), decisionSummary: z.string() },
    },
    async ({ threadId, decisionSummary }, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(
        `[MCP] resolveQuestionThread session=${session.sessionId.slice(0, 8)} threadId=${threadId} summary=${JSON.stringify(decisionSummary)}`,
      )
      await session.resolveQuestionThread(threadId, decisionSummary)
      return { content: [{ type: "text", text: "{}" }] }
    },
  )

  server.registerTool(
    "waitQuestionThread",
    {
      description:
        "Block until a user replies in one of the open question threads. Errors if no threads are open.",
      inputSchema: {},
    },
    async (_args, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(
        `[MCP] waitQuestionThread session=${session.sessionId.slice(0, 8)} (blocking)`,
      )
      const result = await session.waitQuestionThread()
      console.log(
        `[MCP] waitQuestionThread -> threadId=${result.threadId} response=${JSON.stringify(result.userResponse)} unresolved=${result.unresolvedQuestions}`,
      )
      return { content: [{ type: "text", text: JSON.stringify(result) }] }
    },
  )

  return server
}

function registerMcpRoutes(app: FastifyInstance): void {
  app.post("/mcp", async (req, reply) => {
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

  app.get("/mcp", (_req, reply) => {
    reply.code(405).header("Allow", "POST").send("Method Not Allowed")
  })
}

export async function startLinearMcpServer(): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: "warn" } })
  registerMcpRoutes(app)
  await app.listen({ port: MCP_PORT, host: "0.0.0.0" })
  console.log(`Linear MCP server listening on port ${MCP_PORT}`)
  return app
}
