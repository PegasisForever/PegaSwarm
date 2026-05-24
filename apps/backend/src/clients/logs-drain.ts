import { logsDrainUrl } from "../config.ts"

export async function appendLogLine(
  key: string,
  message: string,
): Promise<void> {
  const baseUrl = logsDrainUrl.replace(/\/$/, "")
  const response = await fetch(`${baseUrl}/api/logs/${key}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: message,
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/logs/${key} failed (${response.status}): ${text}`,
    )
  }
}
