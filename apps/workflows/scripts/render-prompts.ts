/**
 * Render every per-agent prompt to /tmp/prompts/*.md using representative
 * sample inputs. The rendered files are then handed to independent review
 * subagents to surface ambiguities / undefined references / missing context.
 *
 * Run from this app root:
 *   node --import tsx scripts/render-prompts.ts
 *
 * Note: workflow modules (e.g. config.ts) require BACKEND_URL in env. Set it
 * to anything non-empty before running:
 *   BACKEND_URL=http://localhost:3000 node --import tsx scripts/render-prompts.ts
 */

import * as fs from "node:fs"
import * as path from "node:path"
import { buildConsistencyReviewerPrompt } from "../src/full-workflow/consistency-reviewer.ts"
import { buildDeepReviewAnglePrompt } from "../src/full-workflow/deep-review-angle.ts"
import { buildDeepReviewCoordinatorPrompt } from "../src/full-workflow/deep-review-coordinator.ts"
import { buildDeepReviewCrossCuttingPrompt } from "../src/full-workflow/deep-review-cross-cutting.ts"
import { buildPlanningAgentPrompt } from "../src/full-workflow/planning.ts"
import { buildPrAgentPrompt } from "../src/full-workflow/pr.ts"
import {
  buildRouterModeADeepPrompt,
  buildRouterModeAPrototypePrompt,
  buildRouterModeBPrompt,
} from "../src/full-workflow/router.ts"
import {
  buildShallowReviewPostBlockedPrompt,
  buildShallowReviewPostDonePrompt,
} from "../src/full-workflow/shallow-review.ts"
import { buildTaskAgentPrompt } from "../src/full-workflow/task.ts"
import { buildTaskCreationPrompt } from "../src/full-workflow/task-creation.ts"
import { buildUiReviewerPrompt } from "../src/full-workflow/ui-reviewer.ts"
import { buildTriageAgentPrompt } from "../src/triage-workflow/triage-agent.ts"

const TICKET = "FULL-01"

type Sample = { name: string; render: () => string }

const samples: Sample[] = [
  {
    name: "00-triage",
    render: () =>
      buildTriageAgentPrompt({
        ticketLabel: TICKET,
        messageContent: "@pegaswarm triage",
        triggerMessageId: "comment-uuid-placeholder-abc123",
      }),
  },
  {
    name: "01-planning-initial",
    render: () =>
      buildPlanningAgentPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        loopBackReason: null,
        seq: 1,
        linearChannelId: "<channel-id>",
      }),
  },
  {
    name: "01-planning-loopback",
    render: () =>
      buildPlanningAgentPrompt({
        ticketLabel: TICKET,
        iteration: 3,
        loopBackReason:
          "Router Mode A (prototype iter 2) requested loop-back to Planning: state-coverage finding F-002 missing the disabled state story.",
        seq: 14,
        linearChannelId: "<channel-id>",
      }),
  },
  {
    name: "02-consistency-reviewer",
    render: () =>
      buildConsistencyReviewerPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        seq: 2,
      }),
  },
  {
    name: "03-ui-reviewer",
    render: () =>
      buildUiReviewerPrompt({ ticketLabel: TICKET, iteration: 1, seq: 3 }),
  },
  {
    name: "04-router-mode-a-proto",
    render: () =>
      buildRouterModeAPrototypePrompt({
        ticketLabel: TICKET,
        iteration: 1,
        parallelBranches: [
          "agent-abc-consistency-iter-1",
          "agent-def-ui-review-iter-1",
        ],
        seq: 4,
        linearChannelId: "<channel-id>",
      }),
  },
  {
    name: "05-task-creation",
    render: () =>
      buildTaskCreationPrompt({
        ticketLabel: TICKET,
        isLoopBack: false,
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        seq: 5,
      }),
  },
  {
    name: "06a-task",
    render: () =>
      buildTaskAgentPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        hasOutstandingReview: false,
        seq: 6,
      }),
  },
  {
    name: "06b-shallow-review-post-done",
    render: () =>
      buildShallowReviewPostDonePrompt({
        ticketLabel: TICKET,
        iteration: 1,
        taskIds: ["T-003", "T-004"],
        discoveredTaskIds: ["T-019"],
        parallelBranches: [
          "agent-abc-task-T-003-iter-1",
          "agent-def-task-T-004-iter-1",
        ],
        seq: 7,
        initBranch: "<init-branch>",
        linearChannelId: "<channel-id>",
      }),
  },
  {
    name: "06b-shallow-review-post-blocked",
    render: () =>
      buildShallowReviewPostBlockedPrompt({
        ticketLabel: TICKET,
        iteration: 2,
        taskFlagPath:
          "./docs/FULL-01/findings/implementation/iteration-002/task-flag.md",
        blockReason: "plan-contradiction",
        implicatedLayer: "planning",
        seq: 8,
        initBranch: "<init-branch>",
        linearChannelId: "<channel-id>",
      }),
  },
  {
    name: "07-deep-review-coordinator",
    render: () =>
      buildDeepReviewCoordinatorPrompt({
        ticketLabel: TICKET,
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        pass: 1,
        seq: 9,
      }),
  },
  {
    name: "07-deep-review-angle",
    render: () =>
      buildDeepReviewAnglePrompt({
        ticketLabel: TICKET,
        pass: 1,
        angle: "desktop-ux",
        area: "checkout-flow",
        touchedFiles: [
          "src/checkout/CheckoutPage.tsx",
          "src/checkout/PaymentForm.tsx",
          "src/checkout/__tests__/CheckoutPage.test.tsx",
        ],
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        seq: 10,
      }),
  },
  {
    name: "07-deep-review-cross-cutting",
    render: () =>
      buildDeepReviewCrossCuttingPrompt({
        ticketLabel: TICKET,
        pass: 1,
        checkName: "migration-safety",
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        seq: 11,
      }),
  },
  {
    name: "08-router-mode-a-deep",
    render: () =>
      buildRouterModeADeepPrompt({
        ticketLabel: TICKET,
        pass: 1,
        parallelBranches: [
          "agent-abc-deep-desktop-ux-checkout-flow",
          "agent-def-deep-correctness-checkout-flow",
          "agent-ghi-cross-migration-safety",
        ],
        seq: 12,
        linearChannelId: "<channel-id>",
      }),
  },
  {
    name: "09-pr-initial",
    render: () =>
      buildPrAgentPrompt({
        ticketLabel: TICKET,
        baseBranch: "main",
        githubRemoteUrl: "https://github.com/example/repo.git",
        existingPrUrl: undefined,
        invocationIndex: 1,
        seq: 13,
        isoTs: "workflow-run-1-pr-1",
      }),
  },
  {
    name: "router-mode-b",
    render: () =>
      buildRouterModeBPrompt({
        ticketLabel: TICKET,
        isoTs: "workflow-run-1-99-cap",
        reason: "Global iteration cap of 100 exceeded.",
        contextBlob: "globalIter=100, N=12, M=43, K=2, prUrl=n/a",
        seq: 99,
        linearChannelId: "<channel-id>",
      }),
  },
]

const outDir = "/tmp/prompts"
if (fs.existsSync(outDir)) {
  for (const f of fs.readdirSync(outDir)) {
    fs.unlinkSync(path.join(outDir, f))
  }
} else {
  fs.mkdirSync(outDir, { recursive: true })
}

for (const sample of samples) {
  const text = sample.render()
  const file = path.join(outDir, `${sample.name}.md`)
  fs.writeFileSync(file, text)
  console.log(`wrote ${file} (${text.length} chars)`)
}

console.log(`\nDone. ${samples.length} prompts rendered to ${outDir}`)
