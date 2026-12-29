/**
 * Dynamically loaded Operations & Performance Telemetry Console.
 */
export async function renderOpsConsole({ container, token, apiFetch, escapeHtml }) {
  const summary = await apiFetch('/api/v1/telemetry/summary');

  let auditLogs = [];
  if (token) {
    try {
      const logRes = await apiFetch('/api/v1/ops/audit-logs');
      auditLogs = logRes.logs || [];
    } catch {
      auditLogs = [];
    }
  }

  const s = summary;
  const p95Pct = Math.min(100, Math.round((s.window.p95Ms / Math.max(s.slos.p95LatencyTargetMs, 1)) * 100));
  const hitPct = s.cache ? Math.min(100, Math.round(s.cache.hitRatePct)) : 0;

  const alertsHtml =
    s.alerts.length === 0
      ? '<span class="pill pill-ok">SLOs Healthy &mdash; Zero Active Alerts</span>'
      : s.alerts
          .map(
            (a) =>
              `<div class="pill ${a.severity === 'critical' ? 'pill-danger' : 'pill-warn'}">${escapeHtml(a.rule)}: ${escapeHtml(a.message)}</div>`
          )
          .join(' ');

  const recentRows = s.recentRequests
    .map(
      (r) => `
      <tr>
        <td class="mono">${escapeHtml(r.method)}</td>
        <td class="mono">${escapeHtml(r.endpoint)}</td>
        <td class="num">${r.statusCode}</td>
        <td class="num">${r.latencyMs} ms</td>
        <td class="num">${r.dbMs} ms</td>
        <td><span class="pill ${r.cacheHit ? 'pill-ok' : 'pill-neutral'}">${r.cacheHit ? 'HIT' : 'MISS'}</span></td>
        <td>${escapeHtml(r.mode)}</td>
      </tr>`
    )
    .join('');

  const auditRows =
    auditLogs.length === 0
      ? '<tr><td colspan="4">Sign in as Ops Engineer or Admin to view security &amp; operational audit trail.</td></tr>'
      : auditLogs
          .slice(0, 12)
          .map(
            (l) => `
            <tr>
              <td class="mono">${escapeHtml(l.created_at)}</td>
              <td>${escapeHtml(l.actor_email || 'anonymous')} (${escapeHtml(l.actor_role || '-')})</td>
              <td class="mono"><strong>${escapeHtml(l.action)}</strong></td>
              <td class="mono">${escapeHtml(l.resource)}</td>
            </tr>`
          )
          .join('');

  container.innerHTML = `
    <div class="kpi-grid">
      <article class="kpi-card">
        <span class="kpi-label">API p95 Latency (Target &le; ${s.slos.p95LatencyTargetMs} ms)</span>
        <strong class="kpi-value">${s.window.p95Ms} ms</strong>
        <div class="slo-meter"><div class="slo-meter-fill ${s.sloCompliance.latencyMet ? '' : 'warn'}" style="inline-size: ${p95Pct}%"></div></div>
        <span class="pill ${s.sloCompliance.latencyMet ? 'pill-ok' : 'pill-danger'}">
          p50: ${s.window.p50Ms} ms &middot; p99: ${s.window.p99Ms} ms
        </span>
      </article>
      <article class="kpi-card">
        <span class="kpi-label">Availability (Target &ge; ${s.slos.availabilityTargetPct}%)</span>
        <strong class="kpi-value">${s.window.availabilityPct}%</strong>
        <div class="slo-meter"><div class="slo-meter-fill" style="inline-size: ${s.window.availabilityPct}%"></div></div>
        <span class="pill ${s.sloCompliance.availabilityMet ? 'pill-ok' : 'pill-danger'}">
          5xx Rate: ${s.window.errorRatePct}% &middot; Total: ${s.totals.requests}
        </span>
      </article>
      <article class="kpi-card">
        <span class="kpi-label">LRU Cache Hit Ratio</span>
        <strong class="kpi-value">${s.cache ? s.cache.hitRatePct : 0}%</strong>
        <div class="slo-meter"><div class="slo-meter-fill" style="inline-size: ${hitPct}%"></div></div>
        <span class="pill pill-neutral">
          Hits: ${s.cache ? s.cache.hits : 0} &middot; Misses: ${s.cache ? s.cache.misses : 0}
        </span>
      </article>
      <article class="kpi-card">
        <span class="kpi-label">DB Query p95 &amp; Footprint</span>
        <strong class="kpi-value">${s.window.dbP95Ms} ms</strong>
        <div class="slo-meter"><div class="slo-meter-fill" style="inline-size: ${Math.min(100, Math.round((s.window.dbP95Ms / 25) * 100))}%"></div></div>
        <span class="pill ${s.sloCompliance.dbLatencyMet ? 'pill-ok' : 'pill-warn'}">
          RSS: ${s.resources.rssMb} MB &middot; Saved: ${(s.totals.bytesSavedCompression / 1024).toFixed(1)} KB
        </span>
      </article>
    </div>

    <div class="panel-card">
      <h2>SLO Health &amp; Payment Circuit Breaker (${escapeHtml(s.circuitBreaker ? s.circuitBreaker.state : 'CLOSED')})</h2>
      <div>${alertsHtml}</div>
    </div>

    <div id="benchmark-output" class="panel-card hidden"></div>

    <div class="panel-card">
      <h2>Recent Request Trace (RED Telemetry)</h2>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Method</th>
              <th scope="col">Endpoint</th>
              <th scope="col">Status</th>
              <th scope="col">Latency</th>
              <th scope="col">DB Time</th>
              <th scope="col">Cache</th>
              <th scope="col">Mode</th>
            </tr>
          </thead>
          <tbody>${recentRows || '<tr><td colspan="7">No requests recorded yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>

    <div class="panel-card">
      <h2>Security &amp; Operations Audit Trail</h2>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th scope="col">Timestamp</th>
              <th scope="col">Actor</th>
              <th scope="col">Action</th>
              <th scope="col">Resource</th>
            </tr>
          </thead>
          <tbody>${auditRows}</tbody>
        </table>
      </div>
    </div>
  `;

  return s;
}

export function renderBenchmarkCard(targetEl, report) {
  targetEl.classList.remove('hidden');
  targetEl.innerHTML = `
    <h2>Live Before vs. After Benchmark (${report.baseline.iterations} concurrent catalog queries)</h2>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th scope="col">Metric</th>
            <th scope="col">Baseline Mode</th>
            <th scope="col">Optimized Mode</th>
            <th scope="col">Measured Delta</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>p95 Query Latency</td>
            <td class="num">${report.baseline.p95Ms} ms</td>
            <td class="num">${report.optimized.p95Ms} ms</td>
            <td><strong>${report.delta.p95LatencyReductionPct}% faster</strong></td>
          </tr>
          <tr>
            <td>Throughput</td>
            <td class="num">${report.baseline.throughputOpsPerSec} ops/s</td>
            <td class="num">${report.optimized.throughputOpsPerSec} ops/s</td>
            <td><strong>+${report.delta.throughputGainPct}%</strong></td>
          </tr>
          <tr>
            <td>Average DB Time</td>
            <td class="num">${report.baseline.avgDbMs} ms</td>
            <td class="num">${report.optimized.avgDbMs} ms</td>
            <td><strong>${report.optimized.cacheHitRatePct}% Cache Hit Rate</strong></td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}
