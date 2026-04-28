import { createBunServeHandler } from "trpc-bun-adapter"
import { port, host, isProduction } from "./config"
import { appRouter, type TRPCContext } from "./router"
import { handleFrontend } from "./frontend"

const handler = createBunServeHandler(
  {
    endpoint: "/api/trpc",
    router: appRouter,
    createContext: (): TRPCContext => ({}),
  },
  {
    port,
    hostname: host,
    fetch: handleFrontend,
  },
)

Bun.serve(handler)

console.log(`[backend] listening on http://${host}:${port} (${isProduction ? "prod" : "dev"})`)
