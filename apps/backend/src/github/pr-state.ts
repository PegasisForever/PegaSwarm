import { execFile } from "node:child_process"
import { promisify } from "node:util"

/**
 * Per-PR state tracking with two-poll debounce. Mirrors the per-PR state
 * machine that used to live inside the `external-communications` Python CLI
 * in the worker sandbox — moved here so it survives across sandbox restarts
 * (each PR-agent re-invocation gets a fresh sandbox, which used to wipe
 * `/tmp/external-communications/pr-state.json` and lose activity that
 * arrived between invocations).
 *
 * Each PR has:
 *   - `committed` — the last-emitted snapshot (or the silent baseline). All
 *     diffs are reported against this.
 *   - `pending`  — staged unstable snapshot. Set when a poll detects a
 *     change vs `committed`; promoted to `committed` (and a `change` event
 *     emitted) only when a subsequent poll matches `pending` exactly.
 *
 * State lives in process memory. A backend restart wipes it; subsequent
 * polls re-baseline silently. Persistence-to-disk is a future fix; for now
 * cross-sandbox continuity is the load-bearing improvement over the
 * previous design.
 */

const execFileAsync = promisify(execFile)

const GH_TIMEOUT_MS = 30_000

// ============================================================
// Types
// ============================================================

interface RawGhPrView {
  state?: string
  mergeable?: string | null
  headRefOid?: string | null
  statusCheckRollup?: Array<{
    name?: string
    context?: string
    status?: string
    conclusion?: string
  }> | null
  comments?: Array<{
    id?: string
    author?: { login?: string }
    body?: string
    createdAt?: string
  }> | null
  reviews?: Array<{
    id?: string
    author?: { login?: string }
    state?: string
    body?: string
  }> | null
}

interface PrSnapshot {
  state: string | null
  mergeable: string | null
  head_sha: string | null
  checks_signature: string
  comment_ids: string[]
  review_ids: string[]
  raw_comments: NonNullable<RawGhPrView["comments"]>
  raw_reviews: NonNullable<RawGhPrView["reviews"]>
  raw_checks: NonNullable<RawGhPrView["statusCheckRollup"]>
}

export interface PrDelta {
  state?: { from: string | null; to: string | null }
  mergeable?: { from: string | null; to: string | null }
  head_sha?: { from: string | null; to: string | null }
  new_comments?: Array<{
    id: string | undefined
    author: string | undefined
    body: string
    createdAt: string | undefined
  }>
  new_reviews?: Array<{
    id: string | undefined
    author: string | undefined
    state: string | undefined
    body: string
  }>
  checks?: {
    current: Array<{
      name: string | undefined
      status: string | undefined
      conclusion: string | undefined
    }>
  }
}

export type PrPollResult =
  | { status: "no-change" }
  | { status: "pending-change" }
  | { status: "change"; changes: PrDelta }

// ============================================================
// State map (in-memory; backend-lifetime)
// ============================================================

const prStateByUrl = new Map<
  string,
  {
    committed: PrSnapshot
    pending: PrSnapshot | null
    lastPolledAt: Date
  }
>()

// ============================================================
// gh fetch
// ============================================================

function parsePrUrl(url: string): { repo: string; num: number } {
  // https://github.com/<owner>/<repo>/pull/<n>
  const parts = url.replace(/\/$/, "").split("/")
  if (parts.length < 7 || parts[parts.length - 2] !== "pull") {
    throw new Error(`not a valid GitHub PR URL: ${url}`)
  }
  const num = Number.parseInt(parts[parts.length - 1] ?? "", 10)
  if (!Number.isFinite(num)) {
    throw new Error(`PR number is not an integer in URL ${url}`)
  }
  return {
    repo: `${parts[parts.length - 4]}/${parts[parts.length - 3]}`,
    num,
  }
}

async function fetchPrSnapshot(prUrl: string): Promise<PrSnapshot> {
  const { repo, num } = parsePrUrl(prUrl)
  const { stdout } = await execFileAsync(
    "gh",
    [
      "pr",
      "view",
      String(num),
      "--repo",
      repo,
      "--json",
      "state,mergeable,headRefOid,statusCheckRollup,comments,reviews",
    ],
    { timeout: GH_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 },
  )
  const raw = JSON.parse(stdout) as RawGhPrView
  const comments = raw.comments ?? []
  const reviews = raw.reviews ?? []
  const checks = raw.statusCheckRollup ?? []
  return {
    state: raw.state ?? null,
    mergeable: raw.mergeable ?? null,
    head_sha: raw.headRefOid ?? null,
    checks_signature: computeChecksSignature(checks),
    comment_ids: comments
      .map((c) => c.id)
      .filter((id): id is string => !!id)
      .sort(),
    review_ids: reviews
      .map((r) => r.id)
      .filter((id): id is string => !!id)
      .sort(),
    raw_comments: comments,
    raw_reviews: reviews,
    raw_checks: checks,
  }
}

function computeChecksSignature(
  rollup: NonNullable<RawGhPrView["statusCheckRollup"]>,
): string {
  if (rollup.length === 0) return "none"
  const items = rollup
    .map<[string, string]>((c) => [
      c.name ?? c.context ?? "?",
      c.conclusion ?? c.status ?? "?",
    ])
    .sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0,
    )
  return JSON.stringify(items)
}

// ============================================================
// Diff
// ============================================================

function diffSnapshots(prior: PrSnapshot, current: PrSnapshot): PrDelta | null {
  const changes: PrDelta = {}
  let anyChange = false

  if (prior.state !== current.state) {
    changes.state = { from: prior.state, to: current.state }
    anyChange = true
  }
  if (prior.mergeable !== current.mergeable) {
    changes.mergeable = { from: prior.mergeable, to: current.mergeable }
    anyChange = true
  }
  if (prior.head_sha !== current.head_sha) {
    changes.head_sha = { from: prior.head_sha, to: current.head_sha }
    anyChange = true
  }

  const priorCommentIds = new Set(prior.comment_ids)
  const newComments = current.raw_comments.filter(
    (c) => c.id && !priorCommentIds.has(c.id),
  )
  if (newComments.length > 0) {
    changes.new_comments = newComments.map((c) => ({
      id: c.id,
      author: c.author?.login,
      body: (c.body ?? "").slice(0, 2000),
      createdAt: c.createdAt,
    }))
    anyChange = true
  }

  const priorReviewIds = new Set(prior.review_ids)
  const newReviews = current.raw_reviews.filter(
    (r) => r.id && !priorReviewIds.has(r.id),
  )
  if (newReviews.length > 0) {
    changes.new_reviews = newReviews.map((r) => ({
      id: r.id,
      author: r.author?.login,
      state: r.state,
      body: (r.body ?? "").slice(0, 2000),
    }))
    anyChange = true
  }

  if (prior.checks_signature !== current.checks_signature) {
    changes.checks = {
      current: current.raw_checks.map((c) => ({
        name: c.name ?? c.context,
        status: c.status,
        conclusion: c.conclusion,
      })),
    }
    anyChange = true
  }

  return anyChange ? changes : null
}

// ============================================================
// Public API
// ============================================================

/**
 * Fetch the PR's current state via gh CLI, run it through the two-poll
 * debounce machine, and return the resulting event. Idempotent across
 * rapid successive calls only if pacing is enforced by the caller — the
 * function itself does NOT enforce a minimum interval (the agent-side
 * script paces ~30s between polls, same cadence as before).
 *
 * Semantics:
 *  - First sighting of a `prUrl`: silently captures the snapshot as
 *    `committed` and returns `no-change`.
 *  - No change vs committed: clears any staged `pending` and returns
 *    `no-change`.
 *  - Change vs committed, no prior `pending`: stages current as `pending`
 *    and returns `pending-change`.
 *  - Change vs committed, current matches prior `pending`: promotes
 *    `pending` to `committed`, emits the diff vs the prior committed,
 *    returns `change`.
 *  - Change vs committed, current differs from `pending`: replaces
 *    `pending` with current and returns `pending-change`.
 */
export async function pollPr(prUrl: string): Promise<PrPollResult> {
  const current = await fetchPrSnapshot(prUrl)
  const now = new Date()
  const entry = prStateByUrl.get(prUrl)

  if (!entry) {
    prStateByUrl.set(prUrl, { committed: current, pending: null, lastPolledAt: now })
    return { status: "no-change" }
  }

  const deltaVsCommitted = diffSnapshots(entry.committed, current)
  if (deltaVsCommitted === null) {
    entry.pending = null
    entry.lastPolledAt = now
    return { status: "no-change" }
  }

  if (entry.pending !== null && diffSnapshots(entry.pending, current) === null) {
    const changes = deltaVsCommitted
    entry.committed = current
    entry.pending = null
    entry.lastPolledAt = now
    return { status: "change", changes }
  }

  entry.pending = current
  entry.lastPolledAt = now
  return { status: "pending-change" }
}

/**
 * For tests / future persistence: snapshot the in-memory state.
 */
export function _debugSnapshot(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [url, entry] of prStateByUrl) {
    out[url] = {
      committed_state: entry.committed.state,
      committed_head_sha: entry.committed.head_sha,
      pending_state: entry.pending?.state ?? null,
      lastPolledAt: entry.lastPolledAt.toISOString(),
    }
  }
  return out
}
