import type { Message } from "chat"
import { bot } from "./bot.ts"
import { linearClient } from "./client.ts"

export type QueuedReply = {
  threadId: string
  userResponse: string
  message: Message<unknown>
}

type Waiter = {
  /** Set of threadIds this waiter cares about. `null` = wait on any thread. */
  filter: Set<string> | null
  resolve: (reply: QueuedReply) => void
  reject: (err: Error) => void
}

const sessionsById = new Map<string, QuestionThreadSession>()
const sessionsByThreadId = new Map<string, QuestionThreadSession>()

export function lookupSessionById(sessionId: string): QuestionThreadSession | undefined {
  return sessionsById.get(sessionId)
}

export function lookupSessionByThreadId(threadId: string): QuestionThreadSession | undefined {
  return sessionsByThreadId.get(threadId)
}

export function getOrCreateSession(
  sessionId: string,
  linearChannelId: string,
): QuestionThreadSession {
  const existing = sessionsById.get(sessionId)
  if (existing) return existing

  const session = new QuestionThreadSession({ sessionId, linearChannelId })
  sessionsById.set(sessionId, session)
  return session
}

export class QuestionThreadSession {
  readonly sessionId: string
  private readonly linearChannelId: string
  private readonly openThreads = new Map<string, { resolved: boolean }>()
  private readonly replyQueue: QueuedReply[] = []
  /**
   * Concurrent waiters. Each may filter on a specific set of threadIds (so
   * sub-agents can each wait on the thread they own without one waiter
   * receiving another's reply). FIFO match order: when a reply arrives, the
   * longest-waiting compatible waiter wins.
   */
  private readonly waiters: Waiter[] = []
  private disposed = false

  constructor(params: {
    sessionId: string
    linearChannelId: string
  }) {
    this.sessionId = params.sessionId
    this.linearChannelId = params.linearChannelId
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    sessionsById.delete(this.sessionId)
    for (const threadId of this.openThreads.keys()) {
      sessionsByThreadId.delete(threadId)
    }
    this.openThreads.clear()
    this.replyQueue.length = 0
    while (this.waiters.length > 0) {
      const w = this.waiters.shift()!
      w.reject(new Error("session disposed"))
    }
  }

  async createQuestionThread(content: string): Promise<{ threadId: string }> {
    const sent = await bot.channel(this.linearChannelId).post(content)
    if (!sent.id) throw new Error("channel.post returned no message id")
    // channel.post creates a new root comment on the Linear issue. SentMessage.threadId
    // reports the issue-level thread (where the comment was posted), but for our
    // purposes the "question thread" is the *replies* under this new comment. Construct
    // its threadId in the chat-sdk linear adapter format: linear:{issueId}:c:{commentId}.
    const issueId = this.linearChannelId.replace(/^linear:/, "")
    const threadId = `linear:${issueId}:c:${sent.id}`
    await bot.thread(threadId).subscribe()
    this.openThreads.set(threadId, { resolved: false })
    sessionsByThreadId.set(threadId, this)
    return { threadId }
  }

  async replyQuestionThread(threadId: string, content: string): Promise<void> {
    this.assertOwnsThread(threadId)
    await bot.thread(threadId).post(content)
  }

  async resolveQuestionThread(threadId: string, decisionSummary: string): Promise<void> {
    this.assertOwnsThread(threadId)
    const sent = await bot.thread(threadId).post(decisionSummary)
    if (!sent.id) throw new Error("post returned no message id")
    const linearCommentId = extractLinearCommentId(threadId)
    await linearClient.commentResolve(linearCommentId, { resolvingCommentId: sent.id })
    const entry = this.openThreads.get(threadId)
    if (entry) entry.resolved = true
    sessionsByThreadId.delete(threadId)
    // Any waiter whose filter has been fully resolved would now block
    // forever. Reject those explicitly so the caller surfaces the
    // programming error instead of deadlocking.
    this.rejectWaitersWithNoOpenThreads()
    this.disposeIfAllResolved()
  }

  /**
   * Wait for a reply on one of the listed threads, with a bounded
   * server-side timeout. If `threadIds` is empty or omitted, wait on any
   * open thread in the session. Multiple concurrent `waitQuestionThread`
   * calls per session are supported and resolved in FIFO order — the
   * longest-waiting filter that matches an incoming reply wins;
   * non-matching replies queue until a matching wait registers.
   *
   * Returns a discriminated union:
   *   - `{ status: "reply", ... }` when a user reply arrives within
   *     `maxWaitMs`.
   *   - `{ status: "pending", unresolvedQuestions }` when the wait window
   *     elapses without a matching reply. The still-pending waiter is
   *     removed server-side before the sentinel is returned, so no
   *     orphan accumulates. The caller is expected to re-call immediately
   *     with the same `threadIds`; replies that arrive between calls are
   *     queued and dispatched to the next caller, so the retry is
   *     loss-free.
   *
   * The bounded server timeout exists to stay under the cursor MCP
   * client's per-tool-call timeout (~60s). Without it, a long human
   * delay causes the client to time out and close the HTTP connection;
   * a reply that arrives between client-side timeout and the next retry
   * gets dispatched into a dead socket and is lost.
   *
   * Errors immediately when:
   *   - `threadIds` contains a thread this session never owned.
   *   - After dropping already-resolved threads from the filter, no open
   *     threads remain to wait on.
   */
  async waitQuestionThread(
    threadIds?: string[],
    maxWaitMs: number = 30_000,
  ): Promise<
    | {
        status: "reply"
        threadId: string
        userResponse: string
        unresolvedQuestions: number
      }
    | { status: "pending"; unresolvedQuestions: number }
  > {
    const filter = this.normalizeFilter(threadIds)
    const reply = await this.dequeueOrWait(filter, maxWaitMs)
    if (reply === null) {
      return {
        status: "pending",
        unresolvedQuestions: this.countUnresolvedInFilter(filter),
      }
    }
    try {
      await bot.thread(reply.threadId).createSentMessageFromMessage(reply.message).addReaction("👀")
    } catch (err) {
      console.error("failed to add 👀 reaction:", err)
    }
    return {
      status: "reply",
      threadId: reply.threadId,
      userResponse: reply.userResponse,
      unresolvedQuestions: this.countUnresolvedInFilter(filter),
    }
  }

  enqueueReply(reply: QueuedReply): void {
    if (this.disposed) return
    for (let i = 0; i < this.waiters.length; i++) {
      const w = this.waiters[i]!
      if (!w.filter || w.filter.has(reply.threadId)) {
        this.waiters.splice(i, 1)
        w.resolve(reply)
        return
      }
    }
    this.replyQueue.push(reply)
  }

  /**
   * Normalize the caller-provided threadIds list into a filter:
   *   - empty / undefined  → `null` (wait on any open thread).
   *   - any threadId not owned by this session  → throw (programming error).
   *   - already-resolved threadIds  → silently dropped (the natural race
   *     between sub-agents resolving and another sub-agent's wait call
   *     should not be a hard error).
   *   - all listed threads resolved / no open threads at all  → throw.
   */
  private normalizeFilter(threadIds: string[] | undefined): Set<string> | null {
    if (!threadIds || threadIds.length === 0) {
      if (this.countUnresolved() === 0) {
        throw new Error("no open question threads to wait on")
      }
      return null
    }
    const kept = new Set<string>()
    for (const tid of threadIds) {
      const entry = this.openThreads.get(tid)
      if (!entry) {
        const owner = lookupSessionByThreadId(tid)
        if (!owner) throw new Error(`unknown threadId: ${tid}`)
        if (owner !== this) {
          throw new Error(`thread ${tid} not owned by this session`)
        }
        // Owner is this session but not in openThreads — should not happen.
        throw new Error(`unknown threadId: ${tid}`)
      }
      if (!entry.resolved) kept.add(tid)
    }
    if (kept.size === 0) {
      throw new Error(
        "no open question threads in the requested filter (all listed threads are already resolved or no threads were provided that this session still owns)",
      )
    }
    return kept
  }

  private async dequeueOrWait(
    filter: Set<string> | null,
    maxWaitMs: number,
  ): Promise<QueuedReply | null> {
    const idx = this.replyQueue.findIndex(
      (r) => !filter || filter.has(r.threadId),
    )
    if (idx >= 0) {
      const [queued] = this.replyQueue.splice(idx, 1)
      return queued!
    }
    return new Promise<QueuedReply | null>((resolve, reject) => {
      const waiter: Waiter = {
        filter,
        resolve: (reply) => {
          clearTimeout(timer)
          resolve(reply)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      }
      this.waiters.push(waiter)
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(waiter)
        if (i >= 0) this.waiters.splice(i, 1)
        resolve(null)
      }, maxWaitMs)
    })
  }

  private rejectWaitersWithNoOpenThreads(): void {
    // Iterate in reverse so splice doesn't shift indexes underneath us.
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const w = this.waiters[i]!
      if (!w.filter) continue // wait-on-any is fine as long as the session has any thread
      const stillOpen = [...w.filter].some((tid) => {
        const entry = this.openThreads.get(tid)
        return entry && !entry.resolved
      })
      if (!stillOpen) {
        this.waiters.splice(i, 1)
        w.reject(
          new Error(
            "all threads in your wait filter have been resolved; nothing to wait for",
          ),
        )
      }
    }
  }

  private countUnresolved(): number {
    let n = 0
    for (const entry of this.openThreads.values()) if (!entry.resolved) n++
    return n
  }

  private countUnresolvedInFilter(filter: Set<string> | null): number {
    if (!filter) return this.countUnresolved()
    let n = 0
    for (const tid of filter) {
      const entry = this.openThreads.get(tid)
      if (entry && !entry.resolved) n++
    }
    return n
  }

  private disposeIfAllResolved(): void {
    if (this.openThreads.size > 0 && this.countUnresolved() === 0) {
      this.dispose()
    }
  }

  private assertOwnsThread(threadId: string): void {
    const entry = this.openThreads.get(threadId)
    if (entry) {
      if (entry.resolved) throw new Error(`thread ${threadId} already resolved`)
      return
    }

    const owner = lookupSessionByThreadId(threadId)
    if (!owner) throw new Error(`unknown threadId: ${threadId}`)
    if (owner !== this) {
      throw new Error(`thread ${threadId} not owned by this session`)
    }

    throw new Error(`unknown threadId: ${threadId}`)
  }
}

function extractLinearCommentId(threadId: string): string {
  const match = /^linear:[^:]+:c:(.+)$/.exec(threadId)
  if (!match?.[1]) throw new Error(`cannot extract Linear comment ID from thread "${threadId}"`)
  return match[1]
}
