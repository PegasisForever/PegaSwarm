import {
  MarkTriageDoneRequestSchema,
  MarkTriageDoneResponseSchema,
} from "@pegaswarm/contracts"
import type { FastifyInstance } from "fastify"
import { linearAdapter } from "../linear/client.ts"

/**
 * Triage-specific callbacks the workflow side hits after the Triage agent
 * returns. The workflow can't manipulate Linear reactions directly because
 * `LINEAR_API_KEY` is intentionally not in the worker sandbox; this endpoint
 * is the trusted side of the boundary that owns reaction writes.
 */
export function registerTriageRoutes(app: FastifyInstance): void {
  // Swap the trigger reaction 👀 → ✅ once the triage agent returns DONE.
  // Idempotent on `addReaction` / `removeReaction` semantics — calling
  // twice produces the same end state. We do best-effort: on adapter
  // error we log and 200 anyway, since blocking the workflow's terminal
  // step on a Linear hiccup would force a re-trigger for cosmetic reasons.
  app.post("/api/triage/mark-done", async (request, reply) => {
    const { triggerThreadId, triggerMessageId } =
      MarkTriageDoneRequestSchema.parse(request.body)

    try {
      await linearAdapter.removeReaction(triggerThreadId, triggerMessageId, "👀")
    } catch (err) {
      console.warn(
        "[triage] removeReaction(👀) failed; continuing",
        triggerThreadId,
        triggerMessageId,
        err,
      )
    }

    try {
      await linearAdapter.addReaction(triggerThreadId, triggerMessageId, "✅")
    } catch (err) {
      console.warn(
        "[triage] addReaction(✅) failed; continuing",
        triggerThreadId,
        triggerMessageId,
        err,
      )
    }

    return reply.send(MarkTriageDoneResponseSchema.parse({ ok: true }))
  })
}
