import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { pollPr } from "../github/pr-state.ts"

/**
 * Plain HTTP route that drives the per-PR debounce state machine. Same
 * pattern as the question-thread routes: the worker-side
 * `external-communications` CLI shells out to this endpoint and forwards
 * the result to the agent. State (committed + pending snapshots per PR)
 * lives in the backend process — survives sandbox restarts so PR
 * activity that arrived between PR-agent invocations is captured rather
 * than swallowed by a fresh-baseline.
 */
export function registerPrStateRoutes(app: FastifyInstance): void {
  app.post("/api/pr-state/poll", async (request, reply) => {
    const body = z
      .object({
        prUrl: z
          .string()
          .url()
          .refine((u) => /github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(u), {
            message: "must be a github.com PR URL of the form https://github.com/<owner>/<repo>/pull/<n>",
          }),
      })
      .parse(request.body)
    const result = await pollPr(body.prUrl)
    if (result.status === "change") {
      console.log(
        `[HTTP] pollPr ${body.prUrl} -> change (${Object.keys(result.changes).join(", ")})`,
      )
    } else {
      console.log(`[HTTP] pollPr ${body.prUrl} -> ${result.status}`)
    }
    return reply.send(result)
  })
}
