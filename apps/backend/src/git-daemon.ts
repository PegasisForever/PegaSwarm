import { gitDaemonMgmtAddress } from "./config.ts"

export async function createGitDaemonRepo(githubUrl: string): Promise<string> {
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

  const { repo_id } = (await response.json()) as { repo_id: string }
  if (!repo_id) throw new Error("git-daemon POST /repos missing repo_id")
  return repo_id
}
