import Docker from "dockerode"
import { hostname } from "node:os"
import { PassThrough } from "node:stream"
import { drinode } from "../config.ts"

export const docker = new Docker()

/** Docker named volume shared by all agent sandboxes for Yarn Berry package cache. */
export const YARN_CACHE_VOLUME = "pegaswarm_yarn_cache"
export const yarnCacheMountPath = (homeDir: string) => `${homeDir}/.yarn/cache`

/**
 * Docker named volume shared by all agent sandboxes for the pnpm content-
 * addressable store. Pnpm prefers to hardlink from the store into a
 * project's node_modules; hardlinks across filesystems aren't supported, so
 * when the store volume and the project directory end up on different
 * filesystems pnpm transparently falls back to copying. We still get the
 * network-avoidance win across runs.
 */
export const PNPM_STORE_VOLUME = "pegaswarm_pnpm_store"
export const pnpmStoreMountPath = (homeDir: string) => `${homeDir}/.pnpm-store`

const ensuredVolumes = new Map<string, Promise<void>>()

async function ensureNamedVolume(name: string): Promise<void> {
  const existing = ensuredVolumes.get(name)
  if (existing) return existing
  const ready = (async () => {
    try {
      await docker.getVolume(name).inspect()
    } catch (error) {
      if (!isVolumeNotFound(error)) throw error
      await docker.createVolume({ Name: name })
    }
  })()
  ensuredVolumes.set(name, ready)
  return ready
}

export function ensureYarnCacheVolume(): Promise<void> {
  return ensureNamedVolume(YARN_CACHE_VOLUME)
}

export function ensurePnpmStoreVolume(): Promise<void> {
  return ensureNamedVolume(PNPM_STORE_VOLUME)
}

/** Extra fields docker-modem adds in Modem.prototype.buildPayload. */
type DockerModemError = Error & {
  reason: string
  statusCode: number
  json: { message?: string }
}

function isDockerModemError(error: unknown): error is DockerModemError {
  return (
    error instanceof Error &&
    typeof (error as DockerModemError).statusCode === "number" &&
    typeof (error as DockerModemError).reason === "string"
  )
}

/** Volume.inspect maps HTTP 404 to reason "no such volume" (dockerode/lib/volume.js). */
function isVolumeNotFound(error: unknown): boolean {
  return (
    isDockerModemError(error) &&
    error.statusCode === 404 &&
    error.reason === "no such volume"
  )
}

export type DockerNetworkAddress = {
  name: string
  ipAddress: string
}

let cachedBackendNetworks: DockerNetworkAddress[] | null = null

export function dockerNetworksFromInspect(
  networks: Record<string, { IPAddress?: string } | undefined>,
): DockerNetworkAddress[] {
  return Object.entries(networks).flatMap(([name, net]) => {
    const ipAddress = net?.IPAddress
    return ipAddress ? [{ name, ipAddress }] : []
  })
}

/** Prefer a compose/custom network over the default bridge when multiple exist. */
export function pickPreferredNetworkAddress(
  networks: DockerNetworkAddress[],
): string {
  const nonBridge = networks.find((n) => n.name !== "bridge")
  if (nonBridge) return nonBridge.ipAddress

  const bridge = networks.find((n) => n.name === "bridge")
  if (bridge) return bridge.ipAddress

  throw new Error("No docker network with an IP address")
}

export async function getBackendDockerNetworks(): Promise<DockerNetworkAddress[]> {
  if (cachedBackendNetworks) return cachedBackendNetworks

  const id = hostname()
  const container = docker.getContainer(id)
  const info = await container.inspect()
  const networks = dockerNetworksFromInspect(info.NetworkSettings.Networks)

  if (networks.length === 0) {
    throw new Error(
      `Backend container "${id}" has no docker network IP. Backend must run inside a docker container on a network workers can reach.`,
    )
  }

  return (cachedBackendNetworks = networks)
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
