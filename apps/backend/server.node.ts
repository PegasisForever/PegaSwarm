import Fastify from "fastify"
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from "@trpc/server/adapters/fastify"
import { NodeRequest, sendNodeResponse } from "srvx/node"
import { appRouter, type AppRouter, type TRPCContext } from "./src/router.ts"
import { bot } from "./src/linear/bot.ts"
import { startLinearMcpServer } from "./src/opencode/mcp-server.ts"

await startLinearMcpServer()

const app = Fastify({ logger: { level: "warn" } })

await app.register(fastifyTRPCPlugin, {
  prefix: "/api/trpc",
  trpcOptions: {
    router: appRouter,
    createContext: (): TRPCContext => ({}),
    onError({ path, error }) {
      app.log.error({ path, err: error }, "tRPC error")
    },
  },
} satisfies FastifyTRPCPluginOptions<AppRouter>)

await app.register(
  (linearApp) => {
    linearApp.route({
      method: "POST",
      url: "/webhook",
      preParsing: async (req, reply) => {
        reply.hijack()
        const webRequest = new NodeRequest({ req: req.raw, res: reply.raw })
        const webResponse = await bot.webhooks.linear(webRequest)
        await sendNodeResponse(reply.raw, webResponse)
      },
      handler: () => {},
    })
  },
  { prefix: "/api/linear" },
)

await app.ready()

// eslint-disable-next-line @typescript-eslint/unbound-method
export default app.routing
