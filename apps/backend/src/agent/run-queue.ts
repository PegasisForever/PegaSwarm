import { maxConcurrentAgentRuns } from "../config.ts"

let running = 0
const pending: Array<() => void> = []

export function acquireSlot(): Promise<void> {
  if (running < maxConcurrentAgentRuns) {
    running++
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    pending.push(() => {
      running++
      resolve()
    })
  })
}

export function releaseSlot(): void {
  if (running <= 0) {
    throw new Error("releaseSlot called when no slot was held")
  }
  running--
  const next = pending.shift()
  if (next) next()
}

export function getRunning(): number {
  return running
}

export function getPendingCount(): number {
  return pending.length
}

// Test-only helper. Resets the module-level state so each test starts fresh.
export function __resetForTest(): void {
  running = 0
  pending.length = 0
}
