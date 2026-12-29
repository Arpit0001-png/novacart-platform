const test = require('node:test');
const assert = require('node:assert/strict');

const { hashPassword, verifyPassword, signJwt, verifyJwt } = require('../src/utils/crypto');
const { LruCache } = require('../src/services/cache');
const { CircuitBreaker } = require('../src/services/circuitBreaker');
const { RateLimiter } = require('../src/middleware/security');
const { MetricsCollector } = require('../src/services/metrics');

test('Password hashing uses unique random salt and verifies in constant time', () => {
  const hashA = hashPassword('NovaCart@2026');
  const hashB = hashPassword('NovaCart@2026');
  assert.notEqual(hashA, hashB);
  assert.equal(verifyPassword('NovaCart@2026', hashA), true);
  assert.equal(verifyPassword('WrongPass', hashA), false);
});

test('JWT signing rejects tampered tokens and expired tokens', () => {
  const secret = 'test-secret-key';
  const token = signJwt({ sub: 1, role: 'admin' }, secret, 60);
  const verified = verifyJwt(token, secret);
  assert.equal(verified.sub, 1);
  assert.equal(verified.role, 'admin');

  const tampered = token.slice(0, -4) + 'XXXX';
  assert.equal(verifyJwt(tampered, secret), null);

  const expired = signJwt({ sub: 1, role: 'admin' }, secret, -5);
  assert.equal(verifyJwt(expired, secret), null);
});

test('LruCache enforces capacity eviction, TTL expiry, and prefix invalidation', async () => {
  const cache = new LruCache({ maxEntries: 2, ttlMs: 100 });
  cache.set('products:p1', { id: 1 });
  cache.set('products:p2', { id: 2 });
  assert.deepEqual(cache.get('products:p1'), { id: 1 }); // marks p1 most recent
  cache.set('orders:o1', { id: 9 }); // evicts p2
  assert.equal(cache.get('products:p2'), null);
  assert.equal(cache.evictions, 1);

  cache.invalidatePrefix('products:');
  assert.equal(cache.get('products:p1'), null);
  assert.deepEqual(cache.get('orders:o1'), { id: 9 });

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(cache.get('orders:o1'), null);
});

test('CircuitBreaker opens after threshold failures and recovers in half-open state', async () => {
  const breaker = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 40 });
  await assert.rejects(() => breaker.execute(async () => { throw new Error('boom1'); }));
  assert.equal(breaker.state, 'CLOSED');
  await assert.rejects(() => breaker.execute(async () => { throw new Error('boom2'); }));
  assert.equal(breaker.state, 'OPEN');

  await assert.rejects(
    () => breaker.execute(async () => 'ok'),
    (err) => err.code === 'CIRCUIT_OPEN' && err.statusCode === 503
  );

  await new Promise((r) => setTimeout(r, 50));
  const recovered = await breaker.execute(async () => 'recovered');
  assert.equal(recovered, 'recovered');
  assert.equal(breaker.state, 'CLOSED');
});

test('RateLimiter blocks bursts above configured window threshold', () => {
  const limiter = new RateLimiter({ windowMs: 1000, maxRequests: 2 });
  assert.equal(limiter.check('10.0.0.1').allowed, true);
  assert.equal(limiter.check('10.0.0.1').allowed, true);
  const blocked = limiter.check('10.0.0.1');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
});

test('MetricsCollector computes percentiles and triggers SLO alerts accurately', () => {
  const metrics = new MetricsCollector();
  for (let i = 1; i <= 20; i++) {
    metrics.onRequestEnd({
      endpoint: '/api/v1/products',
      method: 'GET',
      statusCode: i === 20 ? 500 : 200,
      latencyMs: i * 10,
      dbMs: i * 2,
      cacheHit: i % 2 === 0,
      mode: 'optimized',
      bytesSent: 1024,
      bytesSaved: 512
    });
  }
  const summary = metrics.summarize({ mode: 'optimized' });
  assert.equal(summary.window.p95Ms, 190);
  assert.equal(summary.window.errorRatePct, 5);
  assert.equal(summary.sloCompliance.latencyMet, false);
  assert.equal(summary.sloCompliance.errorRateMet, false);
  assert.ok(summary.alerts.some((a) => a.rule === 'HighP95Latency'));
  assert.ok(summary.alerts.some((a) => a.rule === 'HighErrorRate'));
});
