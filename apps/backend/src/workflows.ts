export async function echoWorkflow(text: string): Promise<{ echoed: string; finishedAt: string }> {
  "use workflow"
  const upper = await transform(text)
  await sleep("2s")
  return { echoed: upper, finishedAt: new Date().toISOString() }
}

async function transform(text: string): Promise<string> {
  "use step"
  await Promise.resolve()
  return text.toUpperCase()
}

async function sleep(duration: string): Promise<void> {
  "use step"
  const ms = parseDuration(duration)
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function parseDuration(duration: string): number {
  const match = /^(\d+)(ms|s|m|h)$/.exec(duration)
  if (!match) throw new Error(`Invalid duration: ${duration}`)
  const [, value, unit] = match
  const n = Number(value)
  switch (unit) {
    case "ms": return n
    case "s": return n * 1000
    case "m": return n * 60_000
    case "h": return n * 3_600_000
    default: throw new Error(`Invalid duration unit: ${unit}`)
  }
}
