import { describe, it, expect } from "vitest"
import { z } from "zod"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dockerAgent } from "./docker-agent"


describe("dockerAgent", () => {
  it(
    "runs a prompt inside a real container and returns structured output",
    async () => {
      const opencodeAuth = await readFile(
        `${homedir()}/.local/share/opencode/auth.json`,
        "utf8",
      )
      const githubToken = process.env.GITHUB_TOKEN
      if (!githubToken) throw new Error("GITHUB_TOKEN env var is required")

      const result = await dockerAgent({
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
        linearChannelId: "linear:test-channel",
      })

      expect(result.files).toEqual(["README"])
    },
    60 * 1000,
  )

  it(
    "has access to display environment",
    async () => {
      const opencodeAuth = await readFile(
        `${homedir()}/.local/share/opencode/auth.json`,
        "utf8",
      )
      const githubToken = process.env.GITHUB_TOKEN
      if (!githubToken) throw new Error("GITHUB_TOKEN env var is required")

      const result = await dockerAgent({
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
        linearChannelId: "linear:test-channel",
      })

      expect(result.width).toEqual(1920)
      expect(result.height).toEqual(1080)
    },
    60 * 1000,
  )
})
