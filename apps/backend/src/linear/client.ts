import { createLinearAdapter } from "@chat-adapter/linear"
import { linearApiKey, linearWebhookSecret } from "../config.ts"

const linearAdapter = createLinearAdapter({
  apiKey: linearApiKey,
  webhookSecret: linearWebhookSecret,
})

export const linearClient = linearAdapter.client
export type LinearClient = typeof linearClient
export { linearAdapter }
