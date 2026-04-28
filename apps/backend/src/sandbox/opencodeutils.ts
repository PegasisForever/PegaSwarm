import { createOpencodeClient } from "@opencode-ai/sdk"
import { z } from "zod"

const MAX_RETRIES = 5

function extractJson(text: string): string {
  const match = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  return match?.[1]?.trim() ?? text.trim()
}

export async function runOpencodePrompt<T>(
  baseUrl: string,
  prompt: string,
  modelID: string,
  providerID: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const client = createOpencodeClient({ baseUrl })

  const { data: session, error: sessionError } = await client.session.create()
  if (!session)
    throw new Error(`Failed to create session: ${JSON.stringify(sessionError)}`)

  const jsonSchema = JSON.stringify(z.toJSONSchema(schema), null, 2)
  const initialPrompt = `${prompt}\n\nRespond with JSON matching this schema:\n\`\`\`json\n${jsonSchema}\n\`\`\``

  let lastParseError: string | null = null

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const messageText =
      attempt === 0
        ? initialPrompt
        : `Your previous response could not be parsed. Error: ${lastParseError}\n\nPlease respond with valid JSON matching the schema.`

    const { data: result, error: promptError } = await client.session.prompt({
      path: { id: session.id },
      body: {
        model: { providerID, modelID },
        parts: [{ type: "text", text: messageText }],
      },
    })
    if (!result)
      throw new Error(`Failed to send prompt: ${JSON.stringify(promptError)}`)

    const rawText = result.parts
      .filter((p) => p.type === "text")
      .map((p) => p.text)
      .join("")

    try {
      const parsed = schema.safeParse(JSON.parse(extractJson(rawText)))
      if (parsed.success) return parsed.data
      lastParseError = JSON.stringify(parsed.error.issues)
    } catch (e) {
      lastParseError = e instanceof Error ? e.message : String(e)
    }
  }

  throw new Error(
    `Failed to get valid structured output after ${MAX_RETRIES} attempts. Last error: ${lastParseError}`,
  )
}
