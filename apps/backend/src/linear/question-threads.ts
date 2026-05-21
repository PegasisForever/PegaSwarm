import type { Message } from "chat"
import { bot } from "./bot.ts"
import { linearClient } from "./client.ts"

export type QueuedReply = {
  threadId: string
  userResponse: string
  message: Message<unknown>
}

type Waiter = {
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
  private waiter: Waiter | null = null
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
    if (this.waiter) {
      this.waiter.reject(new Error("session disposed"))
      this.waiter = null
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
    this.disposeIfAllResolved()
  }

  async waitQuestionThread(): Promise<{
    threadId: string
    userResponse: string
    unresolvedQuestions: number
  }> {
    const reply = await this.dequeueOrWait()
    try {
      await bot.thread(reply.threadId).createSentMessageFromMessage(reply.message).addReaction("👀")
    } catch (err) {
      console.error("failed to add 👀 reaction:", err)
    }
    return {
      threadId: reply.threadId,
      userResponse: reply.userResponse,
      unresolvedQuestions: this.countUnresolved(),
    }
  }

  enqueueReply(reply: QueuedReply): void {
    if (this.disposed) return
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w.resolve(reply)
      return
    }
    this.replyQueue.push(reply)
  }

  private async dequeueOrWait(): Promise<QueuedReply> {
    const queued = this.replyQueue.shift()
    if (queued) return queued
    if (this.countUnresolved() === 0) {
      throw new Error("no open question threads to wait on")
    }
    if (this.waiter) throw new Error("waitQuestionThread already in progress")
    return new Promise<QueuedReply>((resolve, reject) => {
      this.waiter = { resolve, reject }
    })
  }

  private countUnresolved(): number {
    let n = 0
    for (const entry of this.openThreads.values()) if (!entry.resolved) n++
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
