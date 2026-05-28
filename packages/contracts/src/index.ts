import { z } from "zod"

/** JSON Schema object (draft-07 compatible) for agent structured output. */
export const JsonSchemaObjectSchema = z.record(z.string(), z.unknown())

/** Which agent runtime executes workflow agent runs. */
export const AgentHarnessSchema = z.enum(["opencode", "cursor"])

const StartAgentRunRequestBaseSchema = z.object({
  hookToken: z.string(),
  /** Workflow run id (`wrun_…`) used to resolve Linear status message context. */
  workflowRunId: z.string(),
  /** Display label for status updates, e.g. "Write PRD" */
  name: z.string(),
  repoId: z.string(),
  initBranch: z.string().optional(),
  prompt: z.string(),
  /** Per-prompt system instructions; sent on every prompt in the run. */
  systemMessage: z.string().optional(),
  resultSchema: JsonSchemaObjectSchema,
  modelID: z.string(),
  doubleCheck: z.boolean(),
  linearChannelId: z.string().optional(),
})

export const OpencodeStartAgentRunRequestSchema =
  StartAgentRunRequestBaseSchema.extend({
    harness: z.literal("opencode"),
    providerID: z.string(),
    /** OpenCode reasoning-effort variant (e.g. low, medium, high). */
    variant: z.string(),
  })

export const CursorStartAgentRunRequestSchema =
  StartAgentRunRequestBaseSchema.extend({
    harness: z.literal("cursor"),
    /** Cursor model params (e.g. { fast: "true" }). */
    modelParams: z.record(z.string(), z.string()).optional(),
  })

export const StartAgentRunRequestSchema = z.discriminatedUnion("harness", [
  OpencodeStartAgentRunRequestSchema,
  CursorStartAgentRunRequestSchema,
])

export type StartAgentRunRequest = z.infer<typeof StartAgentRunRequestSchema>

export type OpencodeStartAgentRunRequest = z.infer<
  typeof OpencodeStartAgentRunRequestSchema
>
export type CursorStartAgentRunRequest = z.infer<
  typeof CursorStartAgentRunRequestSchema
>

export const StartAgentRunResponseSchema = z.object({
  accepted: z.literal(true),
})

export const SetAgentRunStatusSuffixRequestSchema = z.object({
  hookToken: z.string(),
  /** Appended on the completed status line after the run name, before duration. */
  text: z.string(),
})

export type SetAgentRunStatusSuffixRequest = z.infer<
  typeof SetAgentRunStatusSuffixRequestSchema
>

export const SetAgentRunStatusSuffixResponseSchema = z.object({
  updated: z.literal(true),
})

export const StartPegaSwarmWorkflowRequestSchema = z.object({
  linearChannelId: z.string(),
  linearThreadId: z.string(),
  /** Human-readable issue key from Linear, e.g. WEB-01 */
  ticketLabel: z.string(),
  /** Optional GitHub remote URL the final PR agent will push to. */
  githubRemoteUrl: z.string().optional(),
  /** Base branch the final PR is opened against. Defaults to main. */
  // TODO: make this optional, and clone the same base branch
  baseBranch: z.string().optional(),
  /**
   * Linear's `gitBranchName` for the issue (e.g. `pega/dev-75-feat-...`). The
   * PR agent uses this as the branch name when pushing to the GitHub fork so
   * the PR's branch matches the Linear branch convention.
   */
  prBranchName: z.string().optional(),
  /**
   * chat-sdk username of the human who posted the `@pegaswarm` trigger. Used
   * by the PR agent to @-ping the right person on Linear once the PR opens.
   */
  triggerAuthorUsername: z.string().optional(),
})

export type StartPegaSwarmWorkflowRequest = z.infer<
  typeof StartPegaSwarmWorkflowRequestSchema
>

export const StartPegaSwarmWorkflowResponseSchema = z.object({
  runId: z.string(),
})

export const StartTriageWorkflowRequestSchema = z.object({
  linearChannelId: z.string(),
  /** Human-readable issue key from Linear, e.g. WEB-01 */
  ticketLabel: z.string(),
  /** Raw text of the `@pegaswarm` message that triggered triage. */
  messageContent: z.string(),
  /**
   * Chat-sdk thread id (e.g., `linear:<channel>:c:<thread>`) of the
   * comment-thread that contains the `@pegaswarm triage` trigger. Used by
   * the workflow's post-DONE callback to mark the trigger reaction as
   * completed (👀 → ✅).
   */
  triggerThreadId: z.string(),
  /** Linear comment id of the `@pegaswarm` trigger message itself. */
  triggerMessageId: z.string(),
})

export type StartTriageWorkflowRequest = z.infer<
  typeof StartTriageWorkflowRequestSchema
>

export const StartTriageWorkflowResponseSchema = z.object({
  runId: z.string(),
})

/**
 * Payload for the workflows → backend callback that swaps the trigger
 * reaction (👀 → ✅) when the triage agent returns DONE.
 */
export const MarkTriageDoneRequestSchema = z.object({
  triggerThreadId: z.string(),
  triggerMessageId: z.string(),
})

export type MarkTriageDoneRequest = z.infer<typeof MarkTriageDoneRequestSchema>

export const MarkTriageDoneResponseSchema = z.object({
  ok: z.literal(true),
})

export const AgentHookSuccessSchema = z.object({
  result: z.unknown(),
  branch: z.string(),
})

export const AgentHookErrorSchema = z.object({
  error: z.string(),
})

export const ResumeHookRequestSchema = z.object({
  token: z.string(),
  data: z.union([AgentHookSuccessSchema, AgentHookErrorSchema]),
})

export type ResumeHookRequest = z.infer<typeof ResumeHookRequestSchema>

export const ResumeHookResponseSchema = z.object({
  resumed: z.literal(true),
})

export const PostLinearThreadMessageRequestSchema = z.object({
  linearThreadId: z.string(),
  content: z.string(),
})

export const PostLinearThreadMessageResponseSchema = z.object({
  messageId: z.string(),
})

export const EditLinearThreadMessageRequestSchema = z.object({
  linearThreadId: z.string(),
  messageId: z.string(),
  content: z.string(),
})

export const EditLinearThreadMessageResponseSchema = z.object({
  ok: z.literal(true),
})

export const CreateGitDaemonRepoResponseSchema = z.object({
  repoId: z.string(),
  /**
   * HEAD commit SHA of the daemon-served repo at clone time. Used as the
   * diff anchor for "cumulative-since-base" reviews (e.g. deep-review
   * agents) since branch names like `main` aren't guaranteed to resolve
   * inside the sandboxed clone.
   */
  headSha: z.string(),
})
