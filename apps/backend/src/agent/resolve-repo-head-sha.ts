import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { gitDaemonAddress } from "../config.ts"

const execFileAsync = promisify(execFile)

export async function resolveRepoHeadSha(
  repoId: string,
  branch?: string,
): Promise<string> {
  const url = `${gitDaemonAddress}/${repoId}.git`
  const ref = branch ? `refs/heads/${branch}` : "HEAD"
  const { stdout } = await execFileAsync("git", ["ls-remote", url, ref], {
    timeout: 30_000,
  })

  const line = stdout.trim().split("\n").find(Boolean)
  if (!line) {
    throw new Error(
      `Failed to resolve ${ref} for repo ${repoId} at ${url}`,
    )
  }

  const sha = line.split("\t")[0]?.trim()
  if (!sha) {
    throw new Error(
      `Unexpected ls-remote output for ${ref} on repo ${repoId}: ${line}`,
    )
  }

  return sha
}
