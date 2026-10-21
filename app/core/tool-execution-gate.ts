/** FIFO read batches with exclusive barriers for stateful or unclassified tools. */
export class ToolExecutionGate {
  private pending: { parallel: boolean; start: () => void }[] = [];
  private running = 0;
  private exclusive = false;
  private closed = false;
  private jobs = new Set<Promise<unknown>>();
  private readonly limit: number;
  constructor(limit = 4) { this.limit = limit; }

  run<T>(parallel: boolean, execute: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Tool invocation already finished"));
    const job = new Promise<T>((resolve, reject) => {
      this.pending.push({ parallel, start: () => {
        this.running++;
        this.exclusive = !parallel;
        void Promise.resolve().then(execute).then(resolve, reject).finally(() => {
          this.running--;
          this.exclusive = false;
          this.pump();
        });
      } });
    });
    this.jobs.add(job);
    void job.then(() => this.jobs.delete(job), () => this.jobs.delete(job));
    this.pump();
    return job;
  }

  private pump(): void {
    while (!this.exclusive && this.running < this.limit && this.pending.length) {
      if (!this.pending[0].parallel && this.running > 0) return;
      this.pending.shift()!.start();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.jobs]);
  }
}
