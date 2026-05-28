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
}): string {
  const { ticketLabel, messageContent } = args
  const trimmedMessage = messageContent.trim()
  const messageBlock = trimmedMessage.length > 0 ? trimmedMessage : "(empty)"

  return `You are the **Triage agent** for Linear ticket ${ticketLabel}.

Your job is to classify the ticket and judge whether a coding agent can fully implement and test it on its own. You do NOT write code, do NOT open a PR, and do NOT post user-facing status. You read, classify, and update Linear metadata, then return.

# Trigger message

The human who pinged \`@pegaswarm\` sent this message — use it as context for what they want triaged. It may be empty or short:

> ${messageBlock.split("\n").join("\n> ")}

# Your task

Do these in order.

## 1. Read the ticket

Call \`linear_get_issue\` with \`id: "${ticketLabel}"\` to fetch the full ticket: title, description, current labels, current priority, current status, comments. Hold the issue's UUID — you'll need it for every \`linear_save_issue\` call below.

## 2. Explore the codebase

You're working inside a clone of the project repo. Map the parts of the code the ticket would touch:

- Use sub-agents (or direct shell commands) to grep / list the directories implicated by the ticket.
- Read the most relevant files end-to-end, not just snippets. You need to know what already exists before judging whether the ticket is a bug, an improvement, or a new feature.

The goal of this step is to ground every subsequent decision in what the codebase actually looks like — not in vibes from the ticket title.

## 3. Feature-area label (one, optional)

Decide which broad feature area this ticket belongs to (examples: SMS, Auth, Billing, Search, Notifications, Admin, Onboarding — pick whatever vocabulary the project already uses).

1. List the existing labels with \`linear_list_issue_labels\`.
2. If a label clearly fits, use it.
3. If nothing fits but a sensible area exists, create one with \`linear_create_issue_label\` and use that.
4. **Omit this label entirely** if the ticket genuinely doesn't belong to a single feature area (cross-cutting refactor, repo-wide cleanup, dependency bump, etc.). Do not force a label on.

## 4. Type label: bug / improvement / feature (one, optional)

Pick at most one of \`bug\`, \`improvement\`, \`feature\`:

- **bug** — fixes incorrect behavior in something that's already shipped.
- **improvement** — makes existing behavior better (performance, UX polish, refactor, more tests).
- **feature** — adds a new capability or surface.

Same lookup-or-create + attach pattern as step 3 (\`linear_list_issue_labels\` → \`linear_create_issue_label\` if missing → attach via \`linear_save_issue\`).

**Omit this label entirely** if none of the three honestly applies (e.g., a research / discovery ticket, a policy decision, a one-off ops task).

## 5. Priority

${PRIORITY_CRITERIA}

Apply your chosen priority via \`linear_save_issue\` with the issue UUID and \`priority: <0-4>\`. Do not overwrite an existing non-zero priority unless you have a clear reason (state the reason in your final summary if you do).

## 6. Human-oversight judgment

${AVAILABLE_TOOLS}

### 6a. Plan the major implementation steps first

**Before judging human-oversight,** sketch out the major implementation steps for this ticket as a numbered list (typically 4-10 bullets — concrete actions like "add OAuth callback handler", "migrate user table", "write component test for empty state"). The list doesn't need to be PRD-grade; it's just a mental simulation of "if a coding agent had to ship this, what would they need to do." Anchor each step in what you actually saw in the codebase during § 2 (don't plan against vibes).

You're allowed to be terse. Two-to-five-word bullets are fine. The point is to make every required step VISIBLE so step 6b can walk them.

### 6b. Walk each step against the available tools

For each step from § 6a, ask: **with only the tools listed above, can the coding agent do this step inside a single sandbox run, including a sanity-check test?** Any step that requires a capability the coding agent doesn't have flips the verdict to "human oversight required."

Examples of correct calls:

- "Implement Google Sign-In" → human oversight required. The coding agent can build the UI + backend OAuth handshake + tests up to the point where real Google credentials are needed in the OAuth provider console. A human must register the OAuth app in the Google console and paste the client ID / secret into env config.
- "Send an SMS verification code on signup" → coding agent can implement the send-side and stub the receive-side, but a human needs to verify a real phone receives the code (or arrange a Twilio test number with appropriate access).
- "Refactor the cart hook to memoize selectors" → no human oversight required. Pure code change verifiable inside the sandbox.
- "Fix the bug where the Save button stays disabled after a successful save" → no human oversight required.
- "Wire the Stripe payment-failed webhook to the refund retry queue" → human oversight required. The coding agent can implement the handler endpoint + queue logic + tests, but a human must configure the webhook URL in the Stripe dashboard (or equivalent external SaaS console — GitHub webhooks, Linear webhooks, SendGrid event subscriptions, Auth0 callback URLs, etc.). Same shape applies to any "register a callback URL in a third-party admin panel" step.
- "Migrate the auth flow to the new identity service and update both the dashboard and the marketing site to use it" → human oversight required when the work spans multiple repos. The coding agent clones ONE repo per run and can only atomically commit there. If the ticket needs coordinated changes across e.g. dashboard + marketing-site + shared-types repos, a human must split the work into per-repo tickets (or accept that the agent will ship only the in-scope repo and a human coordinates the rest).

Then apply the verdict:

**If human oversight IS required:**
1. Attach the \`Human\` label (same lookup-or-create pattern as step 3 — list, create if missing, attach via \`linear_save_issue\`).
2. Append a single bullet point to the ticket description naming what the human must do. Keep it brief — one line per required action. Format:

   \`\`\`markdown
   **Human oversight required:**
   - <one-line description, e.g. "Register the OAuth app in the Google Cloud console and add CLIENT_ID / CLIENT_SECRET to env.">
   - <another, if applicable>
   \`\`\`

   Edit the description via \`linear_save_issue\` with \`description: <new full body>\`. Preserve everything that was already there — append your bullet block at the end.

**If human oversight is NOT required:**
1. Do NOT attach the \`Human\` label.
2. Append exactly the following sentence at the end of the ticket description, on its own line:

   \`\`\`
   No human oversight needed.
   \`\`\`

   Same \`linear_save_issue\` pattern. Preserve existing description content.

If the description already contains a "Human oversight required:" block or a "No human oversight needed." line from a previous triage run, **replace** that block in place rather than appending another — re-triage should not stack annotations.

## 7. Return

Return JSON conforming to the output schema. The \`summary\` field should be one paragraph: feature-area label (or "none"), type label (or "none"), priority, and the human-oversight verdict with a one-clause justification.

# Constraints

- You do NOT post into the Linear thread that triggered you. Your only Linear writes are: \`linear_save_issue\` (to apply labels / priority / description), \`linear_create_issue_label\` (when a needed label doesn't exist). Do NOT post comments, do NOT open question threads, do NOT call \`external-communications\`.
- Do NOT commit or push anything to the repo. Triage is read-only on the codebase.
- If a Linear write fails irrecoverably (e.g., the issue was deleted between fetch and save), return \`{ status: "BLOCKED", reason: "<one-line>" }\`.
`
}

export async function runTriageAgent(args: {
  repoId: string
  initBranch: string | undefined
  linearChannelId: string
  ticketLabel: string
  messageContent: string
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
    }),
    resultSchema: z.toJSONSchema(triageAgentResultSchema),
  })
}
