import Fastify from "fastify"
import { registerWorkflowRoutes } from "./src/routes/index.ts"

const app = Fastify({ logger: { level: "warn" } })

registerWorkflowRoutes(app)

await app.ready()

// eslint-disable-next-line @typescript-eslint/unbound-method
export default app.routing
