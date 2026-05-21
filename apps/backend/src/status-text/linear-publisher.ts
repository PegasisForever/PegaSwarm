import { editLinearThreadMessage } from "../linear/thread-messages.ts"
import type { StatusPublishTarget, StatusPublisher } from "./types.ts"

export function createLinearStatusPublisher(): StatusPublisher {
  const publishChains = new Map<string, Promise<void>>()

  return async (target: StatusPublishTarget): Promise<void> => {
    const previous = publishChains.get(target.messageId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        await editLinearThreadMessage(
          target.linearThreadId,
          target.messageId,
          target.content,
        )
      })
    publishChains.set(target.messageId, next)
    await next
  }
}
