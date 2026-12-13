/** Cancellable FIFO admission shared across workflow runs for project and Host session limits. */
import type { ProjectId } from '@modeling/dsh-modeling-protocol'

interface Waiter {
  readonly projectId: ProjectId
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly resolve: (release: () => void) => void
  readonly reject: (reason: unknown) => void
  readonly abort: () => void
}

/** Coordinates child admissions across concurrent runs within per-project and per-session quotas. */
export class ConcurrencyPool {
  private readonly waiters: Waiter[] = []
  private readonly projectActive = new Map<string, number>()
  private readonly sessionPending = new Map<string, number>()

  /**
   * Sets the per-project concurrency cap and live Host session headroom callback.
   * @param maxConcurrency - maximum simultaneous workflow child admissions per project.
   * @param remaining - current additional native child admissions available in a Root Session.
   */
  constructor(
    private readonly maxConcurrency: (projectId: ProjectId) => number,
    private readonly remaining: (sessionId: string) => number,
  ) {}

  /**
   * Waits for an eligible FIFO slot scoped to the owning project and Root Session.
   * @param projectId - project sharing the workflow concurrency cap.
   * @param sessionId - Root Session sharing native subagent headroom.
   * @param signal - cancels a request that has not yet been admitted.
   * @param operation - work that releases the slot only after its own cleanup.
   * @returns the operation result.
   */
  async run<T>(projectId: ProjectId, sessionId: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const release = await new Promise<() => void>((resolve, reject) => {
      const abort = () => {
        const index = this.waiters.findIndex(waiter => waiter.abort === abort)
        if (index < 0) return
        this.waiters.splice(index, 1)
        reject(new Error('Child activation was cancelled before admission', { cause: signal.reason }))
        this.refresh()
      }
      signal.addEventListener('abort', abort, { once: true })
      this.waiters.push({ projectId, sessionId, signal, resolve, reject, abort })
      this.refresh()
    })
    let pendingClaimed = false
    const clearPending = () => {
      if (pendingClaimed) return
      pendingClaimed = true
      const next = (this.sessionPending.get(sessionId) ?? 1) - 1
      if (next <= 0) this.sessionPending.delete(sessionId)
      else this.sessionPending.set(sessionId, next)
    }
    try {
      signal.throwIfAborted()
      clearPending()
      return await operation()
    } finally {
      clearPending()
      release()
    }
  }

  /** Rechecks queued admissions after child settlement or Host quota updates. */
  refresh(): void {
    const blockedProjects = new Set<string>()
    const blockedSessions = new Set<string>()
    const sessionBudget = new Map<string, number>()
    let index = 0
    while (index < this.waiters.length) {
      const waiter = this.waiters[index]
      if (waiter === undefined) break
      const currentProject = this.projectActive.get(waiter.projectId) ?? 0
      if (blockedProjects.has(waiter.projectId) || currentProject >= this.maxConcurrency(waiter.projectId)) {
        blockedProjects.add(waiter.projectId)
        index++
        continue
      }
      let budget = sessionBudget.get(waiter.sessionId)
      if (budget === undefined) {
        budget = this.remaining(waiter.sessionId) - (this.sessionPending.get(waiter.sessionId) ?? 0)
        sessionBudget.set(waiter.sessionId, budget)
      }
      if (blockedSessions.has(waiter.sessionId) || budget <= 0) {
        blockedSessions.add(waiter.sessionId)
        index++
        continue
      }
      this.waiters.splice(index, 1)
      waiter.signal.removeEventListener('abort', waiter.abort)
      this.projectActive.set(waiter.projectId, currentProject + 1)
      this.sessionPending.set(waiter.sessionId, (this.sessionPending.get(waiter.sessionId) ?? 0) + 1)
      sessionBudget.set(waiter.sessionId, budget - 1)
      waiter.resolve(() => {
        const next = (this.projectActive.get(waiter.projectId) ?? 1) - 1
        if (next <= 0) this.projectActive.delete(waiter.projectId)
        else this.projectActive.set(waiter.projectId, next)
        this.refresh()
      })
    }
  }
}
