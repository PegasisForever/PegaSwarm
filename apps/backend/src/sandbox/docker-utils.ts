import Docker from "dockerode"
import { hostname } from "node:os"
import { PassThrough } from "node:stream"
import { drinode } from "../config"

export const docker = new Docker()

let cachedBackendIp: string | null = null

export async function getBackendDockerIp(): Promise<string> {
  if (cachedBackendIp) return cachedBackendIp

  const id = hostname()
  const container = docker.getContainer(id)
  const info = await container.inspect()
  const networks = info.NetworkSettings.Networks
  const bridge = networks["bridge"]?.IPAddress
  if (bridge) return (cachedBackendIp = bridge)

  for (const net of Object.values(networks)) {
    if (net?.IPAddress) return (cachedBackendIp = net.IPAddress)
  }

  throw new Error(
    `Backend container "${id}" has no bridge IP. Backend must run inside a docker container on the bridge network for workers to reach it.`,
  )
}

const STAT_IMAGE = "busybox"

export type DriNode = { path: string; gid: number }

export async function detectDriNode(): Promise<DriNode | null> {
  try {
    await followProgress(await docker.pull(STAT_IMAGE))
    const gid = await statDeviceGid(drinode, STAT_IMAGE)
    console.log(`[sandbox] DRI available: ${drinode} (gid ${gid})`)
    return { path: drinode, gid }
  } catch {
    console.log(`[sandbox] DRI not available: ${drinode} not found`)
    return null
  }
}

export function followProgress(stream: NodeJS.ReadableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    docker.modem.followProgress(stream, (error: Error | null) => {
      if (error) { reject(error); return }
      resolve()
    })
  })
}

function parseGid(statOutput: string): number {
  const match = statOutput.match(/Gid:\s+\(\s*(\d+)\s*\//)
  if (!match?.[1]) throw new Error(`Failed to parse GID from stat output:\n${statOutput}`)
  const gid = Number.parseInt(match[1], 10)
  if (Number.isNaN(gid)) throw new Error(`Parsed invalid GID: ${match[1]}`)
  return gid
}

export async function statDeviceGid(path: string, statImage: string): Promise<number> {
  const output = new PassThrough()
  output.setEncoding("utf8")

  let statOutput = ""
  output.on("data", (chunk: string) => { statOutput += chunk })

  await new Promise<void>((resolve, reject) => {
    docker.run(
      statImage,
      ["stat", path],
      output,
      { Tty: true, HostConfig: { AutoRemove: true, Privileged: true } },
      {},
      (error: Error | null) => {
        if (error) { reject(error); return }
        resolve()
      },
    )
  })

  return parseGid(statOutput)
}

export interface ExecResult {
  stdout: string
  stderr: string
  exitCode: number
}
