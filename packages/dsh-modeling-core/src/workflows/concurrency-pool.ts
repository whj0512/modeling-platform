/** Cancellable FIFO admission for workflow child activations. */
interface Waiter {
  readonly signal: AbortSignal
  readonly resolve: (release: () => void) => void
  readonly reject: (reason: unknown) => void
  readonly abort: () => void
}

/** Admits children only while workflow and Host capacity are available. */
export class ConcurrencyPool {
  private readonly waiters: Waiter[] = []
  private active = 0

  /**
   * Sets the per-workflow limit and current Host headroom.
   * @param maxConcurrency - maximum simultaneous admissions by this pool.
   * @param remaining - current number of additional admissions allowed by the Host.
   */
  constructor(private readonly maxConcurrency: number, private readonly remaining: () => number) {}

  /**
   * Waits for the oldest queued slot and runs one activation.
   * @param signal - cancels a request that has not yet been admitted.
   * @param operation - work that releases the slot only after its own cleanup.
   * @returns the operation result.
   */
  async run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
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
      this.waiters.push({ signal, resolve, reject, abort })
      this.refresh()
    })
    try {
      signal.throwIfAborted()
      return await operation()
    } finally {
      release()
    }
  }

  /** Rechecks admission after an external activation or configuration change. */
  refresh(): void {
    const slots = Math.min(this.maxConcurrency - this.active, this.remaining())
    for (let index = 0; index < slots; index++) {
      const next = this.waiters.shift()
      if (next === undefined) return
      next.signal.removeEventListener('abort', next.abort)
      this.active++
      next.resolve(() => {
        this.active--
        this.refresh()
      })
    }
  }
}
