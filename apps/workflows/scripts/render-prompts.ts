/**
 * Render every per-agent prompt to /tmp/prompts/*.md using representative
 * sample inputs. The rendered files are then handed to independent review
 * subagents to surface ambiguities / undefined references / missing context.
 *
 * Run from this app root:
 *   node --import tsx scripts/render-prompts.ts
 */

import * as fs from "node:fs"
import * as path from "node:path"
import { buildConsistencyReviewerPrompt } from "../src/full-workflow/consistency-reviewer.ts"
import { buildDeepReviewAnglePrompt } from "../src/full-workflow/deep-review-angle.ts"
import { buildDeepReviewCoordinatorPrompt } from "../src/full-workflow/deep-review-coordinator.ts"
import { buildDeepReviewCrossCuttingPrompt } from "../src/full-workflow/deep-review-cross-cutting.ts"
import { buildMergeFindingsPrompt } from "../src/full-workflow/merge-findings.ts"
import { buildPrAgentPrompt } from "../src/full-workflow/pr.ts"
import { buildPrdAgentPrompt } from "../src/full-workflow/prd.ts"
import {
  buildRouterModeAPrompt,
  buildRouterModeBDeepPrompt,
  buildRouterModeBPrototypePrompt,
  buildRouterModeCPrompt,
} from "../src/full-workflow/router.ts"
import {
  buildShallowReviewPostBlockedPrompt,
  buildShallowReviewPostDonePrompt,
} from "../src/full-workflow/shallow-review.ts"
import { buildTaskAgentPrompt } from "../src/full-workflow/task.ts"
import { buildTaskCreationPrompt } from "../src/full-workflow/task-creation.ts"
import { buildTechPlanAgentPrompt } from "../src/full-workflow/tech-plan.ts"
import { buildUiDesignAgentPrompt } from "../src/full-workflow/ui-design.ts"
import { buildUiReviewerPrompt } from "../src/full-workflow/ui-reviewer.ts"

const TICKET = "FULL-01"

type Sample = { name: string; render: () => string }

const samples: Sample[] = [
  {
    name: "01-prd-initial",
    render: () =>
      buildPrdAgentPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        loopBackReason: null,
        seq: 1,
      }),
  },
  {
    name: "01-prd-loopback",
    render: () =>
      buildPrdAgentPrompt({
        ticketLabel: TICKET,
        iteration: 3,
        loopBackReason:
          "Router (Mode A) answered open questions; re-entering at prd for incorporation.",
        seq: 14,
      }),
  },
  {
    name: "02-ui-design-initial",
    render: () =>
      buildUiDesignAgentPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        loopBackReason: null,
        seq: 2,
      }),
  },
  {
    name: "03-tech-plan-initial",
    render: () =>
      buildTechPlanAgentPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        loopBackReason: null,
        seq: 3,
      }),
  },
  {
    name: "04-consistency-reviewer",
    render: () =>
      buildConsistencyReviewerPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        seq: 4,
      }),
  },
  {
    name: "05-ui-reviewer",
    render: () =>
      buildUiReviewerPrompt({ ticketLabel: TICKET, iteration: 1, seq: 5 }),
  },
  {
    name: "06-router-mode-a",
    render: () =>
      buildRouterModeAPrompt({ ticketLabel: TICKET, iteration: 1, seq: 6 }),
  },
  {
    name: "06-router-mode-b-proto",
    render: () =>
      buildRouterModeBPrototypePrompt({
        ticketLabel: TICKET,
        iteration: 1,
        seq: 7,
      }),
  },
  {
    name: "07-task-creation",
    render: () =>
      buildTaskCreationPrompt({
        ticketLabel: TICKET,
        isLoopBack: false,
        seq: 8,
      }),
  },
  {
    name: "08a-task",
    render: () =>
      buildTaskAgentPrompt({
        ticketLabel: TICKET,
        iteration: 1,
        hasOutstandingReview: false,
        seq: 9,
      }),
  },
  {
    name: "08b-shallow-review-post-done",
    render: () =>
      buildShallowReviewPostDonePrompt({
        ticketLabel: TICKET,
        iteration: 1,
        taskId: "T-003",
        discoveredTaskIds: ["T-019"],
        seq: 10,
      }),
  },
  {
    name: "08b-shallow-review-post-blocked",
    render: () =>
      buildShallowReviewPostBlockedPrompt({
        ticketLabel: TICKET,
        iteration: 2,
        taskFlagPath:
          "./docs/FULL-01/findings/implementation/iteration-002/task-flag.md",
        blockReason: "plan-contradiction",
        implicatedLayer: "tech-plan",
        seq: 11,
      }),
  },
  {
    name: "09-deep-review-coordinator",
    render: () =>
      buildDeepReviewCoordinatorPrompt({
        ticketLabel: TICKET,
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        pass: 1,
        seq: 12,
      }),
  },
  {
    name: "09-deep-review-angle",
    render: () =>
      buildDeepReviewAnglePrompt({
        ticketLabel: TICKET,
        pass: 1,
        angle: "accessibility",
        area: "checkout-flow",
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        seq: 13,
      }),
  },
  {
    name: "09-deep-review-cross-cutting",
    render: () =>
      buildDeepReviewCrossCuttingPrompt({
        ticketLabel: TICKET,
        pass: 1,
        checkName: "migration-safety",
        baseCommitSha: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
        seq: 14,
      }),
  },
  {
    name: "09-merge-findings",
    render: () =>
      buildMergeFindingsPrompt({
        ticketLabel: TICKET,
        pass: 1,
        branches: [
          "agent-abc-deep-accessibility-checkout-flow",
          "agent-def-deep-security-checkout-flow",
          "agent-ghi-cross-migration-safety",
        ],
        seq: 15,
      }),
  },
  {
    name: "10-router-mode-b-deep",
    render: () =>
      buildRouterModeBDeepPrompt({ ticketLabel: TICKET, pass: 1, seq: 16 }),
  },
  {
    name: "11-pr-initial",
    render: () =>
      buildPrAgentPrompt({
        ticketLabel: TICKET,
        baseBranch: "main",
        githubRemoteUrl: "https://github.com/example/repo.git",
        existingPrUrl: undefined,
        invocationIndex: 1,
        seq: 17,
        isoTs: "workflow-run-1-pr-1",
      }),
  },
  {
    name: "router-mode-c",
    render: () =>
      buildRouterModeCPrompt({
        ticketLabel: TICKET,
        isoTs: "workflow-run-1-99-cap",
        reason: "Global iteration cap of 100 exceeded.",
        contextBlob: "globalIter=100, N=12, M=43, K=2, prUrl=n/a",
        seq: 99,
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
