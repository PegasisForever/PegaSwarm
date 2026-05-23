# agentRun Primitive

## Overview

An `agentRun` is the atomic unit of the agentic workflow system. Each run is a fully sandboxed opencode session that operates on a git branch, produces changes, and returns structured output to the orchestrator.

## Inputs

| Input | Description |
|---|---|
| `prompt` | Natural language string from the orchestrator describing the task |
| `outputSchema` | Schema defining the structure of the return value the agent must produce |

## Lifecycle

1. **Harness setup** — The harness clones a specified remote branch and creates a new randomly-named branch on top of it. This happens before the agent starts.
2. **Agent execution** — The agent runs as an opencode session inside a fully sandboxed environment (isolated filesystem, desktop, browser).
3. **Work** — The agent reads the codebase, makes changes, and commits incrementally to the branch.
4. **Questions** — If the agent needs human input, it posts a question to Linear and blocks until any Linear user replies. The orchestrator is unaware of whether the agent is blocked or actively working.
5. **Frontend testing** — The agent can launch the application and verify UI behavior using the sandboxed desktop and browser.
6. **Completion** — The agent pushes all commits to the remote branch and produces a final response conforming to `outputSchema`. The harness reads this response as the structured return value.

## Outputs

| Output | Description |
|---|---|
| `status` | `DONE` \| `NO_OP` \| `BLOCKED` \| `FAILED` (see below) |
| `branch` | Name of the newly created remote branch containing all committed changes |
| `result` | Structured data conforming to `outputSchema` (present on `DONE`, `NO_OP`, and `BLOCKED`) |

### Status semantics

| Status | Meaning | Orchestrator action |
|---|---|---|
| `DONE` | Work complete, changes pushed | Proceed to next step |
| `NO_OP` | Agent determined nothing to do; no code changes | Proceed; dependent steps may be skipped |
| `BLOCKED` | Could not safely proceed (e.g., plan conflict flag committed, missing prerequisite, irreconcilable contradiction). Side-effects may exist (flag files committed). The agent must include a `reason` field in the structured output. | Do not retry. Hand off to the nearest downstream routing-authority agent immediately. |
| `FAILED` | Execution error; side-effect-free | Safe to retry with identical arguments |

Review agents are a special case: their `result` payload includes a `verdict` (`pass` or `fail`) and a path to a findings file committed on the branch. Their `status` is `DONE` whenever they successfully produced a verdict — `FAILED` is reserved for execution errors, not failed reviews.

## Guarantees

- **Side-effect free from orchestrator perspective** — if a run fails, the orchestrator can retry with identical arguments. The harness handles cleanup of failed branches.
- **Isolation** — each agentRun gets a fresh sandbox; no state leaks between runs.
- **Human questions are always blocking** — a run in progress pauses until a real human responds on Linear.

## Open Questions

- **Timeout policy** — maximum wall-clock duration per run is not yet defined. Runs waiting on Linear questions can block indefinitely.
