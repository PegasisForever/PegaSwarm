import {
  SetAgentRunStatusSuffixRequestSchema,
  SetAgentRunStatusSuffixResponseSchema,
  StartAgentRunRequestSchema,
  StartAgentRunResponseSchema,
  type StartAgentRunRequest,
} from "@pegaswarm/contracts"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { agentRunStatus } from "../status-text/service.ts"
import { agentCredentialsFromEnv } from "../agent/credentials.ts"
import { runAgent } from "../agent/run-agent.ts"
import { OpencodeHarness } from "../harness/opencode/opencode-harness.ts"
import { resumeWorkflowHook } from "../clients/workflows.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"

function scheduleAgentRun(raw: unknown): void {
  const request = StartAgentRunRequestSchema.parse(raw)
  void runAgentJob(request).catch(async (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    await agentRunStatus.failAgentRun(request.hookToken, message)
    await resumeWorkflowHook({
      token: request.hookToken,
      data: { error: message },
    })
  })
}

async function runAgentJob(request: StartAgentRunRequest): Promise<void> {
  const schema = z.fromJSONSchema(request.resultSchema)
  const credentials = agentCredentialsFromEnv()
  const hookPrefix = request.hookToken.includes(":")
    ? request.hookToken.slice(0, request.hookToken.indexOf(":") + 8)
    : `${request.hookToken.slice(0, 8)}…`

  try {
    console.log("[agent] starting run", {
      hookToken: hookPrefix,
      name: request.name,
      initBranch: request.initBranch,
    })

    await agentRunStatus.registerAgentRun({
      hookToken: request.hookToken,
      name: request.name,
    })

    console.log("[agent] creating sandbox")
    const sandbox = await DockerSandbox.create({ credentials })
    console.log("[agent] sandbox ready, running agent")

    const harness = new OpencodeHarness({
      modelID: request.modelID,
      providerID: request.providerID,
      variant: request.variant,
    })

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
          void agentRunStatus
            .updateAgentRunText(request.hookToken, text)
            .catch((err: unknown) => {
              console.error("[agent] failed to publish status text update:", err)
            })
        },
      },
    )

    console.log("[agent] agent finished", { branch })

    const parsed = schema.parse(result)
    await agentRunStatus.completeAgentRun(request.hookToken)
    console.log("[agent] result validated, resuming workflow hook", {
      hookToken: hookPrefix,
      branch,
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
      hookToken: hookPrefix,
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
