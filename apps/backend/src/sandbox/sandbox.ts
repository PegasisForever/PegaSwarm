export abstract class Sandbox {
  abstract readonly homeDir: string

  abstract getIp(): Promise<string>

  abstract writeFile(path: string, content: string, cwd: string): Promise<void>

  abstract cloneGithubRepo(githubRepo: string, cwd: string): Promise<string>

  abstract startOpencodeServer(cwd: string): Promise<void>

  abstract dispose(): Promise<void>
}
