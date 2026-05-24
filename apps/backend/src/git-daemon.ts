import { gitDaemonMgmtAddress } from "./config.ts"

export type CreateGitDaemonRepoResult = {
  repoId: string
  headSha: string
}

export async function createGitDaemonRepo(
  githubUrl: string,
): Promise<CreateGitDaemonRepoResult> {
  const response = await fetch(`${gitDaemonMgmtAddress}/repos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ github_url: githubUrl }),
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(
      `git-daemon POST /repos failed (${response.status}): ${body}`,
    )
  }

  const { repo_id, head_sha } = (await response.json()) as {
    repo_id?: string
    head_sha?: string
  }
  if (!repo_id) throw new Error("git-daemon POST /repos missing repo_id")
  if (!head_sha) throw new Error("git-daemon POST /repos missing head_sha")
  return { repoId: repo_id, headSha: head_sha }
}
