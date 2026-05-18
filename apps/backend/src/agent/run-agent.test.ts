import { describe, it, expect } from "vitest"
import { z } from "zod"
import { runAgent } from "./run-agent"
import { DockerSandbox } from "../sandbox/docker-sandbox"

describe("runAgent (Docker)", () => {
  it(
    "runs a prompt inside a real container and returns structured output",
    async () => {
      const opencodeAuth = process.env.OPENCODE_AUTH
      if (!opencodeAuth) throw new Error("OPENCODE_AUTH env var is required")
      const githubToken = process.env.GITHUB_TOKEN
      if (!githubToken) throw new Error("GITHUB_TOKEN env var is required")

      const params = {
        doubleCheck: false,
        githubRepo: "octocat/Hello-World",
        prompt: "List the files in this repository.",
        schema: z.object({ files: z.array(z.string()) }),
        modelID: "gpt-5.4-mini",
        providerID: "openai",
        credentials: {
          GITHUB_TOKEN: githubToken,
          OPENCODE_AUTH: opencodeAuth,
        },
      }

      const result = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        params,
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
      const githubToken = process.env.GITHUB_TOKEN
      if (!githubToken) throw new Error("GITHUB_TOKEN env var is required")

      const params = {
        doubleCheck: false,
        githubRepo: "octocat/Hello-World",
        prompt: "what is the screen resolution on this machine?",
        schema: z.object({ width: z.number(), height: z.number() }),
        modelID: "gpt-5.4-mini",
        providerID: "openai",
        credentials: {
          GITHUB_TOKEN: githubToken,
          OPENCODE_AUTH: opencodeAuth,
        },
      }

      const result = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        params,
      )

      expect(result.width).toEqual(1920)
      expect(result.height).toEqual(1080)
    },
    60 * 1000,
  )

  it(
    "can access Jot MCP",
    async () => {
      const opencodeAuth = process.env.OPENCODE_AUTH
      if (!opencodeAuth) throw new Error("OPENCODE_AUTH env var is required")
      const githubToken = process.env.GITHUB_TOKEN
      if (!githubToken) throw new Error("GITHUB_TOKEN env var is required")

      const params = {
        doubleCheck: false,
        githubRepo: "octocat/Hello-World",
        prompt: "create a new note with content 'Hello, world!' and share it with edit permission",
        schema: z.object({ sharedUrl: z.string() }),
        modelID: "gpt-5.4-mini",
        providerID: "openai",
        credentials: {
          GITHUB_TOKEN: githubToken,
          OPENCODE_AUTH: opencodeAuth,
        },
      }

      const result = await runAgent(
        await DockerSandbox.create({ credentials: params.credentials }),
        params,
      )

      console.log(result)
    },
    60 * 1000,
  )
})
