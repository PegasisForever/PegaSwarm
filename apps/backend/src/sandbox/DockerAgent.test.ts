import { describe, it, expect } from "bun:test"
import { z } from "zod"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dockerAgent } from "./DockerAgent"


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
        withDesktop: false,
        githubRepo: "octocat/Hello-World",
        prompt: "List the files in this repository.",
        schema: z.object({ files: z.array(z.string()) }),
        modelID: "gpt-5.4-mini",
        providerID: "openai",
        credentials: {
          GITHUB_TOKEN: githubToken,
          OPENCODE_AUTH: opencodeAuth,
        },
      })

      expect(result.files).toEqual(["README"])
    },
    { timeout: 60 * 1000 },
  )
})
