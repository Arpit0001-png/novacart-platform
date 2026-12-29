/**
 * Circuit Breaker protecting downstream payment/fulfillment integrations from cascading failures.
 */
class CircuitBreaker {
  constructor({ name = 'payment-gateway', failureThreshold = 5, resetTimeoutMs = 15000 } = {}) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.state = 'CLOSED'; // CLOSED | OPEN | HALF_OPEN
    this.failures = 0;
    this.lastFailureAt = 0;
    this.successCount = 0;
    this.rejectedCount = 0;
  }

  async execute(fn) {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailureAt >= this.resetTimeoutMs) {
        this.state = 'HALF_OPEN';
      } else {
        this.rejectedCount += 1;
        const err = new Error(`Circuit breaker "${this.name}" is OPEN; failing fast to protect upstream capacity.`);
        err.code = 'CIRCUIT_OPEN';
        err.statusCode = 503;
        throw err;
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure();
      throw err;
    }
  }

  onSuccess() {
    this.failures = 0;
    this.state = 'CLOSED';
    this.successCount += 1;
  }

  onFailure() {
    this.failures += 1;
    this.lastFailureAt = Date.now();
    if (this.failures >= this.failureThreshold) {
      this.state = 'OPEN';
    }
  }

  status() {
    return {
      name: this.name,
      state: this.state,
      failures: this.failures,
      failureThreshold: this.failureThreshold,
      successCount: this.successCount,
      rejectedCount: this.rejectedCount
    };
  }
}

module.exports = { CircuitBreaker };
