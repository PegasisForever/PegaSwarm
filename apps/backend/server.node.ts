import Fastify from "fastify"
import { fastifyTRPCPlugin, type FastifyTRPCPluginOptions } from "@trpc/server/adapters/fastify"
import { NodeRequest, sendNodeResponse } from "srvx/node"
import { appRouter, type AppRouter, type TRPCContext } from "./src/router.ts"
import { registerAgentRoutes } from "./src/routes/agents.ts"
import { registerGitRoutes } from "./src/routes/git.ts"
import { registerLinearRoutes } from "./src/routes/linear.ts"
import { registerPrStateRoutes } from "./src/routes/pr-state.ts"
import { registerQuestionThreadRoutes } from "./src/routes/question-threads.ts"
import { registerTriageRoutes } from "./src/routes/triage.ts"
import { bot } from "./src/linear/bot.ts"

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

registerAgentRoutes(app)
registerGitRoutes(app)
registerLinearRoutes(app)
registerPrStateRoutes(app)
registerQuestionThreadRoutes(app)
registerTriageRoutes(app)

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
