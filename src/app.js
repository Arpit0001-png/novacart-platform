const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

const { loadConfig } = require('./config');
const { openDatabase } = require('./db/database');
const { seedDatabase } = require('./db/seed');
const { StructuredLogger } = require('./utils/logger');
const { LruCache } = require('./services/cache');
const { CircuitBreaker } = require('./services/circuitBreaker');
const { MetricsCollector } = require('./services/metrics');
const { applySecurityHeaders, RateLimiter } = require('./middleware/security');
const { sendResponse, sendError } = require('./utils/http');
const { createApiHandler } = require('./routes/api');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

/**
 * Builds the HTTP server, database, caches, telemetry, and middleware pipeline.
 */
function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const logger = new StructuredLogger({ silent: config.logSilent });
  const db = openDatabase(config.dbPath);
  seedDatabase(db);

  const cache = new LruCache({
    maxEntries: config.cacheMaxEntries,
    ttlMs: config.cacheTtlMs
  });
  const circuitBreaker = new CircuitBreaker({
    name: 'payment-gateway',
    failureThreshold: 5,
    resetTimeoutMs: 15000
  });
  const metrics = new MetricsCollector({ maxWindow: 2000 });
  const rateLimiter = new RateLimiter({
    windowMs: config.rateLimitWindowMs,
    maxRequests: config.rateLimitMax
  });
  const state = {
    optimizationMode: config.initialOptimizationMode === 'baseline' ? 'baseline' : 'optimized'
  };

  const handleApi = createApiHandler({
    db,
    config,
    cache,
    metrics,
    circuitBreaker,
    logger,
    state
  });

  const server = http.createServer(async (req, res) => {
    const start = performance.now();
    const requestId = req.headers['x-request-id'] || crypto.randomUUID();
    const ip = String(req.socket.remoteAddress || '127.0.0.1');
    res.setHeader('X-Request-Id', requestId);
    applySecurityHeaders(res);
    metrics.onRequestStart();

    let statusCode = 200;
    let dbMs = 0;
    let cacheHit = false;
    let bytesSent = 0;
    let bytesSaved = 0;
    let pathname = '/';

    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      pathname = url.pathname;

      // Health & readiness probes (exempt from rate limiting)
      if (req.method === 'GET' && pathname === '/healthz') {
        const sent = sendResponse(
          req,
          res,
          200,
          { status: 'ok', service: 'novacart-api', mode: state.optimizationMode, uptimeSec: Math.floor(process.uptime()) },
          { enableCompression: false, enableEtag: false, cacheControl: 'no-store' }
        );
        bytesSent = sent.bytesSent;
        return;
      }

      if (req.method === 'GET' && pathname === '/readyz') {
        const dbStart = performance.now();
        const row = db.prepare('SELECT 1 AS ok').get();
        dbMs = performance.now() - dbStart;
        if (!row || row.ok !== 1) {
          statusCode = 503;
          const sent = sendError(req, res, 503, 'NOT_READY', 'Database health check failed.', requestId);
          bytesSent = sent.bytesSent;
          return;
        }
        const sent = sendResponse(
          req,
          res,
          200,
          { status: 'ready', db: 'connected', mode: state.optimizationMode, dbCheckMs: Number(dbMs.toFixed(2)) },
          { enableCompression: false, enableEtag: false, cacheControl: 'no-store' }
        );
        bytesSent = sent.bytesSent;
        return;
      }

      if (req.method === 'GET' && pathname === '/metrics') {
        const text = metrics.toPrometheusText({
          mode: state.optimizationMode,
          cacheStats: cache.stats()
        });
        const sent = sendResponse(req, res, 200, text, {
          contentType: 'text/plain; version=0.0.4; charset=utf-8',
          enableCompression: false,
          enableEtag: false,
          cacheControl: 'no-store'
        });
        bytesSent = sent.bytesSent;
        return;
      }

      // Rate limit check for API and storefront requests
      const limitCheck = rateLimiter.check(ip);
      res.setHeader('X-RateLimit-Remaining', String(limitCheck.remaining));
      if (!limitCheck.allowed) {
        statusCode = 429;
        res.setHeader('Retry-After', String(limitCheck.retryAfterSec));
        const sent = sendError(req, res, 429, 'RATE_LIMITED', 'Rate limit exceeded. Retry shortly.', requestId);
        bytesSent = sent.bytesSent;
        return;
      }

      // API Routes
      if (pathname.startsWith('/api/')) {
        const apiResult = await handleApi(req, res, url, requestId, ip);
        if (apiResult) {
          statusCode = res.statusCode;
          dbMs = apiResult.dbMs || 0;
          cacheHit = Boolean(apiResult.cacheHit);
          bytesSent = apiResult.bytesSent || 0;
          bytesSaved = apiResult.bytesSaved || 0;
          return;
        }
        statusCode = 404;
        const sent = sendError(req, res, 404, 'ROUTE_NOT_FOUND', `Unknown API route: ${pathname}`, requestId);
        bytesSent = sent.bytesSent;
        return;
      }

      // Static Frontend Assets (with path traversal prevention & bfcache-safe cache headers)
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(config.publicDir, relPath);
      if (!resolved.startsWith(path.resolve(config.publicDir)) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
        // Fallback to index.html for unknown client routes without extensions
        if (!path.extname(relPath)) {
          const indexPath = path.join(config.publicDir, 'index.html');
          const html = fs.readFileSync(indexPath);
          const sent = sendResponse(req, res, 200, html, {
            contentType: 'text/html; charset=utf-8',
            cacheControl: 'no-cache',
            enableCompression: state.optimizationMode === 'optimized',
            enableEtag: state.optimizationMode === 'optimized'
          });
          statusCode = res.statusCode;
          bytesSent = sent.bytesSent;
          bytesSaved = sent.bytesSaved;
          return;
        }
        statusCode = 404;
        const sent = sendError(req, res, 404, 'ASSET_NOT_FOUND', 'Static asset not found.', requestId);
        bytesSent = sent.bytesSent;
        return;
      }

      const ext = path.extname(resolved).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(resolved);
      const isHtml = ext === '.html';
      const sent = sendResponse(req, res, 200, content, {
        contentType,
        cacheControl: isHtml ? 'no-cache' : state.optimizationMode === 'optimized' ? 'public, max-age=300' : 'no-cache',
        enableCompression: state.optimizationMode === 'optimized',
        enableEtag: state.optimizationMode === 'optimized'
      });
      statusCode = res.statusCode;
      bytesSent = sent.bytesSent;
      bytesSaved = sent.bytesSaved;
    } catch (err) {
      statusCode = err.statusCode || 500;
      const code = err.code || (statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
      const message = statusCode >= 500 ? 'An unexpected server error occurred.' : err.message;
      logger.error('request_error', { requestId, pathname, statusCode, error: err.message });
      if (!res.headersSent) {
        const sent = sendError(req, res, statusCode, code, message, requestId);
        bytesSent = sent.bytesSent;
      }
    } finally {
      const latencyMs = performance.now() - start;
      metrics.onRequestEnd({
        endpoint: pathname,
        method: req.method,
        statusCode,
        latencyMs,
        dbMs,
        cacheHit,
        mode: state.optimizationMode,
        bytesSent,
        bytesSaved
      });
      logger.info('http_request', {
        requestId,
        method: req.method,
        path: pathname,
        statusCode,
        latencyMs: Number(latencyMs.toFixed(2)),
        dbMs: Number(dbMs.toFixed(2)),
        cacheHit,
        mode: state.optimizationMode
      });
    }
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  return {
    server,
    db,
    config,
    cache,
    metrics,
    circuitBreaker,
    state,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      })
  };
}

module.exports = { createApp };
