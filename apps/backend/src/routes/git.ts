import { CreateGitDaemonRepoResponseSchema } from "@pegaswarm/contracts"
import type { FastifyInstance } from "fastify"
import { projectGithubUrl } from "../config.ts"
import { createGitDaemonRepo } from "../git-daemon.ts"

export function registerGitRoutes(app: FastifyInstance): void {
  app.post("/api/git/repos", async (_request, reply) => {
    const repoId = await createGitDaemonRepo(projectGithubUrl)
    return reply.send(CreateGitDaemonRepoResponseSchema.parse({ repoId }))
  })
}
