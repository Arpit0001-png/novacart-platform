const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { performance } = require('node:perf_hooks');
const { createApp } = require('../src/app');

function httpGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      let bytes = 0;
      res.on('data', (chunk) => {
        bytes += chunk.length;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          bytes,
          cache: res.headers['x-cache'] || 'NONE',
          encoding: res.headers['content-encoding'] || 'identity'
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function runPhase(baseUrl, { totalRequests, concurrency, acceptGzip }) {
  const latencies = [];
  let bytesTransferred = 0;
  let cacheHits = 0;
  let errors = 0;
  const categories = ['', 'Electronics', 'Cloud Hardware', 'Accessories'];
  const start = performance.now();

  const worker = async (idx) => {
    const cat = categories[idx % categories.length];
    const url = `${baseUrl}/api/v1/products?category=${encodeURIComponent(cat)}&limit=12`;
    const t0 = performance.now();
    try {
      const res = await httpGet(url, acceptGzip ? { 'Accept-Encoding': 'gzip' } : {});
      bytesTransferred += res.bytes;
      if (res.cache === 'HIT') cacheHits += 1;
      if (res.status >= 400) errors += 1;
    } catch {
      errors += 1;
    }
    latencies.push(performance.now() - t0);
  };

  for (let i = 0; i < totalRequests; i += concurrency) {
    const batch = [];
    for (let j = 0; j < concurrency && i + j < totalRequests; j++) {
      batch.push(worker(i + j));
    }
    await Promise.all(batch);
  }

  const wallMs = performance.now() - start;
  latencies.sort((a, b) => a - b);
  return {
    totalRequests,
    concurrency,
    wallTimeMs: Number(wallMs.toFixed(2)),
    rps: Number(((totalRequests / wallMs) * 1000).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    bytesTransferred,
    avgBytesPerResponse: Math.round(bytesTransferred / totalRequests),
    cacheHitRatePct: Number(((cacheHits / totalRequests) * 100).toFixed(1)),
    errorRatePct: Number(((errors / totalRequests) * 100).toFixed(2))
  };
}

async function main() {
  const app = createApp({
    dbPath: ':memory:',
    port: 0,
    logSilent: true,
    rateLimitMax: 10000
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Warm up runtime JIT
    await runPhase(baseUrl, { totalRequests: 20, concurrency: 5, acceptGzip: true });

    // 1. Baseline Mode (no cache, unindexed JS scan, uncompressed)
    app.state.optimizationMode = 'baseline';
    app.cache.clear();
    const baseline = await runPhase(baseUrl, { totalRequests: 240, concurrency: 20, acceptGzip: false });

    // 2. Optimized Mode (indexed SQLite WAL, LRU TTL cache, gzip compression)
    app.state.optimizationMode = 'optimized';
    app.cache.clear();
    const optimized = await runPhase(baseUrl, { totalRequests: 240, concurrency: 20, acceptGzip: true });

    // 3. 2x Unexpected Traffic Spike under Optimized Mode (40 concurrent workers, 480 requests)
    const spike2x = await runPhase(baseUrl, { totalRequests: 480, concurrency: 40, acceptGzip: true });

    const p95ReductionPct = Number(
      (((baseline.p95Ms - optimized.p95Ms) / Math.max(baseline.p95Ms, 0.01)) * 100).toFixed(1)
    );
    const bandwidthReductionPct = Number(
      (((baseline.bytesTransferred - optimized.bytesTransferred) / Math.max(baseline.bytesTransferred, 1)) * 100).toFixed(1)
    );
    const rpsGainPct = Number(
      (((optimized.rps - baseline.rps) / Math.max(baseline.rps, 0.1)) * 100).toFixed(1)
    );

    const report = {
      generatedAt: new Date().toISOString(),
      environment: { node: process.version, platform: process.platform, arch: process.arch },
      baseline,
      optimized,
      spike2x,
      improvements: {
        p95LatencyReductionPct: p95ReductionPct,
        bandwidthReductionPct,
        throughputGainPct: rpsGainPct
      }
    };

    const outDir = path.resolve(__dirname, '..', 'benchmarks');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'latest-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
