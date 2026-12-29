# NovaCart Digital India — Full-Stack Digital Commerce & Performance Optimization Platform

**Project ID:** `MCA-FSD-APP-001`  
**Program:** Master of Computer Applications (MCA) — Full Stack Development  
**Client:** NovaCart Digital India

## Overview
A full-stack, cloud-native digital commerce platform engineered to eliminate response-time inconsistency, resource saturation during traffic spikes, over-provisioning during troughs, and poor observability across services.

### Key Implemented Capabilities
- **Storefront & Transactional Checkout (`public/`, `src/routes/api.js`)**:
  - Indexed SQLite WAL catalog (`node:sqlite`), live search (`<search>`), category filters, sorting, and accessible native `<dialog>` cart/checkout flows.
  - Atomic `BEGIN IMMEDIATE` inventory checks & stock deduction with `Idempotency-Key` deduplication and `409 Conflict` oversell prevention.
- **Performance Optimization Engine (`src/services/cache.js`, `src/utils/http.js`)**:
  - Bounded O(1) LRU cache with 30s TTL and automatic write-through prefix invalidation on mutations.
  - `ETag` / `If-None-Match` (`304 Not Modified`) revalidation and `gzip`/`brotli` compression (`node:zlib`).
  - Live **Baseline vs. Optimized Mode** switcher for direct before/after comparison.
- **Security & Access Control (`src/middleware/security.js`, `src/utils/crypto.js`)**:
  - Per-user salted `scrypt` password hashing, constant-time verification, HMAC-SHA256 JWTs, and RBAC (`customer`, `ops_engineer`, `admin`).
  - Sliding-window rate limiter (`429 Too Many Requests` + `Retry-After`), CSP & defensive security headers, parameterized SQL, and security audit logging.
- **Observability & Resilience (`src/services/metrics.js`, `src/services/circuitBreaker.js`)**:
  - Live p50/p95/p99 latency, DB query p95, RPS, `4xx`/`5xx` rates, cache hit ratio, RSS/heap usage, and Prometheus `/metrics` endpoint.
  - Circuit Breaker (`CLOSED` -> `OPEN` -> `HALF_OPEN`) guarding simulated payment authorization calls.
- **Cloud-Native Deployment & CI/CD (`Dockerfile`, `docker-compose.yml`, `infra/`, `.github/workflows/ci.yml`)**:
  - Non-root Alpine Dockerfile, Nginx least-connections load balancer, Kubernetes Deployment with `/healthz`/`/readyz` probes, `HorizontalPodAutoscaler` (3–12 pods), `PodDisruptionBudget`, Prometheus alert rules, and automated CI/CD canary pipeline.

## Quick Start
```bash
git clone https://github.com/Arpit0001-png/novacart-platform.git
cd novacart-platform
npm run seed       # Initialize SQLite WAL database with sample SKUs & demo accounts
npm test           # Run 10 unit, integration, security, and checkout tests
npm run benchmark  # Run Baseline vs Optimized + 2x Traffic Spike HTTP benchmark
npm start          # Start server at http://127.0.0.1:3000
```

### Demo Accounts (Seeded)
- **Customer:** `customer@novacart.in` / `Customer@123`
- **Ops Engineer:** `ops@novacart.in` / `OpsTeam@123`
- **Admin:** `admin@novacart.in` / `Admin@123`
