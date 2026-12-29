/**
 * Real-time SLO & RED/USE telemetry collector tracking latency percentiles, throughput,
 * error rates, cache hits, DB time, and resource saturation across Baseline vs Optimized modes.
 */
class MetricsCollector {
  constructor({ maxWindow = 2000 } = {}) {
    this.maxWindow = maxWindow;
    this.samples = [];
    this.activeRequests = 0;
    this.peakConcurrency = 0;
    this.totalRequests = 0;
    this.total5xx = 0;
    this.total4xx = 0;
    this.totalBytesSaved = 0;
    this.startedAt = Date.now();
    this.slos = {
      availabilityTargetPct: 99.9,
      p95LatencyTargetMs: 150,
      errorRateMaxPct: 1.0,
      dbP95TargetMs: 25
    };
  }

  onRequestStart() {
    this.activeRequests += 1;
    if (this.activeRequests > this.peakConcurrency) {
      this.peakConcurrency = this.activeRequests;
    }
  }

  onRequestEnd(sample) {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    this.totalRequests += 1;
    if (sample.statusCode >= 500) this.total5xx += 1;
    else if (sample.statusCode >= 400) this.total4xx += 1;
    if (sample.bytesSaved > 0) this.totalBytesSaved += sample.bytesSaved;

    this.samples.push({
      ts: Date.now(),
      endpoint: sample.endpoint,
      method: sample.method,
      statusCode: sample.statusCode,
      latencyMs: Number(sample.latencyMs.toFixed(2)),
      dbMs: Number((sample.dbMs || 0).toFixed(2)),
      cacheHit: Boolean(sample.cacheHit),
      mode: sample.mode,
      bytesSent: sample.bytesSent || 0
    });

    if (this.samples.length > this.maxWindow) {
      this.samples.shift();
    }
  }

  static percentile(sortedAsc, p) {
    if (sortedAsc.length === 0) return 0;
    const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
    return Number(sortedAsc[idx].toFixed(2));
  }

  summarize({ mode, cacheStats, circuitStatus } = {}) {
    const now = Date.now();
    const last60s = this.samples.filter((s) => now - s.ts <= 60000);
    const windowSamples = this.samples;

    const latencies = windowSamples.map((s) => s.latencyMs).sort((a, b) => a - b);
    const dbLatencies = windowSamples.map((s) => s.dbMs).sort((a, b) => a - b);
    const window5xx = windowSamples.filter((s) => s.statusCode >= 500).length;
    const window4xx = windowSamples.filter((s) => s.statusCode >= 400 && s.statusCode < 500).length;
    const count = windowSamples.length;

    const p50Ms = MetricsCollector.percentile(latencies, 50);
    const p95Ms = MetricsCollector.percentile(latencies, 95);
    const p99Ms = MetricsCollector.percentile(latencies, 99);
    const dbP95Ms = MetricsCollector.percentile(dbLatencies, 95);

    const errorRatePct = count === 0 ? 0 : Number(((window5xx / count) * 100).toFixed(2));
    const availabilityPct = count === 0 ? 100 : Number((100 - errorRatePct).toFixed(2));
    const rps60s = Number((last60s.length / 60).toFixed(2));
    const mem = process.memoryUsage();

    const alerts = [];
    if (p95Ms > this.slos.p95LatencyTargetMs) {
      alerts.push({
        severity: 'warning',
        rule: 'HighP95Latency',
        message: `p95 latency (${p95Ms} ms) exceeds SLO target (${this.slos.p95LatencyTargetMs} ms).`
      });
    }
    if (errorRatePct > this.slos.errorRateMaxPct) {
      alerts.push({
        severity: 'critical',
        rule: 'HighErrorRate',
        message: `5xx error rate (${errorRatePct}%) exceeds SLO threshold (${this.slos.errorRateMaxPct}%).`
      });
    }
    if (dbP95Ms > this.slos.dbP95TargetMs) {
      alerts.push({
        severity: 'warning',
        rule: 'DatabaseLatencyDegraded',
        message: `DB query p95 (${dbP95Ms} ms) exceeds ${this.slos.dbP95TargetMs} ms target.`
      });
    }
    if (circuitStatus && circuitStatus.state !== 'CLOSED') {
      alerts.push({
        severity: 'critical',
        rule: 'CircuitBreakerOpen',
        message: `Upstream breaker "${circuitStatus.name}" is ${circuitStatus.state}.`
      });
    }

    return {
      mode: mode || 'optimized',
      uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
      totals: {
        requests: this.totalRequests,
        errors5xx: this.total5xx,
        errors4xx: this.total4xx,
        bytesSavedCompression: this.totalBytesSaved
      },
      window: {
        sampleSize: count,
        rps60s,
        activeConcurrency: this.activeRequests,
        peakConcurrency: this.peakConcurrency,
        p50Ms,
        p95Ms,
        p99Ms,
        dbP95Ms,
        errorRatePct,
        availabilityPct,
        clientErrorRatePct: count === 0 ? 0 : Number(((window4xx / count) * 100).toFixed(2))
      },
      slos: this.slos,
      sloCompliance: {
        availabilityMet: availabilityPct >= this.slos.availabilityTargetPct,
        latencyMet: p95Ms <= this.slos.p95LatencyTargetMs,
        errorRateMet: errorRatePct <= this.slos.errorRateMaxPct,
        dbLatencyMet: dbP95Ms <= this.slos.dbP95TargetMs
      },
      cache: cacheStats || null,
      circuitBreaker: circuitStatus || null,
      resources: {
        rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
        heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
        heapTotalMb: Number((mem.heapTotal / (1024 * 1024)).toFixed(1))
      },
      alerts,
      recentRequests: windowSamples.slice(-15).reverse()
    };
  }

  toPrometheusText({ mode, cacheStats } = {}) {
    const s = this.summarize({ mode, cacheStats });
    const lines = [
      '# HELP novacart_http_requests_total Total HTTP requests processed',
      '# TYPE novacart_http_requests_total counter',
      `novacart_http_requests_total{mode="${s.mode}"} ${s.totals.requests}`,
      '# HELP novacart_http_errors_5xx_total Total 5xx server errors',
      '# TYPE novacart_http_errors_5xx_total counter',
      `novacart_http_errors_5xx_total{mode="${s.mode}"} ${s.totals.errors5xx}`,
      '# HELP novacart_http_latency_ms HTTP request latency percentiles',
      '# TYPE novacart_http_latency_ms gauge',
      `novacart_http_latency_ms{quantile="0.50"} ${s.window.p50Ms}`,
      `novacart_http_latency_ms{quantile="0.95"} ${s.window.p95Ms}`,
      `novacart_http_latency_ms{quantile="0.99"} ${s.window.p99Ms}`,
      '# HELP novacart_db_query_p95_ms Database query p95 latency in ms',
      '# TYPE novacart_db_query_p95_ms gauge',
      `novacart_db_query_p95_ms ${s.window.dbP95Ms}`,
      '# HELP novacart_cache_hit_ratio_pct Cache hit ratio percentage',
      '# TYPE novacart_cache_hit_ratio_pct gauge',
      `novacart_cache_hit_ratio_pct ${s.cache ? s.cache.hitRatePct : 0}`,
      '# HELP novacart_process_rss_mb Process resident set size in MB',
      '# TYPE novacart_process_rss_mb gauge',
      `novacart_process_rss_mb ${s.resources.rssMb}`
    ];
    return lines.join('\n') + '\n';
  }
}

module.exports = { MetricsCollector };
