export type SandboxExecResult = {
  stdout: string
  stderr: string
  exitCode: number
}

export abstract class Sandbox {
  abstract readonly homeDir: string

  abstract getIp(): Promise<string>

  abstract getId(): Promise<string>

  abstract writeFile(path: string, content: string, cwd: string): Promise<void>

  abstract configureGitIdentity(email: string, name: string): Promise<void>

  abstract cloneRepo(
    cloneUrl: string,
    cwd: string,
    branch?: string,
  ): Promise<string>

  abstract createBranch(repoDir: string, branchName: string): Promise<void>

  abstract exec(cmd: string[], cwd: string): Promise<SandboxExecResult>

  abstract shellCommand(): Promise<string>

  abstract dispose(): Promise<void>
}
