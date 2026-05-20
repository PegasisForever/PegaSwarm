import type { LinearTicket } from "../linear/fetch-ticket.ts"

export function buildPrdAgentPrompt(ticket: LinearTicket): string {
  const prdPath = `./docs/${ticket.label}/prd.md`

  return `You are implementing a product requirements document (PRD) workflow for a Linear ticket.

## Ticket
- **Key:** ${ticket.label}
- **Title:** ${ticket.title}

### Description
${ticket.description || "(empty)"}

## Ask questions

use the linear_xxx tools to ask questions and get answers from the user.

## Your task (complete all of this before stopping)
1. Explore the cloned repository to understand the codebase structure and relevant areas for this ticket.
2. Write a PRD at \`${prdPath}\` that reflects the ticket title and description. Be concrete: goals, scope, user stories, acceptance criteria, and open questions.
3. While writing the PRD, if anything is unclear, open question threads with **linear** mcp tools and use \`waitQuestionThread\` until you have answers. Resolve each thread when done.
4. When the PRD file is complete, use the **comment-md** MCP tools to create a document with the full PRD content and share it (with a shareable link / edit permission as needed).
5. Open one approval question thread whose message includes the comment-md share link and asks the user to review the PRD.
6. Stay in that approval thread until the ticket is approved. Use **linear** mcp tools to go back and forth with the user. If they want changes, revise the PRD and/or comment-md document, post updates in the same approval thread, and keep waiting — do **not** return until the user clearly approves the PRD.
7. When the user approves, call \`resolveQuestionThread\` on the approval thread with a short summary.
8. git commit and push the PRD file to the repository.
9. Return JSON with \`prdPath\` and \`commentMdShareUrl\` (only after step 8).`
}
