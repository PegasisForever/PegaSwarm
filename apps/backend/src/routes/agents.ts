import {
  SetAgentRunStatusSuffixRequestSchema,
  SetAgentRunStatusSuffixResponseSchema,
  StartAgentRunRequestSchema,
  StartAgentRunResponseSchema,
  type StartAgentRunRequest,
} from "@pegaswarm/contracts"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { agentRunStatus } from "../status-text/singleton.ts"
import { agentCredentialsFromEnv } from "../agent/credentials.ts"
import { runAgent } from "../agent/run-agent.ts"
import {
  acquireSlot,
  getPendingCount,
  getRunning,
  releaseSlot,
} from "../agent/run-queue.ts"
import {
  lookupAgentRunCache,
  storeAgentRunCache,
} from "../agent/agent-run-cache.ts"
import { createAgentHarness } from "../harness/create-agent-harness.ts"
import { resumeWorkflowHook } from "../clients/workflows.ts"
import { maxConcurrentAgentRuns } from "../config.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"

function scheduleAgentRun(raw: unknown): void {
  const request = StartAgentRunRequestSchema.parse(raw)
  void (async () => {
    try {
      console.log("[agent] starting run", {
        hookToken: request.hookToken,
        name: request.name,
        initBranch: request.initBranch,
      })

      await agentRunStatus.registerAgentRun({
        hookToken: request.hookToken,
        workflowRunId: request.workflowRunId,
        name: request.name,
      })

      if (await tryResumeCachedAgentRun(request)) return

      const enqueuedAt = Date.now()
      const willQueue = getRunning() >= maxConcurrentAgentRuns
      if (willQueue) {
        console.log("[agent] queued", {
          depth: getPendingCount() + 1,
          running: getRunning(),
        })
      }
      await acquireSlot()
      if (willQueue) {
        console.log("[agent] dequeued", {
          waitedMs: Date.now() - enqueuedAt,
          running: getRunning(),
        })
      }
      try {
        await runAgentJob(request)
      } finally {
        releaseSlot()
      }
    } catch (err: unknown) {
      // runAgentJob already handles its own failures (fail status + resume hook)
      // before rethrowing, so we only log here to avoid double-resuming the hook.
      const message = err instanceof Error ? err.message : String(err)
      console.error("[agent] run terminated with error:", message)
    }
  })()
}

/**
 * Returns true if the cached output was successfully delivered (or we tried
 * and reported failure to the hook). Returns false to signal the caller
 * should run the agent normally — used both for cache-miss and for any
 * recoverable error during lookup so the cache can never wedge a run.
 */
async function tryResumeCachedAgentRun(
  request: StartAgentRunRequest,
): Promise<boolean> {
  let cached
  try {
    cached = await lookupAgentRunCache(request)
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    console.warn(
      "[agent] cache lookup failed, falling through to live run:",
      message,
    )
    return false
  }
  if (!cached) return false

  let parsed: unknown
  try {
    const schema = z.fromJSONSchema(request.resultSchema)
    parsed = schema.parse(cached.result)
  } catch (err: unknown) {
    // Cached value doesn't match the current result schema (e.g. schema
    // evolved after the entry was stored). Treat as a miss rather than
    // failing the workflow — the live run will produce a fresh entry.
    const message = err instanceof Error ? err.message : String(err)
    console.warn(
      "[agent] cached result rejected by schema, falling through:",
      { cacheKey: cached.cacheKey, message },
    )
    return false
  }

  console.log("[agent] cache hit", { cacheKey: cached.cacheKey })
  try {
    await agentRunStatus.completeAgentRun(request.hookToken)
    await resumeWorkflowHook({
      token: request.hookToken,
      data: { result: parsed, branch: cached.branch },
    })
    console.log("[agent] workflow hook resumed from cache")
    return true
  } catch (err: unknown) {
    // Status publish or hook resume failed after we committed to the cached
    // value. The workflow side is now hanging; surface the error so it can
    // retry rather than waiting on a hook that will never fire.
    const message = err instanceof Error ? err.message : String(err)
    console.error("[agent] cache replay failed:", message)
    await agentRunStatus
      .failAgentRun(request.hookToken, message)
      .catch((failErr: unknown) => {
        console.error("[agent] failAgentRun also failed:", failErr)
      })
    await resumeWorkflowHook({
      token: request.hookToken,
      data: { error: message },
    }).catch((hookErr: unknown) => {
      console.error("[agent] error-resume hook also failed:", hookErr)
    })
    return true
  }
}

async function runAgentJob(request: StartAgentRunRequest): Promise<void> {
  const schema = z.fromJSONSchema(request.resultSchema)
  const credentials = agentCredentialsFromEnv()

  try {
    console.log("[agent] creating sandbox")
    const sandbox = await DockerSandbox.create({ credentials })
    console.log("[agent] sandbox ready, running agent")

    const harness = createAgentHarness(request, credentials)

    const { result, branch } = await runAgent(
      sandbox,
      harness,
      {
        repoId: request.repoId,
        initBranch: request.initBranch,
        prompt: request.prompt,
        systemMessage: request.systemMessage,
        schema,
        doubleCheck: request.doubleCheck,
        credentials,
        linearChannelId: request.linearChannelId,
        onTextPart: (text) => {
          agentRunStatus.updateAgentRunText(request.hookToken, text)
        },
      },
      request.hookToken,
    )

    console.log("[agent] agent finished", { branch })

    const parsed = schema.parse(result)
    const cacheKey = await storeAgentRunCache(request, {
      result: parsed,
      branch,
    })
    await agentRunStatus.completeAgentRun(request.hookToken)
    console.log("[agent] result validated, resuming workflow hook", {
      hookToken: request.hookToken,
      branch,
      cacheKey,
    })
    await resumeWorkflowHook({
      token: request.hookToken,
      data: { result: parsed, branch },
    })
    console.log("[agent] workflow hook resumed")
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    console.error("[agent] run failed:", message, err)
    await agentRunStatus.failAgentRun(request.hookToken, message)
    console.log("[agent] resuming workflow hook with error", {
      hookToken: request.hookToken,
    })
    await resumeWorkflowHook({
      token: request.hookToken,
      data: {
        error: message,
      },
    })
    throw err
  }
}

export function registerAgentRoutes(app: FastifyInstance): void {
  app.post("/api/agents/runs", async (request, reply) => {
    scheduleAgentRun(request.body)
    return reply
      .status(202)
      .send(StartAgentRunResponseSchema.parse({ accepted: true }))
  })

  app.post("/api/agents/runs/status-suffix", async (request, reply) => {
    const body = SetAgentRunStatusSuffixRequestSchema.parse(request.body)
    const updated = await agentRunStatus.setCompletedRunStatusSuffix(
      body.hookToken,
      body.text,
    )
    if (!updated) {
      return reply.status(404).send({
        error: "Agent run not found or not completed",
      })
    }
    return reply.send(
      SetAgentRunStatusSuffixResponseSchema.parse({ updated: true }),
    )
  })
}
