/**
 * Fetching that follows events. However often something is asked for, one request is under way at
 * a time and they start at least ``gapMs`` apart; whatever was asked for meanwhile is covered by
 * one more. (Cancelling the request under way whenever something changed would, in a market that
 * changes faster than the network answers, never finish one.)
 */
export class Follower {
  private wanted = false;
  private busy = false;
  private stopped = false;
  private startedAt = Number.NEGATIVE_INFINITY;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly work: () => Promise<void>,
    private readonly gapMs: number,
    /** How long after a failure to try again. */
    private readonly retryMs: number,
  ) {}

  request(): void {
    this.wanted = true;
    this.next(this.startedAt + this.gapMs - Date.now());
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private next(wait: number): void {
    if (this.stopped || this.busy || !this.wanted) return;
    clearTimeout(this.timer);
    if (wait <= 0) void this.run();
    else this.timer = setTimeout(() => void this.run(), wait);
  }

  private async run(): Promise<void> {
    this.wanted = false;
    this.busy = true;
    this.startedAt = Date.now();
    let wait = this.gapMs;
    try {
      await this.work();
    } catch {
      this.wanted = true;
      wait = this.retryMs;
    }
    this.busy = false;
    this.next(this.startedAt + wait - Date.now());
  }
}
