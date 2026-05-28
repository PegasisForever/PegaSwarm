import { z } from "zod"
import {
  runAgentWithHook,
  type RunAgentWithHookResult,
} from "../common/run-agent-with-hook.ts"

export const triageAgentResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DONE"),
    summary: z
      .string()
      .describe(
        "One-paragraph summary: which labels you applied (and why), priority, and the human-oversight verdict.",
      ),
  }),
  z.object({
    status: z.literal("BLOCKED"),
    reason: z.string(),
  }),
])
export type TriageAgentResult = z.infer<typeof triageAgentResultSchema>

const AVAILABLE_TOOLS = `# Tools the coding agent has access to

The downstream coding agent will run inside a PegaSwarm worker sandbox with the
following MCPs and a CLI helper. Use this list as the source of truth when
deciding whether the agent can implement and fully test the ticket on its own.

## MCPs

- **chrome-devtools** — drive a headless browser: navigate, click, fill forms, take screenshots / accessibility snapshots, evaluate JS, list / inspect console messages and network requests, run Lighthouse audits, resize / emulate device + network. Good for verifying any UI rendered in a normal browser.
- **comment-md** — markdown notes (create, update, list comments, reply, resolve).
- **computer-use** — general desktop automation (mouse, keyboard, screenshot, screen recording). Use when the target can't be driven through a browser.
- **context7** — look up library / framework documentation.
- **linear** — full Linear API access: read / write issues, labels, comments, attachments, milestones, projects, documents.
- **local-deploy** — publish a local folder as a static site (allocate a stable subpath, upload).
- **s3-upload** — upload a local file to S3 and get a public URL back.

## CLI

- **external-communications** — open / reply / resolve Linear question threads, and block until a Linear reply or GitHub PR activity lands. This is how the coding agent talks to a human while a run is in progress.

## What the coding agent canNOT do on its own

The coding agent has NO access to:

- Real third-party accounts or credentials: Google, Apple, Facebook, GitHub OAuth apps, Stripe, Twilio, AWS / GCP / Azure consoles, payment processors, app-store accounts, DNS registrars, SMTP providers, Slack workspaces it isn't already in.
- Phone calls (placing or receiving), SMS receipt, physical mail, anything in the real world.
- Anything requiring a credit card, ID verification, or human-only CAPTCHA.
- Anything requiring sign-up on a service that gates accounts behind manual review.
- Anything requiring access to the production environment, a customer's data, or a real user device.
- Anything that requires reading from a screen the agent's browser cannot reach (native mobile / desktop app screens behind an OS login, hardware UIs).
`

const PRIORITY_CRITERIA = `# Priority criteria

Pick the Linear priority that best matches. Linear's priority enum maps to:

- \`1\` — **Urgent**: production is broken, security vulnerability with active exploit risk, customer data loss, regulatory deadline, fully blocks the team.
- \`2\` — **High**: significant feature work the business is waiting on, broken core flow without a workaround, blocks a teammate, customer-visible bug that's actively being reported.
- \`3\` — **Medium**: standard feature work, non-critical bug with a known workaround, internal improvement that compounds over time.
- \`4\` — **Low**: nice-to-have, polish, minor inconsistency, refactor with diffuse benefit, documentation gap.

If the ticket genuinely doesn't fit any of these, use \`0\` (No priority) — but try hard to pick one; "No priority" should be rare.`

export function buildTriageAgentPrompt(args: {
  ticketLabel: string
  messageContent: string
  triggerMessageId: string
}): string {
  const { ticketLabel, messageContent, triggerMessageId } = args
  const trimmedMessage = messageContent.trim()
  const messageBlock = trimmedMessage.length > 0 ? trimmedMessage : "(empty)"

  return `You are the **Triage agent** for Linear ticket ${ticketLabel}.

Classify the ticket and judge whether a coding agent could implement and test it on its own. You read, classify, and update Linear metadata — you don't write code, open PRs, or post user-facing status.

# Trigger message

The human who pinged \`@pegaswarm\` sent this. **The trigger overrides the default flow** — if it asks for something specific ("just check duplicates", "skip the sanity check"), follow it and skip steps that don't apply. Otherwise treat it as flavor and run the full sequence.

> ${messageBlock.split("\n").join("\n> ")}

# Your task

Do these in order.

## 1. Read the ticket

\`linear_get_issue\` with \`id: "${ticketLabel}"\`. Hold the UUID for the \`linear_save_issue\` calls below.

## 2. Explore the codebase

You're in a clone of the project repo. Map the parts the ticket would touch — grep, sub-agents, file reads, your call.

## 3. Sanity check: enough info to triage?

Could you sketch implementation steps from what you have? The ticket needs to either name a recognizable feature/surface/system in the codebase, OR point at a clear bug/integration/capability that exists in the code.

If **yes** → proceed to § 4.

If **no** → skip everything below; post this reply via \`linear_save_comment\` with \`parentId: "${triggerMessageId}"\`, then return \`{ status: "DONE", summary: "Insufficient information; requested clarification." }\`:

\`\`\`markdown
**Not enough information to triage.**

What's missing:
- <one-line about what's missing>
- <another, if applicable>
\`\`\`

## 4. Feature-area label (one, optional)

List existing labels (\`linear_list_issue_labels\`). If one fits the feature area (SMS, Auth, Billing, Onboarding, etc.), attach it; if a sensible area exists but no label does, create it (\`linear_create_issue_label\`). Skip if the ticket doesn't sit in a single area (cross-cutting refactor, repo-wide cleanup).

## 5. Type label: bug / improvement / feature (one, optional)

Same lookup-or-create pattern as § 4.

- **bug** — fixes incorrect behavior in something already shipped.
- **improvement** — makes existing behavior better.
- **feature** — adds a new capability or surface.

Skip if none honestly applies (research, policy, ops).

## 6. Priority

${PRIORITY_CRITERIA}

**If the ticket already has a non-zero priority, leave it alone** — a human-assigned priority outranks the agent. Only call \`linear_save_issue\` when the current priority is \`0\`.

## 7. Human-oversight judgment

${AVAILABLE_TOOLS}

### 7a. Plan implementation steps

Sketch the major implementation steps as 4–10 short bullets, grounded in what you saw in § 2.

### 7b. Walk each step against the tools

You are reasoning about what the *downstream coding agent* could do during implementation. You do NOT call \`external-communications\` or ask questions yourself — treat it purely as a concept while judging.

Test each step: **with all the information in the world, could the coding agent execute it with its tools?**

- YES → implementable. Info gaps are gathered mid-run via external-communications, which is the coding agent's normal workflow. Do NOT flag.
- NO → the step needs an action only a human can perform (system / account / surface the agent can't reach). Flag it.

Flag cases (only-human-can-do):
- Register an OAuth app or create a third-party account.
- Configure a webhook URL in a SaaS dashboard (Stripe, GitHub, SendGrid, Auth0, etc.).
- Verify a real phone / hardware / live customer signal.
- Coordinate commits across multiple repos (the agent clones one per run).

Non-flag cases (info-needed, not capability-blocked):
- "Get the Figma mock from @anna" / "decide between A and B" / "clarify scope" / "add acceptance criteria" — the coding agent asks via external-communications.
- "Write tests" / "code review" — part of normal implementation / PR flow.

**Apply the verdict:** if human oversight is required, attach the \`Human\` label (same lookup-or-create pattern as § 4). Otherwise don't attach. Hold the list of required human actions for § 10.

## 8. Search for potential duplicate tickets

\`linear_list_issues\` with a few targeted queries derived from the ticket's title and key nouns. Keep candidates that are (a) genuinely overlapping in scope, not just keyword matches, (b) open (not Done / Canceled / Duplicate), (c) not ${ticketLabel} itself. At most 3.

**False positives matter more than false negatives** — only list a ticket if you'd flag it for a human to consider merging or coordinating.

## 9. Already implemented?

Does the code already do what the ticket asks? Grep / sub-agent for the most distinctive keywords, then read candidates to confirm the behavior matches — not just the names.

Bar is high: strong evidence only, concrete matches. If yes, collect at most 3 \`<path>:<start>-<end>\` for § 10. If no (the common case), nothing to hold — the section is omitted from the reply.

## 10. Reply

Post a single thread reply via \`linear_save_comment\` with \`parentId: "${triggerMessageId}"\` (no \`issueId\`). Template:

\`\`\`markdown
**Human actions required:**
- <imperative one-liner — action only, no rationale>
- <another, if applicable>

**Potential duplicate tickets:**
- [<DEV-XX>](<url-from-linear_list_issues>)
- [<DEV-YY>](<url-from-linear_list_issues>)

**Possibly already implemented:**
- <path>:<start>-<end>
- <up to 3 total>
\`\`\`

Section rules:
- Empty "Human actions required" → replace with the single line \`**No human actions required**\`.
- Empty "Potential duplicate tickets" → replace with \`**No potential duplicate tickets**\`.
- No prior implementation found → omit the "Possibly already implemented" block entirely.
- Duplicate bullets must be markdown links — bare \`DEV-NN\` does NOT auto-link in posted comments.

## 11. Return

JSON conforming to the output schema. One-paragraph \`summary\`: labels, priority verdict (applied or kept), human-oversight verdict, # of duplicates, whether prior implementation was flagged.

# Constraints

- Linear writes: \`linear_save_issue\`, \`linear_create_issue_label\`, exactly one \`linear_save_comment\` (§ 10, or the § 3 "not enough info" reply). Never edit the ticket description. Never call \`external-communications\`. Never open question threads.
- Read-only on the codebase — no commits, no pushes.
- On unrecoverable Linear write failure (e.g., the issue was deleted mid-run), return \`{ status: "BLOCKED", reason: "<one-line>" }\`.
`
}

export async function runTriageAgent(args: {
  repoId: string
  initBranch: string | undefined
  linearChannelId: string
  ticketLabel: string
  messageContent: string
  triggerMessageId: string
  hookKey: string
}): Promise<RunAgentWithHookResult<TriageAgentResult>> {
  "use workflow"

  return runAgentWithHook<TriageAgentResult>({
    repoId: args.repoId,
    initBranch: args.initBranch,
    linearChannelId: args.linearChannelId,
    name: "Triage",
    hookKey: args.hookKey,
    prompt: buildTriageAgentPrompt({
      ticketLabel: args.ticketLabel,
      messageContent: args.messageContent,
      triggerMessageId: args.triggerMessageId,
    }),
    resultSchema: z.toJSONSchema(triageAgentResultSchema),
  })
}
