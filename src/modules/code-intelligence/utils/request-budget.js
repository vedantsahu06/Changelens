/**
 * Per-analysis request budget.
 *
 * Every outgoing Bitbucket HTTP attempt consumes one unit. When the budget
 * is exhausted the caller gets a deterministic error (marked nonRetryable)
 * so retries cannot spin and the collection degrades to partial evidence.
 */

export class RequestBudgetExceededError extends Error {
  constructor(maxRequests, used = maxRequests) {
    super(`Bitbucket request budget exceeded (${used}/${maxRequests}).`);
    this.name = 'RequestBudgetExceededError';
    this.code = 'REQUEST_BUDGET_EXHAUSTED';
    this.nonRetryable = true;
    this.maxRequests = maxRequests;
    this.used = used;
  }
}


export class RequestBudget {
  constructor(maxRequests = 70) {
    const limit = Number(maxRequests);
    this.maxRequests = Number.isFinite(limit)
      ? Math.max(0, Math.floor(limit))
      : 70;
    this.used = 0;
  }

  get remaining() {
    return Math.max(0, this.maxRequests - this.used);
  }

  get exhausted() {
    return this.used >= this.maxRequests;
  }

  consume(count = 1) {
    const amount = Math.max(1, Math.floor(Number(count) || 1));
    if (this.used + amount > this.maxRequests) {
      throw new RequestBudgetExceededError(this.maxRequests, this.used);
    }
    this.used += amount;
    return this.used;
  }

  snapshot() {
    return {
      maxRequests: this.maxRequests,
      requestsUsed: this.used,
      remaining: this.remaining,
      exhausted: this.exhausted
    };
  }
}
