import { createBunServeHandler } from "trpc-bun-adapter"
import { port, host, isProduction } from "./config"
import { appRouter, type TRPCContext } from "./router"
import { handleFrontend } from "./frontend"
import { bot } from "./linear-bot"

async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname === "/api/linear/webhook") {
    return bot.webhooks.linear(request)
  }
  return handleFrontend(request)
}

const handler = createBunServeHandler(
  {
    endpoint: "/api/trpc",
    router: appRouter,
    createContext: (): TRPCContext => ({}),
  },
  {
    port,
    hostname: host,
    fetch: handleRequest,
  },
)

Bun.serve(handler)

console.log(`[backend] listening on http://${host}:${port} (${isProduction ? "prod" : "dev"})`)
