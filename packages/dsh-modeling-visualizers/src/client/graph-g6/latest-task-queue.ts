/** Serialize G6 writes while retaining only the latest pending view. */
export class LatestTaskQueue {
  private pending = false
  private running = false
  private disposed = false

  constructor(private readonly draw: () => Promise<void>, private readonly report: (error: unknown) => void) {}

  request = () => {
    if (this.disposed) return
    this.pending = true
    if (!this.running) void this.flush().catch(this.report)
  }

  private async flush() {
    this.running = true
    try {
      while (this.pending && !this.disposed) {
        this.pending = false
        await this.draw()
      }
    } finally {
      this.running = false
    }
  }

  dispose() {
    this.disposed = true
  }
}
