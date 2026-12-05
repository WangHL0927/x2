import { clearTimeout, setTimeout } from 'node:timers';

const cleanupMs = 5_000;
const minimumRequestMs = 1_000;

export const runBudgetReasons = ['run_request_quota', 'run_deadline', 'run_stage_budget'] as const;
export type RunBudgetReason = typeof runBudgetReasons[number];

export class RunBudgetError extends Error {
  readonly code: RunBudgetReason;

  constructor(code: RunBudgetReason) {
    super(code);
    this.code = code;
  }
}

export class RunBudget {
  readonly deadline: number;
  readonly signal: AbortSignal;
  private readonly cancellation = new AbortController();
  private readonly cancelSignal: AbortSignal;
  private readonly timeout = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private requests: number;

  constructor(deadline: number, maxRequests: number, outer: AbortSignal) {
    this.deadline = deadline;
    this.requests = maxRequests;
    this.cancelSignal = AbortSignal.any([outer, this.cancellation.signal]);
    this.signal = AbortSignal.any([this.cancelSignal, this.timeout.signal]);
    this.timer = setTimeout(() => this.timeout.abort(new RunBudgetError('run_deadline')),
      Math.max(0, deadline - Date.now())).unref();
  }

  get remainingRequests() { return this.requests; }

  cancel(reason: unknown) { this.cancellation.abort(reason); }

  close() { clearTimeout(this.timer); }

  checkCancellation() { this.cancelSignal.throwIfAborted(); }

  checkActive() {
    this.checkCancellation();
    if (Date.now() >= this.deadline) throw new RunBudgetError('run_deadline');
    this.signal.throwIfAborted();
  }

  reserve(timeoutMs: number, keep = 0) {
    this.checkActive();
    if (this.requests <= keep) throw new RunBudgetError('run_request_quota');
    const available = this.deadline - Date.now() - cleanupMs;
    if (available < Math.min(timeoutMs, minimumRequestMs)) throw new RunBudgetError('run_deadline');
    this.requests--;
    return Math.min(timeoutMs, available);
  }
}
