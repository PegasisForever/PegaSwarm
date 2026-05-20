import {
  EditLinearThreadMessageRequestSchema,
  EditLinearThreadMessageResponseSchema,
  PostLinearThreadMessageRequestSchema,
  PostLinearThreadMessageResponseSchema,
} from "@pegaswarm/contracts"
import { backendUrl } from "../config.ts"

async function backendFetch(
  path: string,
  init: RequestInit,
): Promise<Response> {
  return fetch(`${backendUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init.headers,
    },
  })
}

export async function postLinearThreadMessage(
  linearThreadId: string,
  content: string,
): Promise<string> {
  const body = PostLinearThreadMessageRequestSchema.parse({
    linearThreadId,
    content,
  })
  const response = await backendFetch("/api/linear/threads/messages", {
    method: "POST",
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `POST /api/linear/threads/messages failed (${response.status}): ${text}`,
    )
  }
  const { messageId } = PostLinearThreadMessageResponseSchema.parse(
    await response.json(),
  )
  return messageId
}

export async function editLinearThreadMessage(
  linearThreadId: string,
  messageId: string,
  content: string,
): Promise<void> {
  const body = EditLinearThreadMessageRequestSchema.parse({
    linearThreadId,
    messageId,
    content,
  })
  const response = await backendFetch("/api/linear/threads/messages", {
    method: "PATCH",
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(
      `PATCH /api/linear/threads/messages failed (${response.status}): ${text}`,
    )
  }
  EditLinearThreadMessageResponseSchema.parse(await response.json())
}
