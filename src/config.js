const path = require('node:path');

/**
 * Loads runtime configuration from environment variables with safe defaults.
 * Supports 12-factor configuration across local, staging, and production environments.
 */
function loadConfig(overrides = {}) {
  const rootDir = path.resolve(__dirname, '..');
  const env = process.env.NODE_ENV || 'development';
  const defaultJwtSecret = 'novacart-dev-secret-change-in-production-mca-fsd-app-001';

  if (env === 'production' && !process.env.JWT_SECRET && !overrides.jwtSecret) {
    throw new Error('JWT_SECRET environment variable is required in production mode.');
  }

  return {
    env,
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host ?? process.env.HOST ?? '127.0.0.1',
    dbPath: overrides.dbPath ?? process.env.DB_PATH ?? path.join(rootDir, 'data', 'novacart.db'),
    publicDir: overrides.publicDir ?? path.join(rootDir, 'public'),
    jwtSecret: overrides.jwtSecret ?? process.env.JWT_SECRET ?? defaultJwtSecret,
    jwtTtlSeconds: Number(overrides.jwtTtlSeconds ?? process.env.JWT_TTL_SECONDS ?? 3600),
    initialOptimizationMode:
      overrides.optimizationMode ?? process.env.OPTIMIZATION_MODE ?? 'optimized',
    cacheMaxEntries: Number(overrides.cacheMaxEntries ?? process.env.CACHE_MAX_ENTRIES ?? 500),
    cacheTtlMs: Number(overrides.cacheTtlMs ?? process.env.CACHE_TTL_MS ?? 30000),
    rateLimitWindowMs: Number(overrides.rateLimitWindowMs ?? process.env.RATE_LIMIT_WINDOW_MS ?? 60000),
    rateLimitMax: Number(overrides.rateLimitMax ?? process.env.RATE_LIMIT_MAX ?? 300),
    maxBodyBytes: Number(overrides.maxBodyBytes ?? 65536),
    logSilent: Boolean(overrides.logSilent ?? process.env.LOG_SILENT === 'true')
  };
}

module.exports = { loadConfig };
