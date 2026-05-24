import type { FastifyInstance } from "fastify"
import { afterAll, beforeAll, describe, it, expect } from "vitest"
import { z } from "zod"
import { runAgent } from "./run-agent.ts"
import { CursorHarness } from "../harness/cursor/cursor-harness.ts"
import { OpencodeHarness } from "../harness/opencode/opencode-harness.ts"
import { createGitDaemonRepo } from "../git-daemon.ts"
import { startLinearMcpServer } from "../opencode/mcp-server.ts"
import { DockerSandbox } from "../sandbox/docker-sandbox.ts"

function testHarness() {
  return new OpencodeHarness({
    modelID: "gpt-5.4-mini",
    providerID: "openai",
    variant: "none",
  })
}

function cursorTestHarness() {
  return new CursorHarness({
    modelID: "composer-2.5",
    modelParams: { fast: "false" },
  })
}

describe("runAgent (Docker)", () => {
  let repoId: string
  let linearMcpServer: FastifyInstance

  beforeAll(async () => {
    repoId = (await createGitDaemonRepo("octocat/Hello-World")).repoId
    linearMcpServer = await startLinearMcpServer()
  })

  afterAll(async () => {
    await linearMcpServer.close()
  })

  it(
    "runs a prompt inside a real container and returns structured output",
    async () => {
      const opencodeAuth = process.env.OPENCODE_AUTH
      if (!opencodeAuth) throw new Error("OPENCODE_AUTH env var is required")

      const params = {
        doubleCheck: false,
        repoId,
        prompt: "List the files in this repository.",
        schema: z.object({ files: z.array(z.string()) }),
        credentials: {
          OPENCODE_AUTH: opencodeAuth,
        },
      }

      const { result, branch } = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        testHarness(),
        params,
      )

      expect(branch).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      )
      expect(result.files).toEqual(["README"])
    },
    60 * 1000,
  )

  it(
    "has access to display environment",
    async () => {
      const opencodeAuth = process.env.OPENCODE_AUTH
      if (!opencodeAuth) throw new Error("OPENCODE_AUTH env var is required")

      const params = {
        doubleCheck: false,
        repoId,
        prompt: "what is the screen resolution on this machine?",
        schema: z.object({ width: z.number(), height: z.number() }),
        credentials: {
          OPENCODE_AUTH: opencodeAuth,
        },
      }

      const { result } = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        testHarness(),
        params,
      )

      expect(result.width).toEqual(1920)
      expect(result.height).toEqual(1080)
    },
    60 * 1000,
  )

  it(
    "lists MCP tool names available to the agent",
    async () => {
      const opencodeAuth = process.env.OPENCODE_AUTH
      if (!opencodeAuth) throw new Error("OPENCODE_AUTH env var is required")

      const params = {
        doubleCheck: false,
        repoId,
        prompt: "List every tool name you can call. Do not invoke any tools.",
        schema: z.object({ tools: z.array(z.string()) }),
        credentials: {
          OPENCODE_AUTH: opencodeAuth,
        },
        linearChannelId: "linear:00000000-0000-0000-0000-000000000001",
      }

      const { result } = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        testHarness(),
        params,
      )

      console.log("MCP tools:", [...result.tools].sort())
      expect(result.tools.length).toBeGreaterThan(0)
    },
    60 * 1000,
  )

  it(
    "can access Comment-md MCP",
    async () => {
      const opencodeAuth = process.env.OPENCODE_AUTH
      if (!opencodeAuth) throw new Error("OPENCODE_AUTH env var is required")

      const params = {
        doubleCheck: false,
        repoId,
        prompt:
          "Use the comment-md MCP tools to share a document with content 'Hello, world!'. Return the share URL.",
        schema: z.object({ sharedUrl: z.string() }),
        credentials: {
          OPENCODE_AUTH: opencodeAuth,
        },
      }

      const { result } = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        testHarness(),
        params,
      )

      console.log(result)
    },
    60 * 1000,
  )
})

describe("runAgent with CursorHarness (Docker)", () => {
  let repoId: string

  beforeAll(async () => {
    repoId = (await createGitDaemonRepo("octocat/Hello-World")).repoId
  })

  it(
    "runs a prompt with CursorHarness and returns structured output",
    async () => {
      const cursorApiKey = process.env.CURSOR_API_KEY
      if (!cursorApiKey)
        throw new Error("CURSOR_API_KEY env var is required")

      const credentials = {
        CURSOR_API_KEY: cursorApiKey,
      }

      const params = {
        doubleCheck: false,
        repoId,
        prompt: "List the files in this repository. do not include the .git directory.",
        schema: z.object({ files: z.array(z.string()) }),
        credentials,
      }

      const { result, branch } = await runAgent(
        await DockerSandbox.create({ credentials }),
        cursorTestHarness(),
        params,
      )

      expect(branch).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      )
      expect(result.files).toEqual(["README"])
    },
    60 * 1000,
  )

  it(
    "has access to display environment",
    async () => {
      const cursorApiKey = process.env.CURSOR_API_KEY
      if (!cursorApiKey)
        throw new Error("CURSOR_API_KEY env var is required")

      const credentials = {
        CURSOR_API_KEY: cursorApiKey,
      }

      const params = {
        doubleCheck: false,
        repoId,
        prompt: "what is the screen resolution on this machine?",
        schema: z.object({ width: z.number(), height: z.number() }),
        credentials,
      }

      const { result } = await runAgent(
        await DockerSandbox.create({ credentials }),
        cursorTestHarness(),
        params,
      )

      expect(result.width).toEqual(1920)
      expect(result.height).toEqual(1080)
    },
    60 * 1000,
  )

  it(
    "lists tool names available to the agent",
    async () => {
      const cursorApiKey = process.env.CURSOR_API_KEY
      if (!cursorApiKey)
        throw new Error("CURSOR_API_KEY env var is required")

      const credentials = {
        CURSOR_API_KEY: cursorApiKey,
      }

      const params = {
        doubleCheck: false,
        repoId,
        prompt: "List every tool name you can call. Do not invoke any tools.",
        schema: z.object({ tools: z.array(z.string()) }),
        credentials,
      }

      const { result } = await runAgent(
        await DockerSandbox.create({ credentials }),
        cursorTestHarness(),
        params,
      )

      console.log("Cursor tools:", [...result.tools].sort())
      expect(result.tools.length).toBeGreaterThan(0)
    },
    60 * 1000,
  )
})
