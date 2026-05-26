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
        "Wait for a user reply on one of the open question threads, with a bounded server-side timeout (~30s). " +
        "Pass `threadIds` to wait only on a specific subset of threads — useful when multiple sub-agents own different threads and each only cares about its own. " +
        "Omit `threadIds` (or pass an empty array) to wait on any open thread in this session. " +
        "Multiple `waitQuestionThread` calls per session may be in flight concurrently and overlap on the threads they cover; replies are dispatched in FIFO order — the longest-waiting compatible call wins. " +
        "**Returns a discriminated union — handle BOTH shapes:** " +
        "(a) `{ status: \"reply\", threadId, userResponse, unresolvedQuestions }` when a user reply arrives, OR " +
        "(b) `{ status: \"pending\", unresolvedQuestions }` when no reply arrived within the server's wait window. " +
        "**On `status: \"pending\"`, call this tool again IMMEDIATELY with the same `threadIds` and continue looping until you get `status: \"reply\"`.** " +
        "Replies that arrive between calls are queued server-side and dispatched to the next caller, so the retry is loss-free — humans take many minutes to reply and you may see multiple `pending` responses before the real reply. " +
        "`unresolvedQuestions` is scoped to the threads YOU were waiting on: when you passed an explicit `threadIds` filter, it counts only the filter entries still open; when you waited on any, it counts every still-open thread in the session. " +
        "Errors if `threadIds` contains a thread this session does not own. Already-resolved threads in the list are silently ignored; the call errors only when the resulting filter has no open threads to listen on.",
      inputSchema: {
        threadIds: z
          .array(z.string())
          .optional()
          .describe(
            "Optional list of thread IDs to wait on. Empty or omitted = wait on any open thread.",
          ),
      },
    },
    async ({ threadIds }, extra) => {
      const session = resolveSession(extra.requestInfo?.headers)
      console.log(
        `[MCP] waitQuestionThread session=${session.sessionId.slice(0, 8)} filter=${
          threadIds && threadIds.length > 0 ? JSON.stringify(threadIds) : "<any>"
        } (blocking)`,
      )
      const result = await session.waitQuestionThread(threadIds)
      if (result.status === "reply") {
        console.log(
          `[MCP] waitQuestionThread -> reply threadId=${result.threadId} response=${JSON.stringify(result.userResponse)} unresolved=${result.unresolvedQuestions}`,
        )
      } else {
        console.log(
          `[MCP] waitQuestionThread -> pending unresolved=${result.unresolvedQuestions}`,
        )
      }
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
